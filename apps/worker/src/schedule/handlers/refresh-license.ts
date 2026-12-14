import {
  isCloud,
  refreshLicense as refreshLicenseToken,
} from "@chatbotx.io/business"
import { notifyLicenseNotices } from "@chatbotx.io/business/license/deployment"
import { runSweepExclusive } from "../../lib/sweep-exclusive"

const LOCK_KEY = "schedule:refresh-license"
const LOCK_TTL_SECONDS = 60

export async function refreshLicense(): Promise<void> {
  // Cloud licenses are not renewed through the vendor refresh endpoint.
  if (isCloud()) {
    return
  }

  await runSweepExclusive(
    LOCK_KEY,
    LOCK_TTL_SECONDS,
    async () => {
      try {
        await refreshLicenseToken()
      } finally {
        // Expiry, grace and refresh-failure notices follow the refresh that
        // may have changed them, and still go out when it throws; limit
        // notices go out with the quota sync.
        await notifyLicenseNotices([
          "expiring",
          "grace",
          "expired",
          "refreshFailing",
        ])
      }
    },
    { confirmHeld: true },
  )
}
