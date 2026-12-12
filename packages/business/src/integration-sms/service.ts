import { and, type DatabaseClient, db, eq } from "@chatbotx.io/database/client"
import { integrationTypes } from "@chatbotx.io/database/partials"
import { connectionRepository } from "@chatbotx.io/database/repositories"
import {
  integrationSmsModel,
  integrationSmsServiceModel,
} from "@chatbotx.io/database/schema"
import type {
  IntegrationSmsModel,
  IntegrationSmsServiceModel,
} from "@chatbotx.io/database/types"
import { type EncryptedData, encryptUtils } from "@chatbotx.io/encryption"
import { distributedLock } from "@chatbotx.io/redis"
import {
  addNumberToMessagingService,
  createMessagingService,
  deleteMessagingService,
  fetchMessagingService,
  removeNumberFromMessagingService,
  type TwilioCreds,
  TwilioNumberInOtherServiceError,
} from "@chatbotx.io/twilio"
import { createId } from "@chatbotx.io/utils"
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

export type SmsNumberConnectResult = {
  numberSid: string
  phoneNumber: string
  status: "connected" | "duplicated" | "failed"
  inboxId?: string
  /** Reason codes only: raw Twilio text is logged, never returned. */
  reason?: "inOtherService" | "duplicated" | "unknown"
  alreadyConnected?: true
}

type SmsNumberInput = {
  sid: string
  phoneNumber: string
  friendlyName: string
}

const ALREADY_CONNECTED_CODE = "connectionAlreadyConnected"
// The lock spans several Twilio HTTP calls per number, so the TTL is generous.
const SMS_LOCK_TIMEOUT_SECONDS = 180
const SMS_LOCK_RETRY_TIMEOUT_SECONDS = 120

const failureReason = (err: unknown): "inOtherService" | "unknown" =>
  err instanceof TwilioNumberInOtherServiceError ? "inOtherService" : "unknown"

// Read lazily: an eager module-level read sees `undefined` under import
// cycles (and partial test mocks of "../connection").
const smsConnectionStore = () =>
  CONNECTION_STORE_BINDINGS.sms as NonNullable<
    (typeof CONNECTION_STORE_BINDINGS)["sms"]
  >

/** Creates or revives the `sms` Connection row for one number on `inboxId`. */
const upsertSmsConnection = async (
  tx: DatabaseClient,
  p: {
    workspaceId: string
    ownerId: string
    serviceId: string
    number: SmsNumberInput
    displayName: string
    quotaConsumption: ConnectionQuotaConsumption
    inboxId: string
  },
): Promise<void> => {
  const { workspaceId, number } = p
  const existing = await connectionRepository.findByProviderSourceId(
    { workspaceId, provider: "sms", sourceId: number.phoneNumber },
    tx,
  )
  await upsertConnectionRow({
    tx,
    workspaceId,
    provider: "sms",
    kind: "channel",
    descriptor: { sourceId: number.phoneNumber, displayName: p.displayName },
    auth: { authType: "custom", provider: "twilio", serviceId: p.serviceId },
    extraConfig: { serviceId: p.serviceId, providerNumberId: number.sid },
    existing,
    store: smsConnectionStore(),
    ownerId: p.ownerId,
    quotaConsumption: p.quotaConsumption,
    inboxId: p.inboxId,
  })
}

const smsServiceLockKey = (workspaceId: string, accountSid: string) =>
  `sms-service:${workspaceId}:${accountSid}`

class IntegrationSmsService extends BaseService {
  async findServiceById(props: {
    id: string
  }): Promise<IntegrationSmsServiceModel | null> {
    return (
      (await db.query.integrationSmsServiceModel.findFirst({
        where: { id: props.id },
      })) ?? null
    )
  }

  async findByServiceAndPhone(props: {
    serviceId: string
    phoneNumber: string
  }): Promise<IntegrationSmsModel | null> {
    return (
      (await db.query.integrationSmsModel.findFirst({
        where: { serviceId: props.serviceId, phoneNumber: props.phoneNumber },
      })) ?? null
    )
  }

  async findByInboxIdWithService(props: {
    inboxId: string
  }): Promise<
    (IntegrationSmsModel & { service: IntegrationSmsServiceModel }) | null
  > {
    return (
      (await db.query.integrationSmsModel.findFirst({
        where: { inboxId: props.inboxId },
        with: { service: true },
      })) ?? null
    )
  }

  async findByIdForWorkspace(props: {
    id: string
    workspaceId: string
  }): Promise<IntegrationSmsModel | null> {
    return (
      (await db.query.integrationSmsModel.findFirst({
        where: { id: props.id, workspaceId: props.workspaceId },
      })) ?? null
    )
  }

  async listByWorkspace(props: {
    workspaceId: string
  }): Promise<IntegrationSmsModel[]> {
    return await db.query.integrationSmsModel.findMany({
      where: { workspaceId: props.workspaceId },
      orderBy: { createdAt: "asc" },
    })
  }

  /** Decrypts the Twilio auth token stored on a service row. */
  async decryptAuthToken(service: IntegrationSmsServiceModel): Promise<string> {
    const { authTokenEncrypted } = service.auth
    if (typeof authTokenEncrypted !== "string") {
      throw new Error(
        `integrationSmsService: service ${service.id} has no encrypted Twilio auth token`,
      )
    }
    return await encryptUtils.decryptText(
      JSON.parse(authTokenEncrypted) as EncryptedData,
    )
  }

  /**
   * Connects Twilio numbers as `sms` inboxes behind one Messaging Service per
   * (workspace, Twilio account). The whole call runs under a Redis lock (it
   * spans Twilio HTTP calls, so a Postgres advisory lock cannot), which stops
   * two concurrent connects from creating two services. Each new number gets
   * its own transaction so a duplicate or failure never rolls back the others.
   */
  async connectTwilioNumbers(input: {
    workspaceId: string
    workspaceName: string
    ownerId: string
    accountSid: string
    authToken: string
    webhookBaseUrl: string
    numbers: SmsNumberInput[]
    buildUrls: (serviceRowId: string) => { inbound: string; status: string }
  }): Promise<SmsNumberConnectResult[]> {
    const { workspaceId, accountSid } = input
    return await distributedLock.runExclusive({
      key: smsServiceLockKey(workspaceId, accountSid),
      timeoutInSeconds: SMS_LOCK_TIMEOUT_SECONDS,
      retryTimeoutInSeconds: SMS_LOCK_RETRY_TIMEOUT_SECONDS,
      fn: async () => await this.connectLocked(input),
    })
  }

  private async connectLocked(
    input: Parameters<IntegrationSmsService["connectTwilioNumbers"]>[0],
  ): Promise<SmsNumberConnectResult[]> {
    const creds: TwilioCreds = {
      accountSid: input.accountSid,
      authToken: input.authToken,
    }
    const { service, created } = await this.ensureService(input, creds)

    const results: SmsNumberConnectResult[] = []
    try {
      for (const number of input.numbers) {
        results.push(
          await this.connectOneNumber({ ...input, creds, service, number }),
        )
      }
    } finally {
      // A service this call created and left without a number is removed.
      // It stays while a number row still references it (a rollback that
      // failed): that row's disconnect cleans it up later. A cleanup failure
      // is logged, never thrown, so it cannot replace the per-number results.
      if (created && !results.some((r) => r.status === "connected")) {
        try {
          await this.deleteServiceIfEmpty({ service, creds })
        } catch (err) {
          logger.error(
            { err, workspaceId: input.workspaceId, serviceId: service.id },
            "integrationSmsService: removing a Messaging Service left without numbers failed",
          )
        }
      }
    }
    return results
  }

  /**
   * Finds the (workspace, account) service row or creates it. Twilio is
   * created first so a failed Twilio call leaves no row; if the insert fails
   * after that, the fresh Twilio service is deleted again.
   */
  private async ensureService(
    input: Parameters<IntegrationSmsService["connectTwilioNumbers"]>[0],
    creds: TwilioCreds,
  ): Promise<{ service: IntegrationSmsServiceModel; created: boolean }> {
    const { workspaceId, accountSid, webhookBaseUrl } = input
    const friendlyName = `ChatbotX ${input.workspaceName}`
    const auth = {
      authType: "custom" as const,
      provider: "twilio" as const,
      accountSid,
      authTokenEncrypted: JSON.stringify(
        await encryptUtils.encryptText(input.authToken),
      ),
    }

    const existing = await db.query.integrationSmsServiceModel.findFirst({
      where: { workspaceId, accountSid },
    })

    if (existing) {
      // Re-save the token first: a rotated Auth Token is otherwise stuck.
      let service: IntegrationSmsServiceModel = { ...existing, auth }
      await db
        .update(integrationSmsServiceModel)
        .set({ auth })
        .where(
          and(
            eq(integrationSmsServiceModel.id, existing.id),
            eq(integrationSmsServiceModel.workspaceId, workspaceId),
          ),
        )
      const live = await fetchMessagingService(
        creds,
        existing.messagingServiceSid,
      )
      if (!live) {
        const urls = input.buildUrls(existing.id)
        const recreated = await createMessagingService(creds, {
          friendlyName,
          inboundRequestUrl: urls.inbound,
          statusCallback: urls.status,
        })
        service = {
          ...service,
          messagingServiceSid: recreated.sid,
          webhookBaseUrl,
        }
        await db
          .update(integrationSmsServiceModel)
          .set({ messagingServiceSid: recreated.sid, webhookBaseUrl })
          .where(
            and(
              eq(integrationSmsServiceModel.id, existing.id),
              eq(integrationSmsServiceModel.workspaceId, workspaceId),
            ),
          )
        // The new service is empty: put every number this workspace already
        // holds on it back into the pool, or they stop sending and receiving.
        await this.restorePool({ creds, service, workspaceId })
      }
      return { service, created: false }
    }

    // The webhook URLs carry the row id, so it is generated before Twilio is
    // called and written with the row.
    const id = createId()
    const urls = input.buildUrls(id)
    const { sid } = await createMessagingService(creds, {
      friendlyName,
      inboundRequestUrl: urls.inbound,
      statusCallback: urls.status,
    })
    try {
      const [row] = await db
        .insert(integrationSmsServiceModel)
        .values({
          id,
          workspaceId,
          accountSid,
          auth,
          messagingServiceSid: sid,
          webhookBaseUrl,
        })
        .returning()
      if (!row) {
        throw new Error("integrationSmsService: service insert returned no row")
      }
      return { service: row, created: true }
    } catch (err) {
      try {
        await deleteMessagingService(creds, sid)
      } catch (cleanupErr) {
        logger.error(
          { err: cleanupErr, workspaceId },
          "integrationSmsService: deleting a Messaging Service after a failed insert failed",
        )
      }
      throw err
    }
  }

  /** Best effort per number: 21710 counts as success, a failure is logged and the rest carry on. */
  private async restorePool(input: {
    creds: TwilioCreds
    service: IntegrationSmsServiceModel
    workspaceId: string
  }): Promise<void> {
    const { creds, service, workspaceId } = input
    const held = await db.query.integrationSmsModel.findMany({
      where: { serviceId: service.id },
    })
    for (const row of held) {
      try {
        await addNumberToMessagingService(
          creds,
          service.messagingServiceSid,
          row.providerNumberId,
        )
      } catch (err) {
        logger.error(
          { err, workspaceId, phoneNumber: row.phoneNumber },
          "integrationSmsService: re-adding a held number to a recreated Messaging Service failed",
        )
      }
    }
  }

  private async connectOneNumber(
    input: Parameters<IntegrationSmsService["connectTwilioNumbers"]>[0] & {
      creds: TwilioCreds
      service: IntegrationSmsServiceModel
      number: SmsNumberInput
    },
  ): Promise<SmsNumberConnectResult> {
    const { workspaceId, ownerId, creds, service, number } = input
    const { phoneNumber } = number
    const base = { numberSid: number.sid, phoneNumber }

    try {
      const taken = await db.query.integrationSmsModel.findFirst({
        where: { phoneNumber },
      })
      if (taken) {
        // Another workspace, or this workspace through another Twilio
        // account's service: nothing may be reported about the holder.
        if (
          taken.workspaceId !== workspaceId ||
          taken.serviceId !== service.id
        ) {
          return { ...base, status: "duplicated", reason: "duplicated" }
        }
        return await this.reconnectNumber({ ...input, row: taken })
      }

      const quotaConsumption: ConnectionQuotaConsumption = {
        consumed: false,
        workspaceUsageIncremented: false,
      }
      const connected = await withQuotaCompensation(
        {
          ownerId,
          quotaConsumption,
          context: { provider: "sms", phoneNumber },
        },
        () =>
          db.transaction(async (tx) => {
            const { inbox } = await inboxService.create({
              tx,
              ownerId,
              data: {
                workspaceId,
                name: number.friendlyName || phoneNumber,
                channel: integrationTypes.enum.sms,
                sourceId: phoneNumber,
              },
              // Quota is consumed once per number by upsertConnectionRow
              // (its connect.completed edge), so the inbox create skips it.
              skipQuota: true,
            })
            await upsertSmsConnection(tx, {
              workspaceId,
              ownerId,
              serviceId: service.id,
              number,
              displayName: number.friendlyName || phoneNumber,
              quotaConsumption,
              inboxId: inbox.id,
            })
            const integration = await tx.query.integrationSmsModel.findFirst({
              where: { inboxId: inbox.id },
            })
            if (!integration) {
              throw new Error(
                `integrationSmsService.connectTwilioNumbers: IntegrationSms row missing for inbox ${inbox.id}`,
              )
            }
            return { inboxId: inbox.id, integrationId: integration.id }
          }),
      )

      // After the commit, never inside it: a failed commit must not leave the
      // number in the service's pool with no inbox behind it.
      try {
        await addNumberToMessagingService(
          creds,
          service.messagingServiceSid,
          number.sid,
        )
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
      return { ...base, status: "connected", inboxId: connected.inboxId }
    } catch (err) {
      if (
        err instanceof ChatbotXException &&
        err.code === ALREADY_CONNECTED_CODE
      ) {
        return { ...base, status: "duplicated", reason: "duplicated" }
      }
      logger.error(
        { err, workspaceId, phoneNumber },
        "integrationSmsService: failed to connect Twilio number",
      )
      return {
        ...base,
        status: "failed",
        reason: failureReason(err),
      }
    }
  }

  /**
   * A number this workspace already holds: no new inbox. The connection row is
   * refreshed and revived against the existing inbox (as Voice does), so a
   * paused or disconnected inbox comes back, then the pool membership is made
   * sure of (`alreadyInService` counts as success). The inbox is kept if
   * Twilio fails: it already served messages.
   */
  private async reconnectNumber(input: {
    workspaceId: string
    ownerId: string
    creds: TwilioCreds
    service: IntegrationSmsServiceModel
    number: SmsNumberInput
    row: IntegrationSmsModel
  }): Promise<SmsNumberConnectResult> {
    const { workspaceId, ownerId, creds, service, number, row } = input
    const { phoneNumber } = number
    const base = { numberSid: number.sid, phoneNumber }

    const quotaConsumption: ConnectionQuotaConsumption = {
      consumed: false,
      workspaceUsageIncremented: false,
    }
    await withQuotaCompensation(
      {
        ownerId,
        quotaConsumption,
        context: { provider: "sms", phoneNumber },
      },
      () =>
        db.transaction((tx) =>
          upsertSmsConnection(tx, {
            workspaceId,
            ownerId,
            serviceId: service.id,
            number,
            displayName: row.name || number.friendlyName || phoneNumber,
            quotaConsumption,
            inboxId: row.inboxId,
          }),
        ),
    )

    try {
      await addNumberToMessagingService(
        creds,
        service.messagingServiceSid,
        number.sid,
      )
    } catch (err) {
      logger.error(
        { err, workspaceId, phoneNumber },
        "integrationSmsService: failed to re-add a connected number to its Messaging Service",
      )
      return {
        ...base,
        status: "failed",
        inboxId: row.inboxId,
        reason: failureReason(err),
      }
    }
    return {
      ...base,
      status: "connected",
      inboxId: row.inboxId,
      alreadyConnected: true,
    }
  }

  /**
   * Undoes a new number whose pool add failed after its row committed. Database
   * only: the number never joined the pool. Best effort: a failure is logged
   * and the original error is what the caller reports.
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
      await this.deleteRowAndInbox({
        workspaceId,
        ownerId,
        id: integrationId,
        inboxId,
      })
    } catch (err) {
      logger.error(
        { err, workspaceId, phoneNumber, inboxId },
        "integrationSmsService: rolling back an SMS number that failed to join its Messaging Service failed",
      )
    }
  }

  private async deleteRowAndInbox(input: {
    workspaceId: string
    ownerId: string
    id: string
    inboxId: string
  }): Promise<void> {
    const { workspaceId, ownerId, id, inboxId } = input
    await db.transaction(async (tx) => {
      await tx
        .delete(integrationSmsModel)
        .where(
          and(
            eq(integrationSmsModel.id, id),
            eq(integrationSmsModel.workspaceId, workspaceId),
          ),
        )
      await connectionStateService.disconnectInbox({
        inboxId,
        workspaceId,
        ownerId,
        tx,
      })
    })
  }

  /**
   * Takes the number out of the service's pool (best effort), deletes the row
   * and inbox, then deletes the service when it has no numbers left. Runs
   * under the same lock as connect.
   */
  async disconnect(input: {
    workspaceId: string
    id: string
    ownerId: string
  }): Promise<void> {
    const { workspaceId, id, ownerId } = input
    const first = await this.findByIdForWorkspace({ id, workspaceId })
    if (!first) {
      return
    }
    // Only the lock key comes from this read (an account sid never changes on
    // a service row). Everything else is read again under the lock.
    const preRead = await this.findServiceById({ id: first.serviceId })
    if (!preRead) {
      // The FK makes this unreachable; keep the disconnect working anyway.
      await this.deleteRowAndInbox({
        workspaceId,
        ownerId,
        id,
        inboxId: first.inboxId,
      })
      return
    }

    await distributedLock.runExclusive({
      key: smsServiceLockKey(workspaceId, preRead.accountSid),
      timeoutInSeconds: SMS_LOCK_TIMEOUT_SECONDS,
      retryTimeoutInSeconds: SMS_LOCK_RETRY_TIMEOUT_SECONDS,
      fn: async () => {
        // Re-read under the lock: a concurrent disconnect may have won, and a
        // connect may have recreated the Messaging Service or rotated the
        // token since the read above.
        const row = await this.findByIdForWorkspace({ id, workspaceId })
        if (!row) {
          return
        }
        const service = await this.findServiceById({ id: row.serviceId })
        if (!service) {
          await this.deleteRowAndInbox({
            workspaceId,
            ownerId,
            id,
            inboxId: row.inboxId,
          })
          return
        }
        const creds = await this.credentialsOrNull(service)
        if (creds) {
          try {
            await removeNumberFromMessagingService(
              creds,
              service.messagingServiceSid,
              row.providerNumberId,
            )
          } catch (err) {
            logger.warn(
              { err, workspaceId, inboxId: row.inboxId },
              "integrationSmsService: removing a number from its Messaging Service failed; disconnecting anyway",
            )
          }
        }
        await this.deleteRowAndInbox({
          workspaceId,
          ownerId,
          id,
          inboxId: row.inboxId,
        })
        await this.deleteServiceIfEmpty({ service, creds })
      },
    })
  }

  /**
   * Workspace teardown: deletes every service of the workspace that has no
   * numbers left (the teardown has already deleted the number rows). Best
   * effort and never throws. Call it only after the transaction that deleted
   * the number rows has committed, so the emptiness check sees committed
   * state. The Twilio delete runs outside any transaction, under the service
   * lock, and the service row goes in its own statement afterwards.
   */
  async deleteEmptyServices(input: { workspaceId: string }): Promise<void> {
    const { workspaceId } = input
    try {
      const services = await db.query.integrationSmsServiceModel.findMany({
        where: { workspaceId },
      })
      for (const listed of services) {
        try {
          await distributedLock.runExclusive({
            key: smsServiceLockKey(workspaceId, listed.accountSid),
            timeoutInSeconds: SMS_LOCK_TIMEOUT_SECONDS,
            retryTimeoutInSeconds: SMS_LOCK_RETRY_TIMEOUT_SECONDS,
            fn: async () => {
              // Fresh read under the lock: the listed row may be stale.
              const service = await this.findServiceById({ id: listed.id })
              if (!service) {
                return
              }
              await this.deleteServiceIfEmpty({
                service,
                creds: await this.credentialsOrNull(service),
              })
            },
          })
        } catch (err) {
          logger.error(
            { err, workspaceId, serviceId: listed.id },
            "integrationSmsService: deleting an empty Messaging Service failed",
          )
        }
      }
    } catch (err) {
      logger.error(
        { err, workspaceId },
        "integrationSmsService: listing a workspace's Messaging Services failed",
      )
    }
  }

  private async credentialsOrNull(
    service: IntegrationSmsServiceModel,
  ): Promise<TwilioCreds | null> {
    try {
      return {
        accountSid: service.accountSid,
        authToken: await this.decryptAuthToken(service),
      }
    } catch (err) {
      logger.warn(
        { err, serviceId: service.id },
        "integrationSmsService: decrypting the Twilio token failed",
      )
      return null
    }
  }

  /** Caller holds the service lock. Twilio delete is best effort; the row goes either way. */
  private async deleteServiceIfEmpty(input: {
    service: IntegrationSmsServiceModel
    creds: TwilioCreds | null
  }): Promise<void> {
    const { service, creds } = input
    const remaining = await db
      .select({ id: integrationSmsModel.id })
      .from(integrationSmsModel)
      .where(eq(integrationSmsModel.serviceId, service.id))
      .limit(1)
    if (remaining.length > 0) {
      return
    }
    await this.removeServiceBestEffort({ service, creds })
  }

  private async removeServiceBestEffort(input: {
    service: IntegrationSmsServiceModel
    creds: TwilioCreds | null
  }): Promise<void> {
    const { service, creds } = input
    // Twilio first, outside any transaction; the row is deleted afterwards.
    if (creds) {
      try {
        await deleteMessagingService(creds, service.messagingServiceSid)
      } catch (err) {
        logger.warn(
          { err, serviceId: service.id },
          "integrationSmsService: deleting the Messaging Service failed",
        )
      }
    }
    await db
      .delete(integrationSmsServiceModel)
      .where(eq(integrationSmsServiceModel.id, service.id))
  }
}

export const integrationSmsService = new IntegrationSmsService()
