import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { uploadModes } from "./shared"

/**
 * How a Messenger Page was connected: Facebook Login (`facebookLogin`) or a
 * pasted Meta System User token (`systemUser`). Stored in the satellite row's
 * `auth.metadata.loginType`; a row with none predates the field and is
 * `facebookLogin`. Lives here so SQL filters and the integration share it.
 */
export const messengerLoginTypes = z.enum(["facebookLogin", "systemUser"])
export type MessengerLoginType = z.infer<typeof messengerLoginTypes>

/**
 * `messengerLoginTypes` as the public API spells it (`connectedWith` on a
 * Messenger channel resource). The one mapping from the stored value.
 */
export const messengerConnectedWith = z.enum(["facebook_login", "system_user"])
export type MessengerConnectedWith = z.infer<typeof messengerConnectedWith>

/** What a System User token update did to one Page. */
export const systemUserPageOutcomes = z.enum([
  "updated",
  "subscriptionFailed",
  "notListed",
  "missingTask",
  "missingPageToken",
  "conflict",
  "quotaExceeded",
  "failed",
])
export type SystemUserPageOutcome = z.infer<typeof systemUserPageOutcomes>

/** Why a listed Page cannot be connected with the token. */
export const systemUserPageUnavailableReasons = systemUserPageOutcomes.extract([
  "missingPageToken",
  "missingTask",
])
export type SystemUserPageUnavailableReason = z.infer<
  typeof systemUserPageUnavailableReasons
>

/** One Page's result of a System User connect. */
export const systemUserConnectOutcomes = z.enum([
  "connected",
  "alreadyConnected",
  "connectedInAnotherWorkspace",
  "notListed",
  "missingTask",
  "missingPageToken",
  "quotaExceeded",
  "failed",
])
export type SystemUserConnectOutcome = z.infer<typeof systemUserConnectOutcomes>

/** A problem on a Page that did connect. */
export const systemUserConnectWarnings = z.enum([
  "subscriptionFailed",
  "followUpFailed",
])
export type SystemUserConnectWarning = z.infer<typeof systemUserConnectWarnings>

/** Which Meta app a System User token belongs to: the platform's (or the reseller's) or the account's own. */
export const systemUserAppSources = z.enum(["platform", "ownApp"])
export type SystemUserAppSource = z.infer<typeof systemUserAppSources>

/** Which Pages a pasted token replaces: the one, or every Page of the workspace connected with the same System User. */
export const systemUserTokenTargets = z.enum(["page", "same_system_user"])
export type SystemUserTokenTarget = z.infer<typeof systemUserTokenTargets>

/** What a Page's permissions become; a side Meta or an earlier capture did not report is null, and so is the diff. */
export const systemUserPermissionDiff = z.object({
  previous: z.array(z.string()).nullable(),
  granted: z.array(z.string()).nullable(),
  added: z.array(z.string()).nullable(),
  removed: z.array(z.string()).nullable(),
})
export type SystemUserPermissionDiff = z.infer<typeof systemUserPermissionDiff>

export const MESSENGER_CONNECTED_WITH_BY_LOGIN_TYPE = {
  facebookLogin: messengerConnectedWith.enum.facebook_login,
  systemUser: messengerConnectedWith.enum.system_user,
} as const satisfies Record<MessengerLoginType, MessengerConnectedWith>

export const messengerPersistentMenuTypes = z.enum(["flow", "url"])

export const messengerPersistentMenuSchema = z.discriminatedUnion("type", [
  z.object({
    label: z.string().min(1).describe("Button text shown to the user."),
    type: z
      .literal(messengerPersistentMenuTypes.enum.flow)
      .describe("Item action: `flow` runs a flow when tapped."),
    flowId: zodBigintAsString().describe(
      "Flow to run when the item is tapped. Get it from `flows.list`.",
    ),
  }),
  z.object({
    label: z.string().min(1).describe("Button text shown to the user."),
    type: z
      .literal(messengerPersistentMenuTypes.enum.url)
      .describe("Item action: `url` opens a web link when tapped."),
    url: z.url().describe("Absolute URL to open (https recommended)."),
  }),
])
export type MessengerPersistentMenu = z.infer<
  typeof messengerPersistentMenuSchema
>

export const messengerPersonaSchema = z.object({
  // Stable local id (createId). Referenced by the "Set Persona" flow step and
  // stored on ContactInbox.personaId. Stays constant across edits, unlike the
  // Facebook persona id which is recreated whenever the persona changes.
  id: z.string(),
  // Facebook persona id, populated after the persona is registered with Facebook
  // on save. Empty until then; a renamed/re-pictured persona gets a new one.
  facebookPersonaId: z.string().optional(),
  isDefault: z.boolean(),
  name: z.string(),
  profilePicture: z.object({
    id: zodBigintAsString(),
    url: z.url(),
    mode: uploadModes,
  }),
})
export type MessengerPersona = z.infer<typeof messengerPersonaSchema>

export const messengerConversationStarterSchema = z.object({
  question: z.string(),
  flowId: zodBigintAsString(),
})
export type MessengerConversationStarter = z.infer<
  typeof messengerConversationStarterSchema
>

export const messengerTemplateStatusSchema = z.enum([
  "APPROVED",
  "PENDING",
  "REJECTED",
])
export type MessengerTemplateStatus = z.infer<
  typeof messengerTemplateStatusSchema
>

/**
 * The statuses Meta lets a template be edited in. A PENDING template is under
 * review and cannot be edited. The single definition: the service enforces it
 * and the template list uses it to offer the edit action.
 */
const EDITABLE_MESSENGER_TEMPLATE_STATUSES = [
  "APPROVED",
  "REJECTED",
  "PAUSED",
] as const
export const isEditableMessengerTemplateStatus = (status: string): boolean =>
  (EDITABLE_MESSENGER_TEMPLATE_STATUSES as readonly string[]).includes(status)

/** Most named content sets one template keeps. */
export const MAX_CONTENT_SETS = 20
/** Longest content set name. */
export const MAX_CONTENT_SET_NAME_LENGTH = 50
/** Longest value of one content set key: the 1024 characters Meta allows a template body. */
export const MAX_CONTENT_SET_VALUE_LENGTH = 1024

/**
 * A named set of values a broadcast prefills for a Messenger template (for
 * example "Tết" and "Trung thu" for the same template). `params` is flat and
 * keyed like `templateParams` (`body.1`). Sets are matched across Pages by name,
 * case-insensitively; at most one set per template is the default.
 */
export const contentSetSchema = z.object({
  name: z
    .string()
    .trim()
    .normalize("NFC")
    .min(1)
    .max(MAX_CONTENT_SET_NAME_LENGTH)
    .describe("The set's name, unique on a template without regard to case."),
  isDefault: z
    .boolean()
    .describe("The set a broadcast uses when it does not choose one."),
  params: z
    .record(z.string(), z.string().max(MAX_CONTENT_SET_VALUE_LENGTH))
    .describe(
      "Values by key, the `parameters` keys of the template, e.g. `body.1`.",
    ),
})
export type ContentSet = z.infer<typeof contentSetSchema>

/** A set name as compared: trimmed, Unicode-normalized (NFC) and lower-cased. */
export const contentSetKey = (name: string): string =>
  name.trim().normalize("NFC").toLowerCase()

/** How many of a template's Pages have content sets. */
export const contentSetCoverageSchema = z.enum(["none", "partial", "full"])
export type ContentSetCoverage = z.infer<typeof contentSetCoverageSchema>

/** The chips of the Content sets list: every template, or one coverage. */
export const contentSetCoverageFilterSchema = z.enum([
  "all",
  ...contentSetCoverageSchema.options,
])
export type ContentSetCoverageFilter = z.infer<
  typeof contentSetCoverageFilterSchema
>

/** Whether two set names are the same set: "Tết" typed composed or decomposed, in any case. */
export const isSameContentSetName = (left: string, right: string): boolean =>
  contentSetKey(left) === contentSetKey(right)

/**
 * The sets grouped by name as compared, each group keeping the first spelling
 * and the sets in order. One set per template and name, so the size of a group
 * is the number of templates that have it.
 */
export const groupContentSetsByName = (
  sets: ContentSet[],
): { name: string; sets: ContentSet[] }[] => {
  const groups = new Map<string, { name: string; sets: ContentSet[] }>()
  for (const set of sets) {
    const key = contentSetKey(set.name)
    const group = groups.get(key) ?? { name: set.name, sets: [] }
    group.sets.push(set)
    groups.set(key, group)
  }
  return [...groups.values()]
}

/** The set of this name (compared without regard to case) that the template has, or null. */
export const pickNamedContentSet = (
  sets: ContentSet[] | null,
  name: string | undefined,
): ContentSet | null =>
  name === undefined
    ? null
    : (sets?.find((set) => isSameContentSetName(set.name, name)) ?? null)

/**
 * The set a broadcast uses: the one named if the template has it, else the
 * template's default set, else none.
 */
export const pickContentSet = (
  sets: ContentSet[] | null,
  name?: string,
): ContentSet | null =>
  pickNamedContentSet(sets, name) ?? sets?.find((set) => set.isDefault) ?? null

/**
 * The values a content set choice gives, flat by key: the named set if the
 * template has it, with the default set's for every key it lacks. No set, or one
 * the template lacks, is the default set alone. One rule for the broadcast form
 * and the public API.
 */
export const resolveContentSetValues = (
  sets: ContentSet[] | null,
  name?: string,
): Record<string, string> => ({
  ...sets?.find((set) => set.isDefault)?.params,
  ...pickContentSet(sets, name)?.params,
})

/** Most rows (template name + language + set) one broadcast chooses. */
export const MAX_CONTENT_SET_ROWS = 20
/** Longest template name Meta allows. */
const MAX_CONTENT_SET_TEMPLATE_NAME_LENGTH = 512
/** Longest template language code (BCP 47 style, e.g. `en_US`). */
const MAX_CONTENT_SET_LANGUAGE_LENGTH = 35

const contentSetRowText = (max: number) =>
  z.string().trim().normalize("NFC").min(1).max(max)

/**
 * One choice of a broadcast: "this template (name + language), filled with this
 * set". Pages that have the template with the set are covered by the row.
 */
export const contentSetRowSchema = z.object({
  templateName: contentSetRowText(
    MAX_CONTENT_SET_TEMPLATE_NAME_LENGTH,
  ).describe(
    "Template name, as `messengerTemplates.list` returns it in `name`.",
  ),
  language: contentSetRowText(MAX_CONTENT_SET_LANGUAGE_LENGTH).describe(
    "Template language code, as `messengerTemplates.list` returns it in `language`, e.g. `en_US`.",
  ),
  setName: contentSetRowText(MAX_CONTENT_SET_NAME_LENGTH).describe(
    "Name of a content set of that template (compared without regard to case), from the `contentSets` of `messengerTemplates.list`.",
  ),
})
export type ContentSetRow = z.infer<typeof contentSetRowSchema>

/** An ordered list of rows; a later row wins on a Page two rows cover. */
export const contentSetRowsSchema = z
  .array(contentSetRowSchema)
  .min(1)
  .max(MAX_CONTENT_SET_ROWS)

/** A template as compared across Pages: name and language, trimmed and NFC. */
export const contentSetTemplateKey = (name: string, language: string): string =>
  `${name.trim().normalize("NFC")}\u0000${language.trim().normalize("NFC")}`

/** The key of a row's template. */
export const contentSetRowTemplateKey = (row: ContentSetRow): string =>
  contentSetTemplateKey(row.templateName, row.language)

/** One Page's copy of a template, with the sets it holds. */
export type ContentSetCandidate = {
  /** The Page. */
  inboxId: string
  templateId: string
  name: string
  language: string
  contentSets: ContentSet[] | null
}

/** The row that decides a Page, and the template of that Page it points at. */
export type EffectiveContentSetRow = {
  row: ContentSetRow
  /** Position of the row in the list. */
  index: number
  candidate: ContentSetCandidate
}

/**
 * For every Page some row covers, the row that decides it: the last row whose
 * template (same name and language) exists on that Page and holds the row's
 * set. A Page no row covers is absent. The one rule for the broadcast form and
 * the public API.
 */
export const effectiveRowByPage = (
  rows: readonly ContentSetRow[],
  candidates: readonly ContentSetCandidate[],
): Map<string, EffectiveContentSetRow> => {
  const candidatesByTemplate = new Map<string, ContentSetCandidate[]>()
  for (const candidate of candidates) {
    const key = contentSetTemplateKey(candidate.name, candidate.language)
    candidatesByTemplate.set(key, [
      ...(candidatesByTemplate.get(key) ?? []),
      candidate,
    ])
  }
  const effective = new Map<string, EffectiveContentSetRow>()
  for (const [index, row] of rows.entries()) {
    for (const candidate of candidatesByTemplate.get(
      contentSetRowTemplateKey(row),
    ) ?? []) {
      if (
        candidate.contentSets?.some((set) =>
          isSameContentSetName(set.name, row.setName),
        )
      ) {
        effective.set(candidate.inboxId, { row, index, candidate })
      }
    }
  }
  return effective
}

export const messengerTemplateParameterFormatSchema = z.enum([
  "POSITIONAL",
  "NAMED",
])
export type MessengerTemplateParameterFormat = z.infer<
  typeof messengerTemplateParameterFormatSchema
>

/** The format a template is sent with: anything but NAMED is positional. */
export const messengerParameterFormatOf = (
  parameterFormat: string,
): MessengerTemplateParameterFormat =>
  parameterFormat === "NAMED" ? "NAMED" : "POSITIONAL"
