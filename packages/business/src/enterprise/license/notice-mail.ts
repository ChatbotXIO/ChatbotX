import { platformAdminRepository } from "@chatbotx.io/database/repositories"
import { isEnvSmtpConfigured, sendSystemNotice } from "@chatbotx.io/mail"
import { cacheConnections } from "@chatbotx.io/redis"
import { logger } from "../../logger"
import { resolvePlatformSettings } from "../../platform/settings"
import { resolvePlatformSmtpTransport } from "../../platform/smtp"
import {
  getLicenseNotices,
  type LicenseNotice,
  type LicenseNoticeKind,
} from "./notices"
import type { LicenseQuotaMetric } from "./schema"

/** Outlives any notice period (a UTC month, a 30-day threshold window). */
const NOTICE_DEDUPE_TTL_SECONDS = 40 * 24 * 60 * 60

const METRIC_LABELS: Record<LicenseQuotaMetric, string> = {
  workspaces: "Workspaces",
  channels: "Channels",
  teamMembers: "Seats",
  mac: "Monthly active contacts",
  botMessages: "Bot messages (lifetime)",
  monthlyBotMessages: "Bot messages (monthly)",
}

const day = (iso: string): string => iso.slice(0, 10)

/** Subject and plain-text message of one notice (operator mail is English). */
export const licenseNoticeText = (
  notice: LicenseNotice,
): { subject: string; message: string } => {
  switch (notice.kind) {
    case "expiring":
      return {
        subject: `Your license ends in ${notice.thresholdDays} days or less`,
        message: `Your license ends on ${day(notice.licenseEndsAt)}. Renew it before then: enterprise features, including SSO sign-in, stop when the grace period ends on ${day(notice.graceEndsAt)}.`,
      }
    case "grace":
      return {
        subject: "Your license has expired: grace period started",
        message: `Your license has expired and is in its grace period. Enterprise features, including SSO sign-in, stop on ${day(notice.graceEndsAt)}.`,
      }
    case "expired":
      return {
        subject: "Your license has expired",
        message:
          "Your license has expired. Enterprise features are off and license limits are not enforced.",
      }
    case "refreshFailing":
      return {
        subject: "License refresh is failing",
        message: `License refresh has been failing since ${day(notice.failingSince)}. Check that this server can reach the license server.`,
      }
    case "limitWarn":
    case "limitBlocked": {
      const metric = METRIC_LABELS[notice.metric]
      const limit = notice.limit ?? "—"
      return notice.kind === "limitBlocked"
        ? {
            subject: `License limit reached: ${metric}`,
            message: `${metric}: license limit reached (${notice.used} of ${limit}). New ones are refused.`,
          }
        : {
            subject: `Close to a license limit: ${metric}`,
            message: `${metric}: ${notice.used} of ${limit} used, close to the license limit.`,
          }
    }
    default: {
      const unhandled: never = notice
      throw new Error(
        `Unhandled license notice kind: ${(unhandled as LicenseNotice).kind}`,
      )
    }
  }
}

/**
 * Emails each notice of `kinds` to every platform super-admin, once per
 * notice key (its threshold and period) and recipient. The key is claimed
 * with `SET NX` before sending and released if that send fails, so only a
 * failed send retries on the next run; after a Redis flush at worst one
 * notice repeats (D8). Skipped when
 * neither the platform SMTP override nor an explicit `SMTP_SERVER` is set.
 * Best effort: never throws, and one recipient's failure (Redis or SMTP)
 * never stops the others.
 */
export const sendLicenseNoticeEmails = async (
  notices: LicenseNotice[],
  kinds: readonly LicenseNoticeKind[],
): Promise<void> => {
  const due = notices.filter((notice) => kinds.includes(notice.kind))
  if (due.length === 0) {
    return
  }
  // Logged whether or not mail goes out: without SMTP the log is the only
  // trace an operator gets.
  await logLimitNotices(due)
  try {
    const transport = await resolvePlatformSmtpTransport()
    if (!(transport || isEnvSmtpConfigured())) {
      logger.info(
        { kinds: due.map((notice) => notice.kind) },
        "license: notice email skipped, no SMTP configured",
      )
      return
    }
    const recipients =
      await platformAdminRepository.listEmailsByRole("super-admin")
    if (recipients.length === 0) {
      logger.warn(
        { kinds: due.map((notice) => notice.kind) },
        "license: notice email skipped, no super-admin recipients",
      )
      return
    }
    const [settings, client] = await Promise.all([
      resolvePlatformSettings(),
      cacheConnections.useExisting(),
    ])
    const actionUrl = new URL("/admin/license", settings.appUrl).toString()

    const sendTo = async (
      notice: LicenseNotice,
      text: { subject: string; message: string },
      email: string,
    ): Promise<void> => {
      const key = `license-notice:${notice.dedupeKey}:${email}`
      const claimed = await client.set(
        key,
        "1",
        "EX",
        NOTICE_DEDUPE_TTL_SECONDS,
        "NX",
      )
      if (claimed !== "OK") {
        return
      }
      try {
        await sendSystemNotice(
          email,
          {
            ...text,
            actionLabel: "Manage license",
            actionUrl,
            brandName: settings.name,
            brandLogoUrl: settings.logoLightUrl,
            brandUrl: settings.appUrl,
          },
          transport,
        )
      } catch (err) {
        logger.warn(
          { err, kind: notice.kind },
          "license: could not send a notice email; will retry next run",
        )
        try {
          await client.del(key)
        } catch (delErr) {
          logger.error(
            { err: delErr, kind: notice.kind },
            "license: could not release a failed notice key; it will not retry until the key expires",
          )
        }
      }
    }

    for (const notice of due) {
      const text = licenseNoticeText(notice)
      const results = await Promise.allSettled(
        recipients.map((email) => sendTo(notice, text, email)),
      )
      for (const result of results) {
        if (result.status === "rejected") {
          logger.error(
            { err: result.reason, kind: notice.kind },
            "license: could not process a notice email for a recipient",
          )
        }
      }
    }
  } catch (err) {
    logger.error({ err }, "license: notice emails failed")
  }
}

/**
 * Logs each limit notice once per `dedupeKey` (its metric, threshold and
 * period; SET NX). Best effort: never throws.
 */
const logLimitNotices = async (notices: LicenseNotice[]): Promise<void> => {
  const limitNotices = notices.filter(
    (notice) => notice.kind === "limitWarn" || notice.kind === "limitBlocked",
  )
  if (limitNotices.length === 0) {
    return
  }
  try {
    const client = await cacheConnections.useExisting()
    for (const notice of limitNotices) {
      const first = await client.set(
        `license-warn:${notice.dedupeKey}`,
        "1",
        "EX",
        NOTICE_DEDUPE_TTL_SECONDS,
        "NX",
      )
      if (first === "OK") {
        logger.warn(
          notice,
          "license: deployment pool usage crossed a license threshold; buy more capacity or contact sales",
        )
      }
    }
  } catch (err) {
    logger.error({ err }, "license: could not log limit notices")
  }
}

const LIMIT_NOTICE_KINDS: readonly LicenseNoticeKind[] = [
  "limitWarn",
  "limitBlocked",
]

/**
 * Loads the current notices and emails those of `kinds`, returning the
 * notices it loaded (`[]` when loading failed) so the caller can reuse them.
 * Without limit kinds the limit rows are never computed. Enterprise only
 * (`getLicenseNotices` is empty elsewhere); best effort, never throws.
 */
export const notifyLicenseNotices = async (
  kinds: readonly LicenseNoticeKind[],
): Promise<LicenseNotice[]> => {
  const wantsLimits = kinds.some((kind) => LIMIT_NOTICE_KINDS.includes(kind))
  let notices: LicenseNotice[]
  try {
    notices = await getLicenseNotices({
      ...(wantsLimits ? {} : { limitRows: [] }),
    })
  } catch (err) {
    logger.error({ err }, "license: could not load notices to email")
    return []
  }
  await sendLicenseNoticeEmails(notices, kinds)
  return notices
}
