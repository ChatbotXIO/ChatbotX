import type { ExternalAgentConnectorErrorCode } from "@chatbotx.io/database/partials"
import type { ExternalAgentConnectorModel } from "@chatbotx.io/database/types"
import type {
  BusinessInfo as MetaBusinessInfo,
  BusinessInfoInput as MetaBusinessInfoInput,
  Faq as MetaFaq,
  Skill as MetaSkill,
  SkillStatus as MetaSkillStatus,
  TestReply as MetaTestReply,
} from "@chatbotx.io/integration-meta-business-agent"

/**
 * The friendly shapes the public API and the UI use, and the only mappers that
 * know Meta's field names (`business_description`, `skill`, `purchase_info`...).
 */

export const AGENT_STATUSES = [
  "notSupported",
  "unavailable",
  "termsRequired",
  "noAccess",
  "notSetUp",
  "off",
  "live",
  "liveForTestNumbers",
] as const
export type AgentStatus = (typeof AGENT_STATUSES)[number]

/**
 * Whether the agent answers customers now. `notLive` only for a positively
 * established inactive state (not set up, switched off, not eligible, channel not
 * covered); `unknown` = the read failed, was busy, or Meta's answer says nothing
 * about the agent (no access, terms not accepted). Never a guess.
 */
export type AgentLiveness = "live" | "notLive" | "unknown"

/** Whether the agent is configured and switched off (a thread Meta AI holds is then ours); `unknown` as for `AgentLiveness`. */
export type AgentDisablement = "disabled" | "notDisabled" | "unknown"

export const INSTRUCTION_REVIEW_STATUSES = [
  "active",
  "inReview",
  "blocked",
] as const
export type InstructionReviewStatus =
  (typeof INSTRUCTION_REVIEW_STATUSES)[number]

export const STORE_CONNECTION_STATUSES = [
  "notConnected",
  "connecting",
  "connected",
  "failed",
  "disconnecting",
] as const
export type StoreConnectionStatus = (typeof STORE_CONNECTION_STATUSES)[number]

export type BusinessInfo = {
  description: string | null
  openingHours: string | null
  address: string | null
  email: string | null
  paymentMethods: string | null
  deliveryAndShipping: string | null
  returnPolicy: string | null
  howToOrder: string | null
}
export type BusinessInfoField = keyof BusinessInfo

/** A partial update: an omitted field keeps its value, `null` clears it. */
export type BusinessInfoPatch = Partial<BusinessInfo>

export type Faq = { id: string; question: string; answer: string }
export type FaqInput = Omit<Faq, "id">
export type FaqPatch = Partial<FaqInput>

export type Instruction = {
  id: string
  name: string
  whenToUse: string
  instructions: string
  reviewStatus: InstructionReviewStatus
}
export type InstructionInput = Omit<Instruction, "id" | "reviewStatus">
export type InstructionPatch = Partial<InstructionInput>

export type StoreConnection = {
  status: StoreConnectionStatus
  connectedAt: Date | null
  tokenPrefix: string | null
  errorCode: ExternalAgentConnectorErrorCode | null
}

export type AgentChecklist = {
  businessInfo: { filledFields: number }
  faqs: { count: number }
  instructions: { active: number; inReview: number; blocked: number }
  storeConnection: { status: StoreConnectionStatus }
}

/**
 * When each setup item counts as done. An instruction still in review or
 * blocked does not count: the agent is not using it yet.
 */
export const CHECKLIST_ITEM_DONE = {
  businessInfo: (checklist) => checklist.businessInfo.filledFields > 0,
  faqs: (checklist) => checklist.faqs.count > 0,
  instructions: (checklist) => checklist.instructions.active > 0,
  storeConnection: (checklist) =>
    checklist.storeConnection.status === "connected",
} as const satisfies Record<
  keyof AgentChecklist,
  (checklist: AgentChecklist) => boolean
>

export const countDoneChecklistItems = (checklist: AgentChecklist): number =>
  Object.values(CHECKLIST_ITEM_DONE).filter((isDone) => isDone(checklist))
    .length

export type AgentOverview = {
  status: AgentStatus
  unavailableReason: string | null
  /** `null` until the number has an agent. */
  checklist: AgentChecklist | null
  checkedAt: Date
}

export const HANDOVER_REASONS = ["missingInformation", "other"] as const
export type HandoverReason = (typeof HANDOVER_REASONS)[number]

export type TestReply = {
  reply: string
  conversationId: string
  quickReplies: string[]
  handoverReason: HandoverReason | null
  noReplyReason: string | null
}

const META_MISSING_INFORMATION_HANDOFF = "business_missing_info"

const isBlank = (value: string | null | undefined): boolean =>
  value === null || value === undefined || value.trim() === ""

/** Meta reports an empty field as `""`; here an empty field is `null`. */
const blankToNull = (value: string | null | undefined): string | null =>
  isBlank(value) ? null : (value ?? null)

export const toBusinessInfo = (meta: MetaBusinessInfo): BusinessInfo => ({
  description: blankToNull(meta.business_description),
  openingHours: blankToNull(meta.contact_info?.hours_of_operation),
  address: blankToNull(meta.contact_info?.address),
  email: blankToNull(meta.contact_info?.email),
  paymentMethods: blankToNull(meta.payment_method),
  deliveryAndShipping: blankToNull(meta.delivery_and_shipping),
  returnPolicy: blankToNull(meta.return_policy),
  howToOrder: blankToNull(meta.purchase_info),
})

/**
 * Meta keeps any field a PUT leaves out and rejects `null`, so every field is
 * sent and a cleared one is `""`. Inside `contact_info` Meta ignores `""`: see
 * `clearsContactField`.
 */
const orEmpty = (value: string | null): string => value ?? ""

export const toMetaBusinessInfo = (
  info: BusinessInfo,
): MetaBusinessInfoInput => ({
  business_description: orEmpty(info.description),
  payment_method: orEmpty(info.paymentMethods),
  delivery_and_shipping: orEmpty(info.deliveryAndShipping),
  return_policy: orEmpty(info.returnPolicy),
  purchase_info: orEmpty(info.howToOrder),
  contact_info: {
    email: orEmpty(info.email),
    hours_of_operation: orEmpty(info.openingHours),
    address: orEmpty(info.address),
  },
})

const CONTACT_FIELDS = [
  "openingHours",
  "address",
  "email",
] as const satisfies readonly BusinessInfoField[]

/**
 * True when the change empties a field that lives in Meta's `contact_info`.
 * Verified live: a PUT cannot empty those (`""` is ignored, `null` is a 400),
 * only `DELETE business_info` can, so the caller resets and writes the rest back.
 */
export const clearsContactField = (
  current: BusinessInfo,
  merged: BusinessInfo,
): boolean =>
  CONTACT_FIELDS.some(
    (field) => !isBlank(current[field]) && isBlank(merged[field]),
  )

/** Applies a patch over the current info: only the fields it names change. */
export const mergeBusinessInfo = (
  current: BusinessInfo,
  patch: BusinessInfoPatch,
): BusinessInfo => ({ ...current, ...patch })

export const countFilledBusinessInfoFields = (info: BusinessInfo): number =>
  Object.values(info).filter((value) => value !== null && value.trim() !== "")
    .length

export const toFaq = (meta: MetaFaq): Faq => ({
  id: meta.id,
  question: meta.question,
  answer: meta.answer,
})

const REVIEW_STATUS_BY_META: Record<MetaSkillStatus, InstructionReviewStatus> =
  {
    active: "active",
    pending_review: "inReview",
    blocked: "blocked",
  }

export const toInstruction = (meta: MetaSkill): Instruction => ({
  id: meta.id,
  name: meta.title ?? "",
  whenToUse: meta.description ?? "",
  instructions: meta.skill,
  // Meta omits the status of a skill that never needed a review.
  reviewStatus: meta.status ? REVIEW_STATUS_BY_META[meta.status] : "active",
})

/** A Meta skill is `title` (the readable slug), `description` (when to use) and `skill` (the instructions). */
export const toMetaSkillInput = (input: InstructionInput) => ({
  title: input.name,
  description: input.whenToUse,
  skill: input.instructions,
})

export const toTestReply = (meta: MetaTestReply): TestReply => {
  let handoverReason: HandoverReason | null = null
  if (meta.handoff_reason) {
    handoverReason =
      meta.handoff_reason === META_MISSING_INFORMATION_HANDOFF
        ? "missingInformation"
        : "other"
  }
  return {
    reply: meta.agent_response,
    conversationId: meta.conversation_id,
    quickReplies: meta.quick_replies ?? [],
    handoverReason,
    noReplyReason: meta.no_response_reason ?? null,
  }
}

const CONNECTION_STATUS_BY_ROW: Record<
  ExternalAgentConnectorModel["status"],
  StoreConnectionStatus
> = {
  pending: "connecting",
  active: "connected",
  failed: "failed",
  revoking: "disconnecting",
}

const NOT_CONNECTED_STORE_CONNECTION: StoreConnection = {
  status: "notConnected",
  connectedAt: null,
  tokenPrefix: null,
  errorCode: null,
}

export const toStoreConnection = (
  row: ExternalAgentConnectorModel | null,
): StoreConnection =>
  row
    ? {
        status: CONNECTION_STATUS_BY_ROW[row.status],
        connectedAt: row.connectedAt,
        tokenPrefix: row.tokenPrefix,
        errorCode: row.lastErrorCode ?? null,
      }
    : NOT_CONNECTED_STORE_CONNECTION
