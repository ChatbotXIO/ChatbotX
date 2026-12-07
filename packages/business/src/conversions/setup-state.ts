import {
  type ConversionDestinationFactsInput,
  type ConversionDestinationRow,
  conversionDestinationRepository,
} from "@chatbotx.io/database/repositories"
import { subDays } from "date-fns"
import { resolveCredentialOwnerIdForWorkspace } from "../google-ads/owner"
import { CAPI_SCOPE_REQUIRED_BY_CHANNEL } from "../meta-conversions/capi-scope-policy"
import { MAX_DELIVERY_LAG_MS } from "../meta-conversions/timing"
import { platformCredentialService } from "../platform-credential/service"
import { workspaceService } from "../workspace/service"
import { inboxOfDestinationKey } from "./destination-key"
import { metaCapiConversionSource } from "./history-row"
import { localDateOf } from "./local-days"
import {
  type ConversionClassification,
  type ConversionSetupFixAction,
  type ConversionSetupReasonCode,
  type ConversionSetupStepKey,
  type ConversionSetupStepStatus,
  reasonClassification,
} from "./setup-vocabulary"

export {
  type ConversionClassification,
  type ConversionSetupFixAction,
  type ConversionSetupReasonCode,
  type ConversionSetupStepKey,
  type ConversionSetupStepStatus,
  conversionClassificationSchema,
  conversionSetupFixActionSchema,
  conversionSetupReasonCodeSchema,
  conversionSetupStepKeySchema,
  conversionSetupStepStatusSchema,
  reasonClassification,
} from "./setup-vocabulary"

/** A destination that sent a production event this recently is "reporting" (one constant, 30 days). */
export const REPORTING_LOOKBACK_DAYS = 30
/** The high-failure signal needs at least this many attempts in the last 24 hours ... */
const HIGH_FAILURE_MIN_ATTEMPTS = 20
/** ... and at least this share of them failed. */
const HIGH_FAILURE_RATIO = 0.2
/** The newest production events per destination the failure facts are read from. */
export const SETUP_EVENT_SAMPLE_LIMIT = 500
const FAILURE_WINDOW_HOURS = 24
const AD_CUSTOMER_SHORT_WINDOW_DAYS = 7
const MS_PER_HOUR = 60 * 60 * 1000

/** Strongest first: a destination takes the first classification any step's reason maps to. */
const classificationPrecedence = [
  "unavailable",
  "needsAttention",
  "notConnected",
  "setupNotFinished",
  "waiting",
] as const satisfies readonly ConversionClassification[]

export type ConversionSetupStep = {
  key: ConversionSetupStepKey
  status: ConversionSetupStepStatus
  required: boolean
  reasonCode: ConversionSetupReasonCode | null
  /** Machine-readable facts behind the reason (counts, a stable failure code); the UI words them. */
  detail: Record<string, string | number | null>
  fixAction: ConversionSetupFixAction | null
  /** When the stored state was last checked against Meta, where there is such a time. */
  checkedAt: Date | null
}

export type ConversionSetupState = {
  classification: ConversionClassification
  /** The first required step that is not done, or null. */
  stage: ConversionSetupStepKey | null
  steps: ConversionSetupStep[]
}

type StepInput = Omit<ConversionSetupStep, "detail" | "checkedAt"> &
  Partial<Pick<ConversionSetupStep, "detail" | "checkedAt">>

const step = (input: StepInput): ConversionSetupStep => ({
  detail: {},
  checkedAt: null,
  ...input,
})

const blockedStep = (
  key: ConversionSetupStepKey,
  required: boolean,
): ConversionSetupStep =>
  step({ key, status: "blocked", required, reasonCode: null, fixAction: null })

const isTestModeOn = (row: ConversionDestinationRow): boolean =>
  (row.capiTestEventCode ?? "") !== ""

const isHighFailureRate = (row: ConversionDestinationRow): boolean =>
  row.attempts24h >= HIGH_FAILURE_MIN_ATTEMPTS &&
  row.failures24h / row.attempts24h >= HIGH_FAILURE_RATIO

/** The last test failed and no production event has succeeded since it. */
const hasUnresolvedTestFailure = (row: ConversionDestinationRow): boolean =>
  row.capiLastTestFailureCode !== null &&
  (row.lastSentAt === null ||
    (row.capiLastTestedAt !== null &&
      row.lastSentAt.getTime() < row.capiLastTestedAt.getTime()))

function connectStep(row: ConversionDestinationRow): ConversionSetupStep {
  const checkedAt = row.capiScopeCheckedAt
  if (!row.supported) {
    return step({
      key: "connect",
      status: "blocked",
      required: true,
      reasonCode: "channelUnsupported",
      fixAction: null,
    })
  }
  if (row.platformUnconfigured && row.connection === "notConnected") {
    return step({
      key: "connect",
      status: "blocked",
      required: true,
      reasonCode: "whatsappNotConfigured",
      fixAction: "notifyAdmin",
    })
  }
  if (row.capiLastConnectFailedAt !== null) {
    return step({
      key: "connect",
      status: "actionNeeded",
      required: true,
      reasonCode: "connectFailed",
      detail: { failureCode: row.capiLastConnectFailureCode },
      fixAction: "retryConnect",
      checkedAt,
    })
  }
  if (row.connection === "notConnected") {
    return step({
      key: "connect",
      status: "actionNeeded",
      required: true,
      reasonCode: "notConnected",
      fixAction: "connect",
    })
  }
  if (row.connection === "reconnect") {
    return step({
      key: "connect",
      status: "actionNeeded",
      required: true,
      reasonCode: "reconnect",
      fixAction: "reconnect",
      checkedAt,
    })
  }
  return step({
    key: "connect",
    status: "done",
    required: true,
    reasonCode: null,
    fixAction: null,
    checkedAt,
  })
}

const whenToSendStep = (row: ConversionDestinationRow): ConversionSetupStep =>
  row.enabledRules > 0 || row.hasMetaCapiEvent
    ? step({
        key: "whenToSend",
        status: "done",
        required: true,
        reasonCode: null,
        detail: { enabledRules: row.enabledRules },
        fixAction: null,
      })
    : step({
        key: "whenToSend",
        status: "actionNeeded",
        required: true,
        reasonCode: "noSendingSource",
        fixAction: "addRule",
      })

function testSendStep(row: ConversionDestinationRow): ConversionSetupStep {
  const base = { key: "testSend", required: false } as const
  if (hasUnresolvedTestFailure(row)) {
    return step({
      ...base,
      status: "actionNeeded",
      reasonCode: "testFailed",
      detail: { failureCode: row.capiLastTestFailureCode },
      fixAction: "sendTest",
      checkedAt: row.capiLastTestedAt,
    })
  }
  if (row.capiLastTestSucceededAt !== null || row.lastSentAt !== null) {
    return step({
      ...base,
      status: "done",
      reasonCode: null,
      fixAction: null,
      checkedAt: row.capiLastTestedAt,
    })
  }
  return step({
    ...base,
    status: "actionNeeded",
    reasonCode: "neverTested",
    fixAction: "sendTest",
  })
}

const liveStep = (row: ConversionDestinationRow): ConversionSetupStep =>
  isTestModeOn(row)
    ? step({
        key: "live",
        status: "actionNeeded",
        required: true,
        reasonCode: "testModeOn",
        fixAction: "turnOffTestMode",
      })
    : step({
        key: "live",
        status: "done",
        required: true,
        reasonCode: null,
        fixAction: null,
      })

function receivingStep(row: ConversionDestinationRow): ConversionSetupStep {
  if (isHighFailureRate(row)) {
    return step({
      key: "receiving",
      status: "actionNeeded",
      required: true,
      reasonCode: "highFailureRate",
      detail: { attempts24h: row.attempts24h, failures24h: row.failures24h },
      fixAction: "viewEvents",
    })
  }
  if (row.lastSentAt === null) {
    return step({
      key: "receiving",
      status: "waiting",
      required: true,
      reasonCode: "waitingFirstEvent",
      fixAction: null,
    })
  }
  return step({
    key: "receiving",
    status: "done",
    required: true,
    reasonCode: null,
    fixAction: null,
    checkedAt: row.lastSentAt,
  })
}

/**
 * A destination's classification from its steps: the strongest classification
 * any step's reason maps to (`reasonClassification`), `ready` when none does.
 * `notConnected` and `unavailable` can only come from step 1, because every
 * later step is blocked until step 1 is done.
 */
function deriveClassification(
  steps: ConversionSetupStep[],
): ConversionClassification {
  const classes = new Set(
    steps.flatMap(({ reasonCode }) =>
      reasonCode ? [reasonClassification[reasonCode]] : [],
    ),
  )
  return classificationPrecedence.find((value) => classes.has(value)) ?? "ready"
}

/**
 * The setup state of one Meta destination, derived from stored facts only: no
 * "step done" flag exists anywhere, so it cannot drift. Pure.
 */
export function deriveSetupState(
  row: ConversionDestinationRow,
): ConversionSetupState {
  const connect = connectStep(row)
  // Steps after the first are only meaningful once the Page is connected (a
  // failed re-connect leaves the old connection working, so it still counts).
  const isConnected = row.supported && row.connection === "connected"
  const steps = [
    connect,
    isConnected ? whenToSendStep(row) : blockedStep("whenToSend", true),
    isConnected ? testSendStep(row) : blockedStep("testSend", false),
    isConnected ? liveStep(row) : blockedStep("live", true),
    isConnected ? receivingStep(row) : blockedStep("receiving", true),
  ]

  return {
    classification: deriveClassification(steps),
    stage:
      steps.find(({ required, status }) => required && status !== "done")
        ?.key ?? null,
    steps,
  }
}

/**
 * Where a destination sorts in the default list: needs attention first, then an
 * unfinished setup that already has ad customers, then reporting ones, then
 * unconnected ones that have ad customers, then the rest. The SQL `classRank`
 * mirrors this.
 */
export function classRankOf(
  classification: ConversionClassification,
  adCustomers30d: number,
): number {
  const hasAdCustomers = adCustomers30d > 0
  if (classification === "needsAttention") {
    return 0
  }
  if (classification === "setupNotFinished" && hasAdCustomers) {
    return 1
  }
  if (classification === "ready") {
    return 2
  }
  if (classification === "notConnected" && hasAdCustomers) {
    return 3
  }
  return 4
}

/**
 * The inputs every read of the setup state shares: windows relative to `now`,
 * the thresholds above, the per-channel scope policy and whether the platform
 * admin has set up WhatsApp's dedicated connect (one credential read).
 */
export async function buildDestinationFactsInput(
  workspaceId: string,
  now: Date,
): Promise<ConversionDestinationFactsInput> {
  const workspace = await workspaceService.findById({ id: workspaceId })
  const credential = await platformCredentialService.resolveForOwner({
    ownerId: await resolveCredentialOwnerIdForWorkspace(workspaceId, workspace),
    type: "whatsapp",
  })
  const reportingSince = subDays(now, REPORTING_LOOKBACK_DAYS)

  return {
    workspaceId,
    reportingSince,
    // The rolled-up days start at the local day of the window start, so the probe may
    // include up to a day before it.
    reportingSinceLocalDate: localDateOf(reportingSince, workspace.timezone),
    metaSendingSources: [...new Set(Object.values(metaCapiConversionSource))],
    failureWindowSince: new Date(
      now.getTime() - FAILURE_WINDOW_HOURS * MS_PER_HOUR,
    ),
    maxDeliveryLagMs: MAX_DELIVERY_LAG_MS,
    adCustomersSince7d: subDays(now, AD_CUSTOMER_SHORT_WINDOW_DAYS),
    eventSampleLimit: SETUP_EVENT_SAMPLE_LIMIT,
    highFailureMinAttempts: HIGH_FAILURE_MIN_ATTEMPTS,
    highFailureRatio: HIGH_FAILURE_RATIO,
    scopeRequiredByChannel: CAPI_SCOPE_REQUIRED_BY_CHANNEL,
    whatsappConfigured: Boolean(credential?.config.capiConfigId),
  }
}

/**
 * The setup inputs of the named destinations in a fixed number of queries
 * (never one per destination). Keys that name no live Meta destination are
 * absent from the result.
 */
export async function loadDestinationSetupInputs(input: {
  workspaceId: string
  destinationKeys: string[]
  now?: Date
}): Promise<ConversionDestinationRow[]> {
  const keys = input.destinationKeys.flatMap((destinationKey) => {
    const inbox = inboxOfDestinationKey(destinationKey)
    return inbox ? [inbox] : []
  })
  return await conversionDestinationRepository.listByKeys({
    ...(await buildDestinationFactsInput(
      input.workspaceId,
      input.now ?? new Date(),
    )),
    keys,
  })
}
