import {
  CHECKLIST_ITEM_DONE,
  type ESSENTIAL_CHECKLIST_ITEMS,
} from "@chatbotx.io/business/meta-business-agent/schema"
import type { useTranslations } from "next-intl"
import type { z } from "zod"
import type { AgentOverviewResource } from "../schema/agent"
import type { setupSummaryResource } from "../schema/audience"
import { resolveInstructionsStatus } from "./panel-state"
import { CONNECT_FAILURE_KEYS } from "./store-connection"

type Translate = ReturnType<typeof useTranslations>

export type Checklist = NonNullable<AgentOverviewResource["checklist"]>
export type SetupSummary = z.infer<typeof setupSummaryResource>
type SummarySectionKey = Exclude<keyof SetupSummary, "checkedAt">
type ReadySection<TKey extends SummarySectionKey> = Extract<
  SetupSummary[TKey],
  { state: "ready" }
>

export type SetupRowId =
  | "businessInfo"
  | "faqs"
  | "instructions"
  | "files"
  | "websites"
  | "storeConnection"
  | "connections"
  | "audience"
  | "noReply"
  | "behaviour"
  | "usageLimits"

export type RowTone = "success" | "warning" | "neutral" | "destructive"

/** What a row's button does: open the row's dialog, or disconnect the store. */
export type RowActionKind = "open" | "disconnectStore" | "checkAgain"

export type RowAction = {
  labelKey: string
  kind: RowActionKind
  isDisabled: boolean
  isBusy: boolean
}

export type RowSpec = {
  id: SetupRowId
  titleKey: string
  isOptional: boolean
  tone: RowTone
  /** `null` while the setup summary loads: the row shows a skeleton. */
  pill: string | null
  summary: string | null
  actions: RowAction[]
  /** The row's summary ends with a link to the Inbox. */
  hasInboxLink: boolean
  /** A link out to Meta that finishes what the row says is missing. */
  metaLink: { labelKey: string; target: "routing" } | null
}

export type SetupRowsInput = {
  t: Translate
  checklist: Checklist
  /** `undefined` while it loads. */
  summary: SetupSummary | undefined
  status: AgentOverviewResource["status"]
  canManage: boolean
  /** Polling for the store connection gave up while it was still changing. */
  isStoreCheckStale?: boolean
  /** Polling for the websites being read gave up while one was still reading. */
  isWebsiteCheckStale?: boolean
  /** Why the last store connection attempt failed, when it is known. */
  storeErrorCode?: keyof typeof CONNECT_FAILURE_KEYS | null
}

const ESSENTIAL_ROW_TITLES = {
  businessInfo: "metaBusinessAgent.checklist.businessInfo.title",
  faqs: "metaBusinessAgent.checklist.faqs.title",
  instructions: "metaBusinessAgent.checklist.instructions.title",
} as const satisfies Record<(typeof ESSENTIAL_CHECKLIST_ITEMS)[number], string>

const STORE_PILLS = {
  connected: {
    tone: "success",
    pillKey: "metaBusinessAgent.setup.pills.connected",
    summaryKey: "metaBusinessAgent.setup.store.connected",
  },
  connecting: {
    tone: "warning",
    pillKey: "metaBusinessAgent.setup.pills.connecting",
    summaryKey: "metaBusinessAgent.setup.store.connecting",
  },
  disconnecting: {
    tone: "warning",
    pillKey: "metaBusinessAgent.setup.pills.disconnecting",
    summaryKey: "metaBusinessAgent.setup.store.disconnecting",
  },
  failed: {
    tone: "destructive",
    pillKey: "metaBusinessAgent.setup.pills.failed",
    summaryKey: "metaBusinessAgent.setup.store.failed",
  },
  notConnected: {
    tone: "neutral",
    pillKey: "metaBusinessAgent.setup.pills.notConnected",
    summaryKey: "metaBusinessAgent.setup.store.notConnected",
  },
} as const satisfies Record<
  Checklist["storeConnection"]["status"],
  { tone: RowTone; pillKey: string; summaryKey: string }
>

const row = (
  id: SetupRowId,
  titleKey: string,
  isOptional: boolean,
  rest: Partial<RowSpec> & Pick<RowSpec, "tone" | "pill" | "summary">,
): RowSpec => ({
  id,
  titleKey,
  isOptional,
  actions: [],
  hasInboxLink: false,
  metaLink: null,
  ...rest,
})

const openAction = (
  labelKey: string,
  isDisabled = false,
  isBusy = false,
): RowAction => ({ labelKey, kind: "open", isDisabled, isBusy })

/** A phase-2 dialog is readable by a member: it opens read-only. */
const dialogAction = (
  canManage: boolean,
  adminLabelKey: string,
): RowAction[] => [openAction(canManage ? adminLabelKey : "actions.view")]

/** A phase-1 dialog has no read-only form: only an admin gets its button. */
const adminOnlyAction = (canManage: boolean, labelKey: string): RowAction[] =>
  canManage ? [openAction(labelKey)] : []

const unavailableRow = (
  { t }: SetupRowsInput,
  id: SetupRowId,
  titleKey: string,
  actions: RowAction[],
): RowSpec =>
  row(id, titleKey, true, {
    tone: "warning",
    pill: t("metaBusinessAgent.setup.pills.unknown"),
    summary: t("metaBusinessAgent.setup.unavailable"),
    actions,
  })

const loadingRow = (
  id: SetupRowId,
  titleKey: string,
  isOptional: boolean,
): RowSpec =>
  row(id, titleKey, isOptional, {
    tone: "neutral",
    pill: null,
    summary: null,
  })

/** A summary section's state: still loading, unavailable, or ready with its numbers. */
type SectionRead<TKey extends SummarySectionKey> =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "ready"; section: ReadySection<TKey> }

const isReady = <TKey extends SummarySectionKey>(
  section: SetupSummary[TKey],
): section is ReadySection<TKey> => section.state === "ready"

const readSection = <TKey extends SummarySectionKey>(
  summary: SetupSummary | undefined,
  key: TKey,
): SectionRead<TKey> => {
  if (summary === undefined) {
    return { kind: "loading" }
  }
  const section = summary[key]
  return isReady(section) ? { kind: "ready", section } : { kind: "unavailable" }
}

// ------------------------------------------------------------ Essentials rows

type InstructionsRowCopy = Pick<RowSpec, "tone"> & {
  pillKey: string
  /** Replaces the counts when the owner has to act on, or wait for, Meta. */
  helpKey: string | null
}

/** One entry per state of the instructions, so "in review" and "blocked" never read as "to do". */
const INSTRUCTIONS_ROW_COPY = {
  active: {
    tone: "success",
    pillKey: "metaBusinessAgent.setup.pills.done",
    helpKey: null,
  },
  inReview: {
    tone: "warning",
    pillKey: "metaBusinessAgent.setup.pills.inReview",
    helpKey: "metaBusinessAgent.checklist.instructions.inReviewHelp",
  },
  blocked: {
    tone: "destructive",
    pillKey: "metaBusinessAgent.setup.pills.blocked",
    helpKey: "metaBusinessAgent.checklist.instructions.blockedHelp",
  },
  none: {
    tone: "warning",
    pillKey: "metaBusinessAgent.setup.pills.toDo",
    helpKey: null,
  },
} as const satisfies Record<
  ReturnType<typeof resolveInstructionsStatus>,
  InstructionsRowCopy
>

const instructionSummary = (t: Translate, checklist: Checklist): string => {
  const { active, inReview, blocked } = checklist.instructions
  const total = active + inReview + blocked
  const help =
    INSTRUCTIONS_ROW_COPY[resolveInstructionsStatus(checklist.instructions)]
      .helpKey
  const parts = [
    active > 0
      ? t("metaBusinessAgent.checklist.instructions.active", { count: active })
      : null,
    inReview > 0
      ? t("metaBusinessAgent.checklist.instructions.inReview", {
          count: inReview,
        })
      : null,
    blocked > 0
      ? t("metaBusinessAgent.checklist.instructions.blocked", {
          count: blocked,
        })
      : null,
  ].filter((part) => part !== null)
  return [
    t("metaBusinessAgent.checklist.instructions.total", { count: total }),
    parts.join(", "),
    help === null ? null : t(help),
  ]
    .filter(Boolean)
    .join(" · ")
}

/** Blocked instructions are fixed by editing them, so the button says "Edit". */
const instructionsActionKey = (
  instructions: Checklist["instructions"],
  total: number,
): string => {
  if (total === 0) {
    return "actions.add"
  }
  return resolveInstructionsStatus(instructions) === "blocked"
    ? "actions.edit"
    : "actions.manage"
}

export const buildKnowledgeRows = (input: SetupRowsInput): RowSpec[] => {
  const { t, checklist, canManage } = input
  const { businessInfo, faqs, instructions } = checklist
  const instructionTotal =
    instructions.active + instructions.inReview + instructions.blocked
  const instructionsCopy =
    INSTRUCTIONS_ROW_COPY[resolveInstructionsStatus(instructions)]
  const doneTone = (isDone: boolean): RowTone =>
    isDone ? "success" : "warning"
  const donePill = (isDone: boolean): string =>
    t(
      isDone
        ? "metaBusinessAgent.setup.pills.done"
        : "metaBusinessAgent.setup.pills.toDo",
    )

  const essentials: RowSpec[] = [
    row("businessInfo", ESSENTIAL_ROW_TITLES.businessInfo, false, {
      tone: doneTone(CHECKLIST_ITEM_DONE.businessInfo(checklist)),
      pill: donePill(CHECKLIST_ITEM_DONE.businessInfo(checklist)),
      summary:
        businessInfo.filledFields > 0
          ? t("metaBusinessAgent.checklist.businessInfo.summary", {
              count: businessInfo.filledFields,
            })
          : t("metaBusinessAgent.checklist.businessInfo.empty"),
      actions: adminOnlyAction(
        canManage,
        businessInfo.filledFields > 0 ? "actions.edit" : "actions.add",
      ),
    }),
    row("faqs", ESSENTIAL_ROW_TITLES.faqs, false, {
      tone: doneTone(CHECKLIST_ITEM_DONE.faqs(checklist)),
      pill: donePill(CHECKLIST_ITEM_DONE.faqs(checklist)),
      summary:
        faqs.count > 0
          ? t("metaBusinessAgent.checklist.faqs.summary", { count: faqs.count })
          : t("metaBusinessAgent.checklist.faqs.empty"),
      actions: adminOnlyAction(
        canManage,
        faqs.count > 0 ? "actions.manage" : "actions.add",
      ),
    }),
    row("instructions", ESSENTIAL_ROW_TITLES.instructions, false, {
      tone: instructionsCopy.tone,
      pill: t(instructionsCopy.pillKey),
      summary:
        instructionTotal > 0
          ? instructionSummary(t, checklist)
          : t("metaBusinessAgent.checklist.instructions.empty"),
      actions: adminOnlyAction(
        canManage,
        instructionsActionKey(instructions, instructionTotal),
      ),
    }),
  ]

  return [...essentials, filesRow(input), websitesRow(input)]
}

const FILES_TITLE = "metaBusinessAgent.setup.files.title"
const WEBSITES_TITLE = "metaBusinessAgent.setup.websites.title"

const filesRow = (input: SetupRowsInput): RowSpec => {
  const { t, summary, canManage } = input
  const actions = dialogAction(canManage, "actions.manage")
  const read = readSection(summary, "files")
  if (read.kind === "loading") {
    return loadingRow("files", FILES_TITLE, true)
  }
  if (read.kind === "unavailable") {
    return unavailableRow(input, "files", FILES_TITLE, actions)
  }
  const { count } = read.section
  return row("files", FILES_TITLE, true, {
    tone: count > 0 ? "success" : "neutral",
    pill:
      count > 0
        ? t("metaBusinessAgent.setup.files.added", { count })
        : t("metaBusinessAgent.setup.pills.none"),
    summary:
      count > 0
        ? t("metaBusinessAgent.setup.files.summary", { count })
        : t("metaBusinessAgent.setup.files.empty"),
    actions,
  })
}

const websitesRow = (input: SetupRowsInput): RowSpec => {
  const { t, summary, canManage } = input
  const actions = dialogAction(canManage, "actions.manage")
  const read = readSection(summary, "websites")
  if (read.kind === "loading") {
    return loadingRow("websites", WEBSITES_TITLE, true)
  }
  if (read.kind === "unavailable") {
    return unavailableRow(input, "websites", WEBSITES_TITLE, actions)
  }
  const { total, reading, stillReading, failed } = read.section
  const checkAgain: RowAction[] =
    reading + stillReading > 0 && input.isWebsiteCheckStale
      ? [
          {
            labelKey: "metaBusinessAgent.checkAgain",
            kind: "checkAgain",
            isDisabled: false,
            isBusy: false,
          },
        ]
      : []
  const parts = [
    t("metaBusinessAgent.setup.websites.summary", { count: total }),
    reading > 0 ? t("metaBusinessAgent.setup.websites.readingNote") : null,
    stillReading > 0
      ? t("metaBusinessAgent.setup.websites.stillReadingNote")
      : null,
    failed > 0
      ? t("metaBusinessAgent.setup.websites.failedNote", { count: failed })
      : null,
  ].filter((part) => part !== null)

  if (total === 0) {
    return row("websites", WEBSITES_TITLE, true, {
      tone: "neutral",
      pill: t("metaBusinessAgent.setup.pills.none"),
      summary: t("metaBusinessAgent.setup.websites.empty"),
      actions,
    })
  }
  const toneAndPill = ((): Pick<RowSpec, "tone" | "pill"> => {
    if (reading > 0) {
      return {
        tone: "warning",
        pill: t("metaBusinessAgent.setup.pills.reading"),
      }
    }
    if (stillReading > 0) {
      return {
        tone: "warning",
        pill: t("metaBusinessAgent.setup.pills.stillReading"),
      }
    }
    if (failed > 0) {
      return {
        tone: "destructive",
        pill: t("metaBusinessAgent.setup.pills.problem"),
      }
    }
    return { tone: "success", pill: t("metaBusinessAgent.setup.pills.ready") }
  })()
  return row("websites", WEBSITES_TITLE, true, {
    ...toneAndPill,
    summary: parts.join(" · "),
    actions: [...checkAgain, ...actions],
  })
}

// ------------------------------------------------------------- What it can do

/** The store connection is changing at Meta (a worker finishes the transition). */
export const isStoreBusyStatus = (
  status: Checklist["storeConnection"]["status"],
): boolean => status === "connecting" || status === "disconnecting"

export const buildStoreRow = ({
  t,
  checklist,
  canManage,
  isStoreCheckStale = false,
  storeErrorCode = null,
}: SetupRowsInput): RowSpec => {
  const { status } = checklist.storeConnection
  const config = STORE_PILLS[status]
  const isBusy = isStoreBusyStatus(status)
  const isStale = isBusy && isStoreCheckStale
  const isConnected = status === "connected"
  const actions: RowAction[] = []
  if (canManage) {
    if (isConnected || status === "failed") {
      actions.push({
        labelKey: "actions.disconnect",
        kind: "disconnectStore",
        isDisabled: false,
        isBusy: false,
      })
    }
    if (isStale) {
      actions.push({
        labelKey: "metaBusinessAgent.checkAgain",
        kind: "checkAgain",
        isDisabled: false,
        isBusy: false,
      })
    } else if (!isConnected) {
      actions.push({
        labelKey: status === "failed" ? "actions.retry" : "actions.connect",
        kind: "open",
        isDisabled: isBusy,
        isBusy,
      })
    }
  }
  const failureKey =
    status === "failed" && storeErrorCode !== null
      ? CONNECT_FAILURE_KEYS[storeErrorCode]
      : null
  const summary = isStale
    ? t("metaBusinessAgent.setup.store.stale")
    : [t(config.summaryKey), failureKey === null ? null : t(failureKey)]
        .filter((part) => part !== null)
        .join(" ")
  return row(
    "storeConnection",
    "metaBusinessAgent.checklist.storeConnection.title",
    true,
    {
      tone: config.tone,
      pill: t(config.pillKey),
      summary,
      actions,
    },
  )
}

const CONNECTIONS_TITLE = "metaBusinessAgent.setup.connections.title"

export const buildConnectionsRow = (input: SetupRowsInput): RowSpec => {
  const { t, summary, canManage } = input
  const actions = dialogAction(canManage, "actions.manage")
  const read = readSection(summary, "connections")
  if (read.kind === "loading") {
    return loadingRow("connections", CONNECTIONS_TITLE, true)
  }
  if (read.kind === "unavailable") {
    return unavailableRow(input, "connections", CONNECTIONS_TITLE, actions)
  }
  const { count, withProblems } = read.section
  if (count === 0) {
    return row("connections", CONNECTIONS_TITLE, true, {
      tone: "neutral",
      pill: t("metaBusinessAgent.setup.pills.none"),
      summary: t("metaBusinessAgent.setup.connections.empty"),
      actions,
    })
  }
  return row("connections", CONNECTIONS_TITLE, true, {
    tone: withProblems > 0 ? "warning" : "success",
    pill:
      withProblems > 0
        ? t("metaBusinessAgent.setup.pills.needsAttention")
        : t("metaBusinessAgent.setup.pills.connected"),
    summary: [
      t("metaBusinessAgent.setup.connections.summary", { count }),
      withProblems > 0
        ? t("metaBusinessAgent.setup.connections.problems", {
            count: withProblems,
          })
        : null,
    ]
      .filter((part) => part !== null)
      .join(" · "),
    actions,
  })
}

// ---------------------------------------------------------- Who the AI answers

const AUDIENCE_TITLE = "metaBusinessAgent.setup.audience.title"
const NO_REPLY_TITLE = "metaBusinessAgent.setup.noReply.title"
const BEHAVIOUR_TITLE = "metaBusinessAgent.setup.behaviour.title"

type AudienceCopy = { tone: RowTone; pillKey: string }

const AUDIENCE_PILLS = {
  off: { tone: "neutral", pillKey: "metaBusinessAgent.setup.pills.off" },
  testNumbers: {
    tone: "warning",
    pillKey: "metaBusinessAgent.setup.pills.testOnly",
  },
  everyone: {
    tone: "success",
    pillKey: "metaBusinessAgent.setup.pills.everyone",
  },
} as const satisfies Record<string, AudienceCopy>

type AudienceKind = keyof typeof AUDIENCE_PILLS

const audienceKind = (
  status: AgentOverviewResource["status"],
): AudienceKind => {
  if (status === "live") {
    return "everyone"
  }
  return status === "liveForTestNumbers" ? "testNumbers" : "off"
}

export const buildAudienceRow = (input: SetupRowsInput): RowSpec => {
  const { t, summary, canManage, status } = input
  const kind = audienceKind(status)
  const config = AUDIENCE_PILLS[kind]
  const read = readSection(summary, "testNumbers")
  const count = read.kind === "ready" ? read.section.count : null
  const countText = (key: string): string =>
    count === null
      ? t("metaBusinessAgent.setup.audience.testNumbersUnknown")
      : t(key, { count })

  const text = ((): string => {
    if (kind === "everyone") {
      return t("metaBusinessAgent.setup.audience.everyone")
    }
    if (kind === "testNumbers") {
      return countText("metaBusinessAgent.setup.audience.testNumbers")
    }
    return count !== null && count > 0
      ? t("metaBusinessAgent.setup.audience.offWithTesters", { count })
      : t("metaBusinessAgent.setup.audience.offNobody")
  })()

  return row("audience", AUDIENCE_TITLE, true, {
    tone: config.tone,
    pill: summary === undefined ? null : t(config.pillKey),
    summary: summary === undefined ? null : text,
    actions: dialogAction(canManage, "metaBusinessAgent.setup.change"),
  })
}

export const buildNoReplyRow = ({
  t,
  summary,
  status,
}: SetupRowsInput): RowSpec => {
  const read = readSection(summary, "noReplySeen")
  if (read.kind === "loading") {
    return loadingRow("noReply", NO_REPLY_TITLE, false)
  }
  if (read.kind === "unavailable") {
    return row("noReply", NO_REPLY_TITLE, false, {
      tone: "warning",
      pill: t("metaBusinessAgent.setup.pills.unknown"),
      summary: t("metaBusinessAgent.setup.unavailable"),
    })
  }
  // ChatbotX cannot see replies: it needs routing access (to take chats back,
  // and to see them) that only the business can grant in Meta.
  const unavailable = row("noReply", NO_REPLY_TITLE, false, {
    tone: "warning",
    pill: t("metaBusinessAgent.setup.pills.unknown"),
    summary: t("metaBusinessAgent.setup.noReply.monitoringUnavailable"),
    metaLink: {
      labelKey: "metaBusinessAgent.setup.noReply.openRouting",
      target: "routing",
    },
  })
  // The reply watch only arms while the AI answers; with the agent off its
  // missing monitoring is expected, not a warning.
  const isMonitoringIdle =
    read.section.monitoring === "unavailable" && audienceKind(status) === "off"
  if (read.section.monitoring === "unavailable" && !isMonitoringIdle) {
    return unavailable
  }
  const { pending, autoTaken7d, flagged } = read.section
  const parts = [
    autoTaken7d > 0
      ? t("metaBusinessAgent.setup.noReply.autoTaken", { count: autoTaken7d })
      : null,
    flagged > 0
      ? t("metaBusinessAgent.setup.noReply.flagged", { count: flagged })
      : null,
    pending > 0
      ? t("metaBusinessAgent.setup.noReply.pending", { count: pending })
      : null,
  ].filter((part) => part !== null)

  if (parts.length === 0 && isMonitoringIdle) {
    return row("noReply", NO_REPLY_TITLE, false, {
      tone: "neutral",
      pill: t("metaBusinessAgent.setup.pills.off"),
      summary: t("metaBusinessAgent.setup.noReply.idle"),
    })
  }
  if (parts.length === 0) {
    return row("noReply", NO_REPLY_TITLE, false, {
      tone: "success",
      pill: t("metaBusinessAgent.setup.pills.none"),
      summary: t(
        status === "live"
          ? "metaBusinessAgent.setup.noReply.allClearEveryone"
          : "metaBusinessAgent.setup.noReply.allClear",
      ),
    })
  }
  const needsAttention = flagged + pending > 0
  return row("noReply", NO_REPLY_TITLE, false, {
    tone: needsAttention ? "warning" : "success",
    pill: needsAttention
      ? t("metaBusinessAgent.setup.pills.flagged", { count: flagged + pending })
      : t("metaBusinessAgent.setup.pills.none"),
    summary: parts.join(" · "),
    hasInboxLink: true,
  })
}

export const buildBehaviourRow = (input: SetupRowsInput): RowSpec => {
  const { t, summary, canManage } = input
  const actions = dialogAction(canManage, "actions.edit")
  const read = readSection(summary, "behaviour")
  if (read.kind === "loading") {
    return loadingRow("behaviour", BEHAVIOUR_TITLE, true)
  }
  if (read.kind === "unavailable") {
    return unavailableRow(input, "behaviour", BEHAVIOUR_TITLE, actions)
  }
  const { releaseAfterHandoff, followUp, neverSayCount } = read.section
  const isDefault =
    releaseAfterHandoff && followUp === "off" && neverSayCount === 0
  return row("behaviour", BEHAVIOUR_TITLE, true, {
    tone: "neutral",
    pill: t(
      isDefault
        ? "metaBusinessAgent.setup.pills.default"
        : "metaBusinessAgent.setup.pills.customised",
    ),
    summary: [
      t(
        releaseAfterHandoff
          ? "metaBusinessAgent.setup.behaviour.letsGo"
          : "metaBusinessAgent.setup.behaviour.keepsChat",
      ),
      t(
        followUp === "on"
          ? "metaBusinessAgent.setup.behaviour.followUpOn"
          : "metaBusinessAgent.setup.behaviour.followUpOff",
      ),
      neverSayCount > 0
        ? t("metaBusinessAgent.setup.behaviour.phrases", {
            count: neverSayCount,
          })
        : null,
    ]
      .filter((part) => part !== null)
      .join(" · "),
    actions,
  })
}
