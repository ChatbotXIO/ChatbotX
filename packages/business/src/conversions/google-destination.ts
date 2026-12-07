import {
  type PublicGoogleAdsSetup,
  toPublicGoogleAdsSetup,
} from "../integration-google-ads/public-setup"
import { integrationGoogleAdsService } from "../integration-google-ads/service"
import { googleAdsDestinationKey } from "./destination-key"
import type { ConversionDestinationItem } from "./destination-schema"
import type { ConversionClassification } from "./setup-state"

type GoogleSetupStepKey = "connect" | "conversionAccount" | "customerDataTerms"

/** One read-only line of Google Ads' setup; there is no fix action, Google settings own the editor. */
type GoogleSetupStep = {
  key: GoogleSetupStepKey
  status: "done" | "actionNeeded"
  /** `needsReauth`, `setupIncomplete` or the stored setup error code. */
  reasonCode: string | null
}

type GoogleSetupState = {
  classification: ConversionClassification
  stage: GoogleSetupStepKey | null
  steps: GoogleSetupStep[]
}

type ConnectedGoogleSetup = Extract<PublicGoogleAdsSetup, { connected: true }>

const ACCOUNT_SETUP_ERRORS = new Set([
  "conversion_customer_inaccessible",
  "sync_failed",
  "developer_token_missing",
])

const TERMS_ERROR = "customer_data_terms_not_accepted"

const step = (
  key: GoogleSetupStepKey,
  reasonCode: string | null,
): GoogleSetupStep => ({
  key,
  status: reasonCode ? "actionNeeded" : "done",
  reasonCode,
})

/**
 * Google Ads' setup as a read-only step list, from the stored connection only
 * (readiness, setup error, data-terms flag): no query beyond the integration read.
 */
function deriveGoogleSetupState(setup: ConnectedGoogleSetup): GoogleSetupState {
  const { readiness, setupError } = setup
  const termsMissing =
    setupError === TERMS_ERROR || setup.acceptedCustomerDataTerms === false
  let accountReason: string | null = null
  if (setupError && ACCOUNT_SETUP_ERRORS.has(setupError)) {
    accountReason = setupError
  } else if (readiness === "setup_incomplete") {
    accountReason = "setupIncomplete"
  }
  const steps = [
    step("connect", readiness === "needs_reauth" ? "needsReauth" : null),
    step("conversionAccount", accountReason),
    step("customerDataTerms", termsMissing ? TERMS_ERROR : null),
  ]
  const needsAttention =
    setupError !== null || readiness === "needs_reauth" || termsMissing
  let classification: ConversionClassification = "setupNotFinished"
  if (needsAttention) {
    classification = "needsAttention"
  } else if (readiness === "ready") {
    classification = "ready"
  }

  return {
    classification,
    stage: steps.find(({ status }) => status !== "done")?.key ?? null,
    steps,
  }
}

/** The workspace's Google Ads destination and its setup state, or null when none is connected. One integration read. */
export async function loadGoogleDestination(
  workspaceId: string,
): Promise<ConversionDestinationItem | null> {
  const raw = await integrationGoogleAdsService.getSetup(workspaceId)
  const setup = toPublicGoogleAdsSetup(raw)
  if (!(setup.connected && raw)) {
    return null
  }

  return {
    destinationKey: googleAdsDestinationKey(raw.integration.id),
    platform: "google",
    channel: null,
    integrationId: raw.integration.id,
    inboxId: null,
    name: setup.descriptiveName ?? setup.customerId,
    subtitle: setup.customerId,
    setup: deriveGoogleSetupState(setup),
    adCustomers7d: 0,
    adCustomers30d: 0,
    lifetime: null,
    autoSendRules: { enabled: 0, total: 0 },
    lastSentAt: null,
    details: null,
    google: {
      readiness: setup.readiness,
      setupError: setup.setupError,
      customerId: setup.customerId,
    },
  }
}
