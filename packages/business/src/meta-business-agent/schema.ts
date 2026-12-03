import type { ExternalAgentConnectorErrorCode } from "@chatbotx.io/database/partials"
import type { ExternalAgentConnectorModel } from "@chatbotx.io/database/types"
import type {
  BusinessInfo as MetaBusinessInfo,
  BusinessInfoInput as MetaBusinessInfoInput,
  Faq as MetaFaq,
  Skill as MetaSkill,
  SkillStatus as MetaSkillStatus,
  TestReply as MetaTestReply,
  UiComponent as MetaUiComponent,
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

/** The setup items the agent cannot answer well without; the rest (store, files, websites...) is optional. */
export const ESSENTIAL_CHECKLIST_ITEMS = [
  "businessInfo",
  "faqs",
  "instructions",
] as const satisfies readonly (keyof AgentChecklist)[]

/** "Essentials: x of 3". */
export const countDoneEssentialItems = (checklist: AgentChecklist): number =>
  ESSENTIAL_CHECKLIST_ITEMS.filter((item) =>
    CHECKLIST_ITEM_DONE[item](checklist),
  ).length

export type AgentOverview = {
  status: AgentStatus
  unavailableReason: string | null
  /** `null` until the number has an agent. */
  checklist: AgentChecklist | null
  checkedAt: Date
}

export const HANDOVER_REASONS = ["missingInformation", "other"] as const
export type HandoverReason = (typeof HANDOVER_REASONS)[number]

/**
 * What a simulated reply shows. Media is never fetched: only text and hosts
 * reach the preview, and the raw ids stay in the "Technical details" fields.
 */
type TestUiComponentBase = { id: string | null }
export type ReplyButtonsComponent = TestUiComponentBase & {
  type: "replyButtons"
  bodyText: string
  buttons: string[]
}
export type ListComponent = TestUiComponentBase & {
  type: "list"
  bodyText: string
  buttonText: string
  rows: { title: string; description: string | null }[]
}
export type CtaUrlComponent = TestUiComponentBase & {
  type: "ctaUrl"
  bodyText: string
  buttonLabel: string
  host: string | null
}
export type CatalogMessageComponent = TestUiComponentBase & {
  type: "catalogMessage"
  bodyText: string
}
export type MultiProductComponent = TestUiComponentBase & {
  type: "multiProduct"
  headerText: string
  bodyText: string
  productRetailerIds: string[]
}
export type MediaComponent = TestUiComponentBase & {
  type: "image" | "video"
  caption: string | null
  host: string | null
}
export type DocumentComponent = TestUiComponentBase & {
  type: "document"
  fileName: string | null
  caption: string | null
  host: string | null
}
export type LocationComponent = TestUiComponentBase & {
  type: "location"
  name: string | null
  address: string | null
  latitude: number
  longitude: number
}
export type LocationRequestComponent = TestUiComponentBase & {
  type: "locationRequest"
  bodyText: string
}
export type QuickReplyCarouselComponent = TestUiComponentBase & {
  type: "carouselQuickReply" | "carouselMultiQuickReply"
  bodyText: string
  cards: { text: string; imageHost: string | null; buttons: string[] }[]
}
export type UrlCarouselComponent = TestUiComponentBase & {
  type: "carouselUrl"
  bodyText: string
  cards: {
    text: string
    imageHost: string | null
    buttonLabel: string
    host: string | null
  }[]
}
export type FlowComponent = TestUiComponentBase & {
  type: "flow"
  flowId: number
}
/** A type Meta added after this mapper, or a known one whose content could not be read. */
export type UnsupportedComponent = TestUiComponentBase & {
  type: "unsupported"
  originalType: string
}
export type TestUiComponent =
  | ReplyButtonsComponent
  | ListComponent
  | CtaUrlComponent
  | CatalogMessageComponent
  | MultiProductComponent
  | MediaComponent
  | DocumentComponent
  | LocationComponent
  | LocationRequestComponent
  | QuickReplyCarouselComponent
  | UrlCarouselComponent
  | FlowComponent
  | UnsupportedComponent

export type TestReply = {
  /** Meta's id of the reply (`<conversation_id>_<ms>`). */
  messageId: string
  reply: string
  conversationId: string
  quickReplies: string[]
  handoverReason: HandoverReason | null
  noReplyReason: string | null
  productVariantIds: string[]
  uiComponents: TestUiComponent[]
  /** Always true: the output is simulated and does not confirm delivery. */
  simulated: true
  /** When the reply was produced (Meta sends seconds). */
  repliedAt: Date | null
}

const META_MISSING_INFORMATION_HANDOFF = "business_missing_info"

const isBlank = (value: string | null | undefined): boolean =>
  value === null || value === undefined || value.trim() === ""

/** Meta reports an empty field as `""`; here an empty field is `null`. */
export const blankToNull = (value: string | null | undefined): string | null =>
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

export const SECONDS_TO_MS = 1000

/** The host of a URL a component carries; the URL itself is never shown. */
const hostOf = (url: string | null | undefined): string | null => {
  if (!url) {
    return null
  }
  try {
    return new URL(url).host
  } catch {
    return null
  }
}

const unsupportedComponent = (
  component: MetaUiComponent,
): UnsupportedComponent => ({
  type: "unsupported",
  id: component.id ?? null,
  originalType:
    component.component_type === "unsupported"
      ? component.original_type
      : component.component_type,
})

/** One mapper per documented `component_type`; each returns `null` for a component with no content. */
const toTestUiComponent = (
  component: MetaUiComponent,
): TestUiComponent | null => {
  const id = component.id ?? null
  switch (component.component_type) {
    case "interactive_reply_buttons":
      return component.interactive_reply_buttons
        ? {
            type: "replyButtons",
            id,
            bodyText: component.interactive_reply_buttons.body_text,
            buttons: component.interactive_reply_buttons.buttons.map(
              (button) => button.title,
            ),
          }
        : null
    case "interactive_list":
      return component.interactive_list
        ? {
            type: "list",
            id,
            bodyText: component.interactive_list.body_text,
            buttonText: component.interactive_list.button_text,
            rows: component.interactive_list.rows.map((row) => ({
              title: row.title,
              description: row.description ?? null,
            })),
          }
        : null
    case "cta_url":
      return component.cta_url
        ? {
            type: "ctaUrl",
            id,
            bodyText: component.cta_url.body_text,
            buttonLabel: component.cta_url.button_label_text,
            host: hostOf(component.cta_url.button_url),
          }
        : null
    case "catalog_message":
      return component.catalog_message
        ? {
            type: "catalogMessage",
            id,
            bodyText: component.catalog_message.body_text,
          }
        : null
    case "multi_product":
      return component.multi_product
        ? {
            type: "multiProduct",
            id,
            headerText: component.multi_product.header_text,
            bodyText: component.multi_product.body_text,
            productRetailerIds: component.multi_product.product_retailer_ids,
          }
        : null
    case "image":
      return component.image
        ? {
            type: "image",
            id,
            caption: blankToNull(component.image.body_text),
            host: hostOf(component.image.image_url),
          }
        : null
    case "video":
      return component.video
        ? {
            type: "video",
            id,
            caption: blankToNull(component.video.caption),
            host: hostOf(component.video.video_url),
          }
        : null
    case "document":
      return component.document
        ? {
            type: "document",
            id,
            fileName: blankToNull(component.document.filename),
            caption: blankToNull(component.document.caption),
            host: hostOf(component.document.document_url),
          }
        : null
    case "location":
      return component.location
        ? {
            type: "location",
            id,
            name: blankToNull(component.location.name),
            address: blankToNull(component.location.address),
            latitude: component.location.latitude,
            longitude: component.location.longitude,
          }
        : null
    case "location_request":
      return component.location_request
        ? {
            type: "locationRequest",
            id,
            bodyText: component.location_request.body_text,
          }
        : null
    case "carousel_quick_reply":
      return component.carousel_quick_reply
        ? {
            type: "carouselQuickReply",
            id,
            bodyText: component.carousel_quick_reply.body_text,
            cards: component.carousel_quick_reply.cards.map((card) => ({
              text: card.card_text,
              imageHost: hostOf(card.image_url),
              buttons: [card.button_text],
            })),
          }
        : null
    case "carousel_multi_quick_reply":
      return component.carousel_multi_quick_reply
        ? {
            type: "carouselMultiQuickReply",
            id,
            bodyText: component.carousel_multi_quick_reply.body_text,
            cards: component.carousel_multi_quick_reply.cards.map((card) => ({
              text: card.card_text,
              imageHost: hostOf(card.image_url),
              buttons: card.buttons.map((button) => button.button_text),
            })),
          }
        : null
    case "carousel_url":
      return component.carousel_url
        ? {
            type: "carouselUrl",
            id,
            bodyText: component.carousel_url.body_text,
            cards: component.carousel_url.cards.map((card) => ({
              text: card.card_text,
              imageHost: hostOf(card.image_url),
              buttonLabel: card.button_display_text,
              host: hostOf(card.button_url),
            })),
          }
        : null
    case "flow":
      return component.flow
        ? { type: "flow", id, flowId: component.flow.flow_id }
        : null
    case "unsupported":
      return null
    default:
      return component satisfies never
  }
}

export const toTestReply = (meta: MetaTestReply): TestReply => {
  let handoverReason: HandoverReason | null = null
  if (meta.handoff_reason) {
    handoverReason =
      meta.handoff_reason === META_MISSING_INFORMATION_HANDOFF
        ? "missingInformation"
        : "other"
  }
  return {
    messageId: meta.message_id,
    reply: meta.agent_response,
    conversationId: meta.conversation_id,
    quickReplies: meta.quick_replies ?? [],
    handoverReason,
    noReplyReason: meta.no_response_reason ?? null,
    productVariantIds: meta.product_variant_ids ?? [],
    uiComponents: (meta.ui_components ?? []).map(
      (component) =>
        toTestUiComponent(component) ?? unsupportedComponent(component),
    ),
    simulated: true,
    repliedAt:
      meta.timestamp === null || meta.timestamp === undefined
        ? null
        : new Date(meta.timestamp * SECONDS_TO_MS),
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

// ---------------------------------------------------------- Diagnostic data

/** Diagnostic text can hold customer data: each free-text field is cut at 64 KB of UTF-8, with a flag. */
export const DIAGNOSTIC_TEXT_MAX_BYTES = 64 * 1024

export type DiagnosticText = { text: string | null; truncated: boolean }

const UTF8_CONTINUATION_MIN = 0x80
const UTF8_CONTINUATION_MAX = 0xbf

/** Cuts at the byte limit, backing off so a multi-byte character is never split. */
export const truncateDiagnostic = (
  value: string | null | undefined,
): DiagnosticText => {
  if (value === null || value === undefined) {
    return { text: null, truncated: false }
  }
  const bytes = new TextEncoder().encode(value)
  if (bytes.length <= DIAGNOSTIC_TEXT_MAX_BYTES) {
    return { text: value, truncated: false }
  }
  let end = DIAGNOSTIC_TEXT_MAX_BYTES
  while (
    end > 0 &&
    (bytes[end] ?? 0) >= UTF8_CONTINUATION_MIN &&
    (bytes[end] ?? 0) <= UTF8_CONTINUATION_MAX
  ) {
    end -= 1
  }
  return {
    text: new TextDecoder().decode(bytes.subarray(0, end)),
    truncated: true,
  }
}
