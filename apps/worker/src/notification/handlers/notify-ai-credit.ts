import {
  hasLicenseFeature,
  resolvePlatformSettings,
  resolveServingHost,
  resolveTenantSmtp,
  tenantService,
  userService,
  workspaceService,
} from "@chatbotx.io/business"
import {
  LOW_AI_CREDIT_THRESHOLD,
  releaseAiCreditAlert,
} from "@chatbotx.io/business/ai-platform/runtime"
import type { PlatformSmtpTransport } from "@chatbotx.io/business/platform/smtp"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/schema"
import { getEnvSmtpIssue, sendSystemNotice } from "@chatbotx.io/mail"
import { isPlaceholderEmail } from "@chatbotx.io/utils/placeholder-email"
import type {
  NotificationJobData,
  NotificationJobNotifyAiCredit,
} from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
import { hasExhaustedAttempts } from "../../lib/job-attempts"
import { logger } from "../../lib/logger"
import { deliverPushToUsers } from "../lib/deliver-push"
import { getExpoClient } from "../lib/expo"
import { t } from "../lib/strings"

type AlertData = NotificationJobNotifyAiCredit["data"]

/** Who an alert email comes from; `transport` is absent for the env SMTP. */
type EmailSender = {
  transport?: PlatformSmtpTransport
  brandName: string
  brandLogoUrl?: string
  appUrl: string
}

/** Home tab with the owner's AI credit balance and usage. */
const AI_CREDIT_PATH = "/?tab=ai-credit"

/** Every AI provider, compatible connection and AI Router connection is listed here. */
const aiKeysPath = (workspaceId: string) =>
  `/space/${workspaceId}/settings/integrations`

const trailingSlash = /\/$/

const alertText = async (data: AlertData) => {
  const { workspaceId } = data
  const workspace = await workspaceService.find({ where: { id: workspaceId } })
  const strings = t(workspace?.language)
  if (data.alert === "keyRejected") {
    return {
      actionLabel: strings.aiKeyView,
      actionPath: aiKeysPath(workspaceId),
      title: strings.aiKeyRejected,
      body: strings.aiKeyRejectedBody(data.keyName),
    }
  }
  return {
    actionLabel: strings.aiCreditView,
    actionPath: AI_CREDIT_PATH,
    ...(data.alert === "low"
      ? {
          title: strings.aiCreditLow,
          body: strings.aiCreditLowBody(LOW_AI_CREDIT_THRESHOLD),
        }
      : {
          title: strings.aiCreditExhausted,
          body: strings.aiCreditExhaustedBody,
        }),
  }
}

const resolvePlatformSender = async (): Promise<EmailSender | null> => {
  const smtp = await resolveTenantSmtp(ROOT_TENANT_ID)
  if (smtp.kind !== "transport" && getEnvSmtpIssue()) {
    return null
  }
  const settings = await resolvePlatformSettings()
  return {
    transport: smtp.kind === "transport" ? smtp.transport : undefined,
    brandName: settings.name,
    brandLogoUrl: settings.logoLightUrl,
    appUrl: settings.appUrl,
  }
}

/**
 * The reseller's own sender, or `null` when any part of it would have to come
 * from the platform: no SMTP of their own, or no active custom domain to link
 * to. The shared tenant settings are not used because they fill a missing name,
 * logo or storage host with the platform's.
 */
const resolveResellerSender = async (
  tenantId: string,
): Promise<(EmailSender & { transport: PlatformSmtpTransport }) | null> => {
  const [smtp, host, tenant, brandingEnabled] = await Promise.all([
    resolveTenantSmtp(tenantId),
    resolveServingHost(tenantId),
    tenantService.findById(tenantId),
    hasLicenseFeature("customBranding"),
  ])
  // `resolveServingHost` answers with the root tenant when it fell back.
  if (smtp.kind !== "transport" || host.tenantId !== tenantId) {
    return null
  }
  const branding = brandingEnabled ? tenant : undefined
  const storageUrl = branding?.storageUrl ?? `${host.appUrl}/storage`
  return {
    transport: smtp.transport,
    brandName:
      branding?.brandName ||
      smtp.transport.fromName ||
      new URL(host.appUrl).hostname,
    brandLogoUrl: branding?.logoLightPath
      ? new URL(
          branding.logoLightPath,
          `${storageUrl.replace(trailingSlash, "")}/`,
        ).toString()
      : undefined,
    appUrl: host.appUrl,
  }
}

const emailOwner = async (data: AlertData): Promise<void> => {
  const { ownerId, alert } = data
  const owner = await userService.findById(ownerId)
  if (!owner || isPlaceholderEmail(owner.email)) {
    return
  }
  const { tenantId } = owner
  const sender = await (tenantId === ROOT_TENANT_ID
    ? resolvePlatformSender()
    : resolveResellerSender(tenantId))
  if (!sender) {
    logger.info(
      { ownerId, tenantId, alert },
      "AI alert email skipped: the owner's tenant has no email sender",
    )
    return
  }
  const { title, body, actionLabel, actionPath } = await alertText(data)
  await sendSystemNotice(
    owner.email,
    {
      subject: title,
      message: body,
      actionLabel,
      actionUrl: new URL(actionPath, sender.appUrl).toString(),
      brandName: sender.brandName,
      brandLogoUrl: sender.brandLogoUrl,
      brandUrl: sender.appUrl,
    },
    sender.transport,
  )
}

const pushToOwner = async (data: AlertData): Promise<void> => {
  const expo = getExpoClient()
  if (!expo) {
    return
  }
  const { ownerId, workspaceId, alert } = data
  await deliverPushToUsers({
    expo,
    userIds: [ownerId],
    content: async () => {
      const { title, body } = await alertText(data)
      return { title, body, data: { workspaceId, alert } }
    },
  })
}

/**
 * Tells the owner, on the job's one channel, that their AI credit is low or
 * gone, or that a provider rejected their workspace's own AI key.
 */
export const notifyAiCredit = async ({
  data,
}: NotificationJobNotifyAiCredit): Promise<void> => {
  if (data.channel === "email") {
    await emailOwner(data)
    return
  }
  await pushToOwner(data)
}

/** From the worker's `failed` event: an alert no attempt delivered may be raised again within 24 hours. */
export const releaseUndeliveredAiCreditAlert = async (
  job: Job<NotificationJobData>,
): Promise<void> => {
  if (job.data.type === "notifyAiCredit" && hasExhaustedAttempts(job)) {
    await releaseAiCreditAlert(job.data.data)
  }
}
