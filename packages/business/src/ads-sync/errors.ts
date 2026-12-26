import { ChatbotXException } from "../errors"

/** Every failure the ad sync operations throw, by code. */
export const adsSyncErrors = {
  syncDisabled: {
    code: "adsSyncDisabled",
    status: 503,
    message:
      "Ad sync does not run for this network in this workspace: no credential for it is configured (neither yours nor the platform's), or the sync is switched off. Reports still read the network directly.",
  },
  adAccountNotSynced: {
    code: "adAccountNotSynced",
    status: 404,
    message:
      "This ad account is not in the synced list. Find it with `ads.listReportingAdAccounts`; a new account appears after the next discovery.",
  },
  adAccountNotSyncable: {
    code: "adAccountNotSyncable",
    status: 409,
    message:
      "This ad account is not synced now: it is left out of the workspace's choice, its access is lost (reconnect it), or the network's request budget has no room for it yet (`ads.getSyncHealth` shows `waiting`).",
  },
  syncCooldown: {
    code: "adsSyncCooldown",
    status: 429,
    message:
      "This ad account was synced a moment ago. Wait for `retryAfterSeconds` before asking again.",
  },
  syncInProgress: {
    code: "adsSyncInProgress",
    status: 409,
    message:
      "A sync of this ad account is running now. Ask again after `retryAfterSeconds`, or read `ads.getSyncHealth`.",
  },
  rediscoveryCooldown: {
    code: "adsRediscoveryCooldown",
    status: 429,
    message:
      "The ad accounts of this workspace were listed again a moment ago. Wait for `retryAfterSeconds` before asking again; `ads.getSyncHealth` follows the listing.",
  },
  noAdsConnection: {
    code: "adsNoConnection",
    status: 409,
    message:
      "This workspace has no ads connection to list accounts from. Connect Meta, Google or TikTok ads first.",
  },
  syncJobNotFound: {
    code: "notFound",
    status: 404,
    message: "Sync job not found (jobs are kept for 7 days)",
  },
  syncJobFinished: {
    code: "adsSyncJobFinished",
    status: 409,
    message: "This sync job is already finished and cannot be cancelled",
  },
} as const

export const adsSyncException = (
  key: keyof typeof adsSyncErrors,
  data?: Record<string, string | number>,
): ChatbotXException => {
  const { code, status, message } = adsSyncErrors[key]
  const exception = new ChatbotXException(message, code, status)
  if (data) {
    exception.data = data
  }
  return exception
}
