import {
  userService,
  voiceIntegrationService,
  workspaceService,
} from "@chatbotx.io/business"
import { auditService } from "@chatbotx.io/business/audit"
import {
  ChatbotXException,
  connectionProviderUnavailableException,
  notFoundException,
} from "@chatbotx.io/business/errors"
import type { TwilioPreviousVoiceConfig } from "@chatbotx.io/database/schema"
import type {
  IntegrationVoiceModel,
  UserModel,
} from "@chatbotx.io/database/types"
import {
  configureTwilioNumber,
  listTwilioIncomingNumbers,
  restoreTwilioNumber,
  restoreVoiceNumber,
  TwilioApiError,
  TwilioAuthError,
  type TwilioCreds,
  type TwilioIncomingNumber,
  voiceTwilioUrl,
  voiceTwilioUrlPrefix,
} from "@chatbotx.io/integration-voice"
import { resolveConnectOwnerId } from "@/features/channel-connect/lib/resolve-connect-owner"
import { assertChannelCreatable } from "@/features/connections/lib/connect-flow"
import { logger } from "@/lib/log"
import type {
  TwilioNumberConnectResult,
  TwilioNumberResource,
  VoiceChannelResource,
} from "../schema/resource"
import { voiceWebhookBaseUrlForConnect } from "./webhook-base-url"

export const TWILIO_AUTH_FAILED = "TWILIO_AUTH_FAILED"

type FailureReason = NonNullable<TwilioNumberConnectResult["reason"]>

/** A service failure's raw error is logged there; only a fixed code goes out. */
const SERVICE_REASON_BY_STATUS = {
  connected: null,
  duplicated: "duplicated",
  failed: "unknown",
} as const satisfies Record<
  TwilioNumberConnectResult["status"],
  FailureReason | null
>

/** Why a number was not connectable before the service ran, or null when it is. */
const unconnectableReason = (
  number: TwilioIncomingNumber | undefined,
): FailureReason | null => {
  if (!number) {
    return "notFound"
  }
  if (!number.voiceCapable) {
    return "notVoiceCapable"
  }
  // Twilio ignores the Voice URL while a SIP trunk routes the number, and a
  // disconnect could not re-attach the trunk.
  if (number.trunkSid) {
    return "trunkAttached"
  }
  return null
}

const HTTP_SERVER_ERROR_MIN = 500
const HTTP_TOO_MANY_REQUESTS = 429

const twilioAuthFailedException = () =>
  new ChatbotXException(
    "Twilio rejected the Account SID or Auth Token.",
    TWILIO_AUTH_FAILED,
    422,
  )

/** Twilio failures become typed errors; the Auth Token never reaches a message or log. */
const toTypedTwilioError = (error: unknown): unknown => {
  if (error instanceof ChatbotXException) {
    return error
  }
  if (error instanceof TwilioAuthError) {
    return twilioAuthFailedException()
  }
  if (
    error instanceof TypeError ||
    (error instanceof TwilioApiError &&
      (error.status === HTTP_TOO_MANY_REQUESTS ||
        error.status >= HTTP_SERVER_ERROR_MIN))
  ) {
    logger.warn({ err: error }, "Twilio unavailable while connecting voice")
    return connectionProviderUnavailableException(502)
  }
  if (error instanceof TwilioApiError) {
    return new ChatbotXException(`Twilio error: ${error.message}`)
  }
  return error
}

/** Lists the account's numbers; doubles as the credential check. */
async function loadTwilioNumbers(
  creds: TwilioCreds,
): Promise<TwilioIncomingNumber[]> {
  try {
    return await listTwilioIncomingNumbers(creds)
  } catch (error) {
    throw toTypedTwilioError(error)
  }
}

/** What handles the number's calls today, or null when nothing does. */
const describeInUse = (number: TwilioIncomingNumber): string | null => {
  if (number.voiceUrl) {
    return number.voiceUrl
  }
  if (number.voiceApplicationSid) {
    return `TwiML App ${number.voiceApplicationSid}`
  }
  if (number.trunkSid) {
    return `SIP Trunk ${number.trunkSid}`
  }
  return null
}

/**
 * The config disconnect restores. A number already pointing at THIS
 * deployment's voice route (left over from an earlier connect) has nothing of
 * its own to restore; another deployment's URL is kept so it comes back.
 */
export const toPreviousVoiceConfig = (
  number: TwilioIncomingNumber,
  webhookBaseUrl: string,
): TwilioPreviousVoiceConfig => {
  if (number.voiceUrl?.startsWith(voiceTwilioUrlPrefix(webhookBaseUrl))) {
    return {
      voiceUrl: null,
      voiceMethod: null,
      statusCallback: null,
      statusCallbackMethod: null,
      voiceApplicationSid: null,
    }
  }
  return {
    voiceUrl: number.voiceUrl,
    voiceMethod: number.voiceMethod,
    statusCallback: number.statusCallback,
    statusCallbackMethod: number.statusCallbackMethod,
    voiceApplicationSid: number.voiceApplicationSid,
  }
}

/**
 * The Twilio account's numbers for the connect picker, marked with what each
 * is connected to in this workspace and what handles its calls today. Shared
 * by the public API and the UI.
 */
export async function listTwilioNumbersForConnect(input: {
  accountSid: string
  authToken: string
  workspaceId: string
}): Promise<TwilioNumberResource[]> {
  const { accountSid, authToken, workspaceId } = input
  const [numbers, connected] = await Promise.all([
    loadTwilioNumbers({ accountSid, authToken }),
    voiceIntegrationService.listByWorkspace({ workspaceId }),
  ])
  const inboxByPhone = new Map(
    connected.map((row) => [row.phoneNumber, row.inboxId]),
  )
  return numbers.map((number) => ({
    ...number,
    connectedInboxId: inboxByPhone.get(number.phoneNumber) ?? null,
    inUseBy: describeInUse(number),
  }))
}

/**
 * A workspace-token call (no `user`) acts as the workspace owner; a signed-in
 * user goes through the shared access + quota gate.
 */
const resolveOwnerId = async (props: {
  workspaceId: string
  user: UserModel | null
}): Promise<string> => {
  const { workspaceId, user } = props
  if (user) {
    return await resolveConnectOwnerId({ workspaceId, user })
  }
  const workspace = await workspaceService.findOrFail({
    where: { id: workspaceId },
  })
  return workspace.ownerId
}

/**
 * The single Twilio connect operation, shared by the public API and the UI
 * action: validates the credentials by listing the account's numbers, then
 * connects each requested voice-capable number as its own Voice inbox and
 * points its Voice URL and status callback at us.
 */
export async function connectTwilio(input: {
  workspaceId: string
  /** The signed-in user (UI); null for a workspace-token call. */
  user: UserModel | null
  accountSid: string
  authToken: string
  numberSids: string[]
}): Promise<{ results: TwilioNumberConnectResult[] }> {
  const { workspaceId, user, accountSid, authToken } = input
  const creds: TwilioCreds = { accountSid, authToken }

  const ownerId = await resolveOwnerId({ workspaceId, user })
  await assertChannelCreatable(workspaceId, "voice")
  const available = await loadTwilioNumbers(creds)

  // Recorded before the numbers are stored so a failed connect keeps the
  // backup; skipped for a workspace-token call (no user).
  await userService.recordConnectionAuthorization({
    userId: user?.id ?? null,
    provider: "voice",
    auth: { authType: "custom", provider: "twilio", accountSid, authToken },
    phase: "credentialsValidated",
    workspaceId,
  })

  const requestedSids = [...new Set(input.numberSids)]
  const bySid = new Map(available.map((number) => [number.sid, number]))
  const picked = requestedSids
    .map((sid) => bySid.get(sid))
    .filter(
      (number): number is TwilioIncomingNumber =>
        unconnectableReason(number) === null,
    )

  const webhookBaseUrl = voiceWebhookBaseUrlForConnect()
  const previousBySid = new Map(
    picked.map((number) => [
      number.sid,
      toPreviousVoiceConfig(number, webhookBaseUrl),
    ]),
  )
  const connected = await voiceIntegrationService.connectTwilioNumbers({
    workspaceId,
    ownerId,
    createdBy: user?.id ?? ownerId,
    accountSid,
    authToken,
    webhookBaseUrl,
    numbers: picked.map((number) => ({
      sid: number.sid,
      phoneNumber: number.phoneNumber,
      friendlyName: number.friendlyName,
      previousVoiceConfig: toPreviousVoiceConfig(number, webhookBaseUrl),
    })),
    onNumberConnected: async ({ inboxId, numberSid, reconnect }) => {
      try {
        await configureTwilioNumber(creds, numberSid, {
          voiceUrl: voiceTwilioUrl(webhookBaseUrl, inboxId, "voice"),
          statusCallback: voiceTwilioUrl(webhookBaseUrl, inboxId, "status"),
        })
      } catch (error) {
        // A new number's inbox is rolled back on this throw. Twilio may have
        // applied the update even though the call failed (a timeout), so put
        // the number back on its previous config rather than on a dead route.
        // A reconnect keeps its inbox, and its route is the one it had.
        if (!reconnect) {
          await restoreTwilioNumber(
            creds,
            numberSid,
            previousBySid.get(numberSid) ?? null,
          ).catch((restoreError: unknown) => {
            logger.warn(
              { err: restoreError, workspaceId, numberSid },
              "Restoring a Twilio number after a failed connect failed",
            )
          })
        }
        throw error
      }
    },
  })

  // The service returns one result per number, in order.
  const resultBySid = new Map(
    picked.map((number, index) => [number.sid, connected[index]]),
  )

  for (const result of connected) {
    if (result.status === "connected") {
      await auditService.record({
        userId: user?.id ?? ownerId,
        workspaceId,
        action: "connect",
        detail: `connected the Voice number ${result.phoneNumber} (inbox #${result.inboxId})`,
      })
    }
  }

  const results = requestedSids.map((sid): TwilioNumberConnectResult => {
    const result = resultBySid.get(sid)
    if (result) {
      const reason = SERVICE_REASON_BY_STATUS[result.status]
      return {
        numberSid: sid,
        phoneNumber: result.phoneNumber,
        status: result.status,
        inboxId: result.inboxId ?? null,
        reason,
      }
    }
    const number = bySid.get(sid)
    return {
      numberSid: sid,
      phoneNumber: number?.phoneNumber ?? null,
      status: "failed",
      inboxId: null,
      reason: unconnectableReason(number) ?? "unknown",
    }
  })

  return { results }
}

/** Explicit projection: `auth` and the Auth Token never leave the server. */
const toVoiceChannelResource = (
  row: IntegrationVoiceModel,
): VoiceChannelResource => ({
  id: row.id,
  inboxId: row.inboxId,
  name: row.name,
  provider: row.provider,
  phoneNumber: row.phoneNumber,
  providerNumberId: row.providerNumberId,
  createdAt: row.createdAt,
})

export async function listVoiceChannels(
  workspaceId: string,
): Promise<VoiceChannelResource[]> {
  const rows = await voiceIntegrationService.listByWorkspace({ workspaceId })
  return rows.map(toVoiceChannelResource)
}

/** Disconnect a Voice number and its inbox. Shared by the UI action and the public API. */
export async function disconnectVoiceChannel(input: {
  workspaceId: string
  id: string
  /** The signed-in user (UI); null for a workspace-token call, audited as the token's actor. */
  user: { id: string } | null
}): Promise<void> {
  const { workspaceId, id, user } = input
  const [row, workspace] = await Promise.all([
    voiceIntegrationService.findByIdForWorkspace({ id, workspaceId }),
    workspaceService.findById({ id: workspaceId }),
  ])
  if (!row) {
    throw notFoundException("Voice channel not found")
  }

  // The same best-effort restore workspace teardown runs (never throws).
  await restoreVoiceNumber({
    auth: row.auth,
    number: {
      provider: row.provider,
      providerNumberId: row.providerNumberId,
      previousVoiceConfig: row.previousVoiceConfig ?? null,
    },
    log: { workspaceId: row.workspaceId, integrationId: row.id },
  })

  await voiceIntegrationService.disconnect({
    workspaceId,
    id: row.id,
    inboxId: row.inboxId,
    ownerId: workspace.ownerId,
  })
  await auditService.record({
    userId: user?.id,
    workspaceId,
    action: "disconnect",
    detail: `disconnected the Voice number ${row.phoneNumber} (#${row.id})`,
  })
}
