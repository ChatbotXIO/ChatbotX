import type { DatabaseClient } from "@chatbotx.io/database/client"
import { and, db, eq } from "@chatbotx.io/database/client"
import { integrationTypes } from "@chatbotx.io/database/partials"
import { connectionRepository } from "@chatbotx.io/database/repositories"
import {
  integrationVoiceModel,
  type TwilioPreviousVoiceConfig,
} from "@chatbotx.io/database/schema"
import type { IntegrationVoiceModel } from "@chatbotx.io/database/types"
import { type EncryptedData, encryptUtils } from "@chatbotx.io/encryption"
import { BaseService } from "../base.service"
import {
  CONNECTION_STORE_BINDINGS,
  type ConnectionQuotaConsumption,
  upsertConnectionRow,
  withQuotaCompensation,
} from "../connection"
import { connectionStateService } from "../connection/state-service"
import { ChatbotXException } from "../errors"
import { inboxService } from "../inbox/service"
import { logger } from "../logger"
import {
  type EnsureAudioCodesEndpointResult,
  voiceAudioCodesEndpointService,
} from "./audiocodes-endpoint"

export type VoiceNumberConnectResult = {
  phoneNumber: string
  status: "connected" | "duplicated" | "failed"
  inboxId?: string
  error?: string
  /** `connected` because this workspace already held the number: nothing changed. */
  alreadyConnected?: true
}

const ALREADY_CONNECTED_CODE = "connectionAlreadyConnected"

class VoiceIntegrationService extends BaseService {
  async findByInboxId(props: {
    inboxId: string
  }): Promise<IntegrationVoiceModel | null> {
    return (
      (await db.query.integrationVoiceModel.findFirst({
        where: { inboxId: props.inboxId },
      })) ?? null
    )
  }

  async findByIdForWorkspace(props: {
    id: string
    workspaceId: string
  }): Promise<IntegrationVoiceModel | null> {
    return (
      (await db.query.integrationVoiceModel.findFirst({
        where: { id: props.id, workspaceId: props.workspaceId },
      })) ?? null
    )
  }

  async listByWorkspace(where: {
    workspaceId: string
  }): Promise<IntegrationVoiceModel[]> {
    return await db.query.integrationVoiceModel.findMany({
      where,
      orderBy: { createdAt: "asc" },
    })
  }

  /** Decrypts the Twilio auth token stored on a voice integration row. */
  async decryptTwilioAuthToken(row: IntegrationVoiceModel): Promise<string> {
    const { authTokenEncrypted } = row.auth as { authTokenEncrypted?: unknown }
    if (typeof authTokenEncrypted !== "string") {
      throw new Error(
        `voiceIntegrationService: integration ${row.id} has no encrypted Twilio auth token`,
      )
    }
    return await encryptUtils.decryptText(
      JSON.parse(authTokenEncrypted) as EncryptedData,
    )
  }

  /**
   * Connects each Twilio number as its own `voice` inbox, one transaction per
   * number so a duplicate or failure never rolls back the others. Channel
   * quota is consumed per number by the connection engine
   * (`upsertConnectionRow`'s `connect.completed` edge), hence `skipQuota` on
   * the inbox create like every other channel connect.
   */
  async connectTwilioNumbers(input: {
    workspaceId: string
    ownerId: string
    createdBy: string
    accountSid: string
    authToken: string
    /**
     * Origin Twilio is configured with for these numbers. Stored in `auth` so
     * every later callback URL (TwiML redirects, signature checks) is built
     * from the same base.
     */
    webhookBaseUrl?: string
    numbers: Array<{
      sid: string
      phoneNumber: string
      friendlyName: string
      previousVoiceConfig: TwilioPreviousVoiceConfig
    }>
    /**
     * Points the provider number at the inbox. Runs after the number's
     * transaction commits, never inside it: a failed commit must not leave the
     * number routed to an inbox that does not exist. A throw on a new number
     * rolls its inbox back; on a `reconnect` the inbox is kept (it already
     * served calls), only the result reports `failed`.
     */
    onNumberConnected: (ctx: {
      integrationId: string
      inboxId: string
      numberSid: string
      reconnect: boolean
    }) => Promise<void>
  }): Promise<VoiceNumberConnectResult[]> {
    const { accountSid, authToken, webhookBaseUrl } = input
    const authTokenEncrypted = JSON.stringify(
      await encryptUtils.encryptText(authToken),
    )
    const auth = {
      authType: "custom" as const,
      provider: "twilio" as const,
      accountSid,
      authTokenEncrypted,
      ...(webhookBaseUrl ? { webhookBaseUrl } : {}),
    }

    const results: VoiceNumberConnectResult[] = []
    for (const number of input.numbers) {
      results.push(
        await this.connectOneTwilioNumber({ ...input, auth, number }),
      )
    }
    return results
  }

  private async connectOneTwilioNumber(
    input: Parameters<VoiceIntegrationService["connectTwilioNumbers"]>[0] & {
      auth: Record<string, unknown> & { authType: "custom" }
      number: Parameters<
        VoiceIntegrationService["connectTwilioNumbers"]
      >[0]["numbers"][number]
    },
  ): Promise<VoiceNumberConnectResult> {
    const { workspaceId, ownerId, auth, number } = input
    const { phoneNumber } = number

    try {
      const taken = await db.query.integrationVoiceModel.findFirst({
        where: { phoneNumber },
      })
      if (taken) {
        // Connecting a Twilio number this workspace already holds is a
        // reconnect: it saves the new credentials (a rotated Auth Token is
        // otherwise stuck, and every webhook signature check fails). A number
        // another workspace holds, or one this workspace holds through another
        // provider (AudioCodes), is a duplicate: rewriting that row to Twilio
        // would skip recording the number's own Twilio voice config.
        // Mirrors the AudioCodes path.
        if (taken.workspaceId !== workspaceId || taken.provider !== "twilio") {
          return { phoneNumber, status: "duplicated" }
        }
        return await this.reconnectTwilioNumber({ ...input, row: taken })
      }

      const quotaConsumption: ConnectionQuotaConsumption = {
        consumed: false,
        workspaceUsageIncremented: false,
      }
      const connected = await withQuotaCompensation(
        {
          ownerId,
          quotaConsumption,
          context: { provider: "voice", phoneNumber },
        },
        () =>
          db.transaction(async (tx) => {
            const existing = await connectionRepository.findByProviderSourceId(
              { workspaceId, provider: "voice", sourceId: phoneNumber },
              tx,
            )

            const { inbox } = await inboxService.create({
              tx,
              ownerId,
              data: {
                workspaceId,
                name: number.friendlyName || phoneNumber,
                channel: integrationTypes.enum.voice,
                sourceId: phoneNumber,
              },
              // Quota is consumed once per number by upsertConnectionRow
              // (its connect.completed edge), so the inbox create skips it.
              skipQuota: true,
            })

            await upsertConnectionRow({
              tx,
              workspaceId,
              provider: "voice",
              kind: "channel",
              descriptor: {
                sourceId: phoneNumber,
                displayName: number.friendlyName || phoneNumber,
              },
              auth,
              extraConfig: {
                provider: "twilio",
                providerNumberId: number.sid,
                previousVoiceConfig: number.previousVoiceConfig,
              },
              existing,
              store: CONNECTION_STORE_BINDINGS.voice as NonNullable<
                (typeof CONNECTION_STORE_BINDINGS)["voice"]
              >,
              ownerId,
              quotaConsumption,
              inboxId: inbox.id,
            })

            const integration = await tx.query.integrationVoiceModel.findFirst({
              where: { inboxId: inbox.id },
            })
            if (!integration) {
              throw new Error(
                `voiceIntegrationService.connectTwilioNumbers: IntegrationVoice row missing for inbox ${inbox.id}`,
              )
            }

            return { inboxId: inbox.id, integrationId: integration.id }
          }),
      )

      try {
        await input.onNumberConnected({
          integrationId: connected.integrationId,
          inboxId: connected.inboxId,
          numberSid: number.sid,
          reconnect: false,
        })
      } catch (err) {
        await this.rollBackNewNumber({
          workspaceId,
          ownerId,
          phoneNumber,
          integrationId: connected.integrationId,
          inboxId: connected.inboxId,
        })
        throw err
      }
      return { phoneNumber, status: "connected", inboxId: connected.inboxId }
    } catch (err) {
      if (
        err instanceof ChatbotXException &&
        err.code === ALREADY_CONNECTED_CODE
      ) {
        return { phoneNumber, status: "duplicated" }
      }
      logger.error(
        { err, workspaceId, phoneNumber },
        "voiceIntegrationService: failed to connect Twilio number",
      )
      return {
        phoneNumber,
        status: "failed",
        error: err instanceof Error ? err.message : "Unknown error",
      }
    }
  }

  /**
   * Records each AudioCodes number as its own `voice` inbox (one transaction
   * per number). There is no provider call: AudioCodes reaches us through the
   * workspace endpoint credential, which is minted once after at least one
   * number connected. `endpoint` is null when nothing connected.
   *
   * Retry contract: the numbers commit one by one before the endpoint is
   * ensured. If `ensure` throws, this rejects and the caller loses `results`,
   * but the numbers stay connected. Calling again is safe: held numbers come
   * back `connected` with their existing inbox (no extra quota) and `ensure`
   * runs again, so the retry returns the endpoint.
   */
  async connectAudioCodesNumbers(input: {
    workspaceId: string
    ownerId: string
    phoneNumbers: string[]
  }): Promise<{
    results: VoiceNumberConnectResult[]
    endpoint: EnsureAudioCodesEndpointResult | null
  }> {
    const results: VoiceNumberConnectResult[] = []
    for (const phoneNumber of input.phoneNumbers) {
      results.push(
        await this.connectOneAudioCodesNumber({ ...input, phoneNumber }),
      )
    }
    const endpoint = results.some((r) => r.status === "connected")
      ? await voiceAudioCodesEndpointService.ensure({
          workspaceId: input.workspaceId,
        })
      : null
    return { results, endpoint }
  }

  private async connectOneAudioCodesNumber(input: {
    workspaceId: string
    ownerId: string
    phoneNumber: string
  }): Promise<VoiceNumberConnectResult> {
    const { workspaceId, ownerId, phoneNumber } = input

    try {
      const taken = await db.query.integrationVoiceModel.findFirst({
        where: { phoneNumber },
      })
      if (taken) {
        if (
          taken.workspaceId === workspaceId &&
          taken.provider === "audiocodes"
        ) {
          return {
            phoneNumber,
            status: "connected",
            inboxId: taken.inboxId,
            alreadyConnected: true,
          }
        }
        return { phoneNumber, status: "duplicated" }
      }

      const quotaConsumption: ConnectionQuotaConsumption = {
        consumed: false,
        workspaceUsageIncremented: false,
      }
      const inboxId = await withQuotaCompensation(
        {
          ownerId,
          quotaConsumption,
          context: { provider: "voice", phoneNumber },
        },
        () =>
          db.transaction(async (tx) => {
            const existing = await connectionRepository.findByProviderSourceId(
              { workspaceId, provider: "voice", sourceId: phoneNumber },
              tx,
            )
            const { inbox } = await inboxService.create({
              tx,
              ownerId,
              data: {
                workspaceId,
                name: phoneNumber,
                channel: integrationTypes.enum.voice,
                sourceId: phoneNumber,
              },
              skipQuota: true,
            })
            await upsertConnectionRow({
              tx,
              workspaceId,
              provider: "voice",
              kind: "channel",
              descriptor: { sourceId: phoneNumber, displayName: phoneNumber },
              auth: { authType: "custom", provider: "audiocodes" },
              extraConfig: {
                provider: "audiocodes",
                providerNumberId: null,
                previousVoiceConfig: null,
              },
              existing,
              store: CONNECTION_STORE_BINDINGS.voice as NonNullable<
                (typeof CONNECTION_STORE_BINDINGS)["voice"]
              >,
              ownerId,
              quotaConsumption,
              inboxId: inbox.id,
            })
            return inbox.id
          }),
      )
      return { phoneNumber, status: "connected", inboxId }
    } catch (err) {
      if (
        err instanceof ChatbotXException &&
        err.code === ALREADY_CONNECTED_CODE
      ) {
        return { phoneNumber, status: "duplicated" }
      }
      logger.error(
        { err, workspaceId, phoneNumber },
        "voiceIntegrationService: failed to connect AudioCodes number",
      )
      return {
        phoneNumber,
        status: "failed",
        error: err instanceof Error ? err.message : "Unknown error",
      }
    }
  }

  /**
   * Saves new credentials on a number this workspace already holds and points
   * the number at its existing inbox again. `previousVoiceConfig` is left out
   * of the config on purpose: the number points at us now, so re-reading it
   * would overwrite the config a disconnect must restore.
   */
  private async reconnectTwilioNumber(
    input: Parameters<VoiceIntegrationService["connectOneTwilioNumber"]>[0] & {
      row: IntegrationVoiceModel
    },
  ): Promise<VoiceNumberConnectResult> {
    const { workspaceId, ownerId, auth, number, row } = input
    const { phoneNumber } = number

    const quotaConsumption: ConnectionQuotaConsumption = {
      consumed: false,
      workspaceUsageIncremented: false,
    }
    await withQuotaCompensation(
      {
        ownerId,
        quotaConsumption,
        context: { provider: "voice", phoneNumber },
      },
      () =>
        db.transaction(async (tx) => {
          const existing = await connectionRepository.findByProviderSourceId(
            { workspaceId, provider: "voice", sourceId: phoneNumber },
            tx,
          )
          await upsertConnectionRow({
            tx,
            workspaceId,
            provider: "voice",
            kind: "channel",
            descriptor: {
              sourceId: phoneNumber,
              displayName: row.name || number.friendlyName || phoneNumber,
            },
            auth,
            extraConfig: { provider: "twilio", providerNumberId: number.sid },
            existing,
            store: CONNECTION_STORE_BINDINGS.voice as NonNullable<
              (typeof CONNECTION_STORE_BINDINGS)["voice"]
            >,
            ownerId,
            quotaConsumption,
            inboxId: row.inboxId,
          })
        }),
    )

    await input.onNumberConnected({
      integrationId: row.id,
      inboxId: row.inboxId,
      numberSid: number.sid,
      reconnect: true,
    })
    return { phoneNumber, status: "connected", inboxId: row.inboxId }
  }

  /**
   * Undoes a new number whose provider setup failed after its row committed,
   * so no inbox is left that the number never routes to. Best effort: a
   * failure is logged and the original error is what the caller reports.
   */
  private async rollBackNewNumber(input: {
    workspaceId: string
    ownerId: string
    phoneNumber: string
    integrationId: string
    inboxId: string
  }): Promise<void> {
    const { workspaceId, ownerId, phoneNumber, integrationId, inboxId } = input
    try {
      await this.disconnect({
        workspaceId,
        id: integrationId,
        inboxId,
        ownerId,
      })
    } catch (err) {
      logger.error(
        { err, workspaceId, phoneNumber, inboxId },
        "voiceIntegrationService: rolling back a Twilio number that failed to configure failed",
      )
    }
  }

  async disconnect(input: {
    workspaceId: string
    id: string
    inboxId: string
    ownerId: string
    tx?: DatabaseClient
  }): Promise<void> {
    const { workspaceId, id, inboxId, ownerId, tx } = input

    const run = async (client: DatabaseClient) => {
      await client
        .delete(integrationVoiceModel)
        .where(
          and(
            eq(integrationVoiceModel.id, id),
            eq(integrationVoiceModel.workspaceId, workspaceId),
          ),
        )
      await connectionStateService.disconnectInbox({
        inboxId,
        workspaceId,
        ownerId,
        tx: client,
      })
      await voiceAudioCodesEndpointService.deleteIfNoAudioCodesNumbers({
        workspaceId,
        tx: client,
      })
    }

    if (tx) {
      await run(tx)
      return
    }
    await db.transaction(run)
  }
}

export const voiceIntegrationService = new VoiceIntegrationService()
