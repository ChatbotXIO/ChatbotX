import {
  integrationSmsService,
  type SmsNumberConnectResult,
  userService,
  workspaceService,
} from "@chatbotx.io/business"
import { auditService } from "@chatbotx.io/business/audit"
import {
  ChatbotXException,
  notFoundException,
} from "@chatbotx.io/business/errors"
import type {
  IntegrationSmsModel,
  UserModel,
} from "@chatbotx.io/database/types"
import { smsTwilioUrl } from "@chatbotx.io/integration-sms"
import { isLockAcquisitionError } from "@chatbotx.io/redis"
import {
  listTwilioIncomingNumbers,
  type TwilioCreds,
  type TwilioIncomingNumber,
} from "@chatbotx.io/twilio"
import { resolveConnectOwnerIdForCaller } from "@/features/channel-connect/lib/resolve-connect-owner-for-caller"
import { assertChannelCreatable } from "@/features/connections/lib/connect-flow"
import { logger } from "@/lib/log"
import { toTypedTwilioError } from "@/lib/twilio/typed-error"
import type {
  SmsChannelResource,
  SmsNumberConnectResultResource,
  TwilioSmsNumberResource,
} from "../schema/resource"
import { smsWebhookBaseUrlForConnect } from "./webhook-base-url"

export const SMS_CONNECT_IN_PROGRESS = "SMS_CONNECT_IN_PROGRESS"

type FailureReason = NonNullable<SmsNumberConnectResultResource["reason"]>

/** The service's raw error is logged there; only a fixed code goes out. */
const reasonForServiceResult = (result: {
  status: "connected" | "duplicated" | "failed"
  reason?: "inOtherService" | "duplicated" | "unknown"
}): FailureReason | null => {
  if (result.status === "connected") {
    return null
  }
  if (result.reason) {
    return result.reason
  }
  return result.status === "duplicated" ? "duplicated" : "unknown"
}

/** Why a number was not connectable before the service ran, or null when it is. */
const unconnectableReason = (
  number: TwilioIncomingNumber | undefined,
): FailureReason | null => {
  if (!number) {
    return "notFound"
  }
  if (!number.smsCapable) {
    return "notSmsCapable"
  }
  return null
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

/** What handles the number's inbound SMS today, or null when nothing does. */
const describeInUse = (number: TwilioIncomingNumber): string | null => {
  if (number.smsUrl) {
    return number.smsUrl
  }
  if (number.smsApplicationSid) {
    return `TwiML App ${number.smsApplicationSid}`
  }
  return null
}

/**
 * The Twilio account's numbers for the connect picker, marked with what each
 * is connected to in this workspace and what handles its SMS today. Shared by
 * the public API and the UI. Never returns the Auth Token.
 */
export async function listTwilioSmsNumbersForConnect(input: {
  accountSid: string
  authToken: string
  workspaceId: string
}): Promise<TwilioSmsNumberResource[]> {
  const { accountSid, authToken, workspaceId } = input
  const [numbers, connected] = await Promise.all([
    loadTwilioNumbers({ accountSid, authToken }),
    integrationSmsService.listByWorkspace({ workspaceId }),
  ])
  const inboxByPhone = new Map(
    connected.map((row) => [row.phoneNumber, row.inboxId]),
  )
  return numbers.map((number) => ({
    sid: number.sid,
    phoneNumber: number.phoneNumber,
    friendlyName: number.friendlyName,
    smsCapable: number.smsCapable,
    mmsCapable: number.mmsCapable,
    connectedInboxId: inboxByPhone.get(number.phoneNumber) ?? null,
    inUseBy: describeInUse(number),
  }))
}

/**
 * The single Twilio SMS connect operation, shared by the public API and the UI
 * action: validates the credentials by listing the account's numbers, then
 * connects each requested SMS-capable number as its own SMS inbox behind one
 * Messaging Service. A number's own Twilio settings are never edited.
 */
export async function connectTwilioSms(input: {
  workspaceId: string
  /** The signed-in user (UI); null for a workspace-token call. */
  user: UserModel | null
  accountSid: string
  authToken: string
  numberSids: string[]
}): Promise<{ results: SmsNumberConnectResultResource[] }> {
  const { workspaceId, user, accountSid, authToken } = input

  const ownerId = await resolveConnectOwnerIdForCaller({ workspaceId, user })
  await assertChannelCreatable(workspaceId, "sms")
  const available = await loadTwilioNumbers({ accountSid, authToken })

  // Recorded before the numbers are stored so a failed connect keeps the
  // backup; skipped for a workspace-token call (no user).
  await userService.recordConnectionAuthorization({
    userId: user?.id ?? null,
    provider: "sms",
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

  const resultBySid = new Map<string, SmsNumberConnectResult>()
  if (picked.length > 0) {
    const workspace = await workspaceService.findById({ id: workspaceId })
    const webhookBaseUrl = smsWebhookBaseUrlForConnect()
    let connected: SmsNumberConnectResult[]
    try {
      connected = await integrationSmsService.connectTwilioNumbers({
        workspaceId,
        workspaceName: workspace.name,
        ownerId,
        accountSid,
        authToken,
        webhookBaseUrl,
        numbers: picked.map((number) => ({
          sid: number.sid,
          phoneNumber: number.phoneNumber,
          friendlyName: number.friendlyName,
        })),
        buildUrls: (serviceRowId) => ({
          inbound: smsTwilioUrl(webhookBaseUrl, serviceRowId, "inbound"),
          status: smsTwilioUrl(webhookBaseUrl, serviceRowId, "status"),
        }),
      })
    } catch (error) {
      if (isLockAcquisitionError(error)) {
        logger.warn(
          { err: error, workspaceId },
          "Another SMS connect holds the Twilio account lock",
        )
        throw new ChatbotXException(
          "Another connect for this Twilio account is in progress. Try again shortly.",
          SMS_CONNECT_IN_PROGRESS,
          409,
        )
      }
      throw toTypedTwilioError(error)
    }
    for (const result of connected) {
      resultBySid.set(result.numberSid, result)
      if (result.status === "connected" && !result.alreadyConnected) {
        await auditService.record({
          userId: user?.id ?? ownerId,
          workspaceId,
          action: "connect",
          detail: `connected the SMS number ${result.phoneNumber} (inbox #${result.inboxId})`,
        })
      }
    }
  }

  const results = requestedSids.map((sid): SmsNumberConnectResultResource => {
    const result = resultBySid.get(sid)
    if (result) {
      return {
        numberSid: sid,
        phoneNumber: result.phoneNumber,
        status: result.status,
        inboxId: result.inboxId ?? null,
        reason: reasonForServiceResult(result),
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
const toSmsChannelResource = (
  row: IntegrationSmsModel,
): SmsChannelResource => ({
  id: row.id,
  inboxId: row.inboxId,
  name: row.name,
  phoneNumber: row.phoneNumber,
  providerNumberId: row.providerNumberId,
  createdAt: row.createdAt,
})

export async function listSmsChannels(
  workspaceId: string,
): Promise<SmsChannelResource[]> {
  const rows = await integrationSmsService.listByWorkspace({ workspaceId })
  return rows.map(toSmsChannelResource)
}

/** Disconnect an SMS number and its inbox. Shared by the UI action and the public API. */
export async function disconnectSmsChannel(input: {
  workspaceId: string
  id: string
  /** The signed-in user (UI); null for a workspace-token call, audited as the token's actor. */
  user: { id: string } | null
}): Promise<void> {
  const { workspaceId, id, user } = input
  const [row, workspace] = await Promise.all([
    integrationSmsService.findByIdForWorkspace({ id, workspaceId }),
    workspaceService.findById({ id: workspaceId }),
  ])
  if (!row) {
    throw notFoundException("SMS channel not found")
  }
  try {
    await integrationSmsService.disconnect({
      workspaceId,
      id: row.id,
      ownerId: workspace.ownerId,
    })
  } catch (error) {
    if (isLockAcquisitionError(error)) {
      throw new ChatbotXException(
        "Another connect for this Twilio account is in progress. Try again shortly.",
        SMS_CONNECT_IN_PROGRESS,
        409,
      )
    }
    throw error
  }
  await auditService.record({
    userId: user?.id,
    workspaceId,
    action: "disconnect",
    detail: `disconnected the SMS number ${row.phoneNumber} (#${row.id})`,
  })
}
