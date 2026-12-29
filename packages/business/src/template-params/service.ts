import {
  type ChannelType,
  type ContentSet,
  type ContentSetRow,
  effectiveRowByPage,
  messengerParameterFormatOf,
  resolveContentSetValues,
} from "@chatbotx.io/database/partials"
import {
  type AppliedTemplateParameters,
  applyMessengerTemplateParameterValues,
  applyWaTemplateParameterValues,
  describeMessengerTemplateParameters,
  describeWaTemplateParameters,
  type MessengerTemplateComponent,
  type MessengerTemplateParams,
  type TemplateComponent,
  type TemplateParameterSpec,
  type TemplateParameterValues,
  validateWaTemplateSendParams,
  type WaTemplateParams,
  waTemplateParamsSchema,
} from "@chatbotx.io/flow-config"
import { notFoundException, validationException } from "../errors"
import { messengerMessageTemplateService } from "../messenger-message-template/service"
import { whatsappMessageTemplateService } from "../whatsapp-message-template/service"

export type TemplateSendParams = WaTemplateParams | MessengerTemplateParams

// The same send-blocking rules (MPM sections, LTO expiry) the broadcast
// create schema runs on a caller-built `templateData`.
const waSendParamsSchema = waTemplateParamsSchema.superRefine((params, ctx) =>
  validateWaTemplateSendParams(params, ctx),
)

const describeProblems = (
  applied: AppliedTemplateParameters<TemplateSendParams>,
): string[] =>
  [
    applied.missing.length > 0 && `missing: ${applied.missing.join(", ")}`,
    applied.unknown.length > 0 && `unknown: ${applied.unknown.join(", ")}`,
    applied.invalid.length > 0 && `invalid: ${applied.invalid.join(", ")}`,
    applied.unsupported.length > 0 &&
      `send templateData for: ${applied.unsupported.join(", ")}`,
  ].filter((problem): problem is string => typeof problem === "string")

/**
 * The caller's values, with the content set value for every key the caller left
 * blank. Every key the caller sent stays in the result, so a misspelled key
 * sent blank is still reported as unknown.
 */
const withDefaults = (
  values: TemplateParameterValues,
  contentSet: TemplateParameterValues,
): TemplateParameterValues => ({
  ...values,
  ...Object.fromEntries(
    Object.entries(contentSet).filter(([key]) => !values[key]?.trim()),
  ),
})

type MessengerTemplateWithSets = {
  components: unknown
  parameterFormat: string
  /** Already limited to the keys the template still has. */
  contentSets: ContentSet[] | null
}

/** The one rule for Messenger: the caller's values, then the content set for what they left blank. */
const applyMessengerTemplate = (
  template: MessengerTemplateWithSets,
  values: TemplateParameterValues,
  contentSetName: string | undefined,
): AppliedTemplateParameters<TemplateSendParams> =>
  applyMessengerTemplateParameterValues(
    template.components as MessengerTemplateComponent[],
    messengerParameterFormatOf(template.parameterFormat),
    withDefaults(
      values,
      resolveContentSetValues(template.contentSets, contentSetName),
    ),
  )

async function applyForChannel(input: {
  workspaceId: string
  channel: ChannelType
  templateId: string
  values: TemplateParameterValues
  contentSetName?: string
}): Promise<AppliedTemplateParameters<TemplateSendParams>> {
  if (input.channel === "whatsapp") {
    const template = await whatsappMessageTemplateService.findByIdForWorkspace({
      id: input.templateId,
      workspaceId: input.workspaceId,
    })
    if (!template) {
      throw notFoundException("Template not found")
    }
    return applyWaTemplateParameterValues(
      template.components as TemplateComponent[],
      input.values,
    )
  }
  if (input.channel === "messenger") {
    const template = await messengerMessageTemplateService.findByIdForWorkspace(
      { id: input.templateId, workspaceId: input.workspaceId },
    )
    if (!template) {
      throw notFoundException("Template not found")
    }
    return applyMessengerTemplate(template, input.values, input.contentSetName)
  }
  throw validationException(
    "channel",
    `Templates are only sent on whatsapp and messenger, not ${input.channel}`,
  )
}

type ResolveTemplateParamsInput = {
  workspaceId: string
  channel: ChannelType
  templateId: string
  values: TemplateParameterValues
  /** Messenger: the content set to take blank keys from (else the template's default set). */
  contentSetName?: string
  /** Request path of the values, for the error, e.g. `targets.0.templateParams`. */
  field: string
}

/**
 * Turns a caller's flat `{ key: value }` template parameters into the nested
 * params a template send needs (a broadcast, or a template sent into a
 * conversation), for a template of the caller's workspace. Any
 * missing, unknown or invalid key is a 422 naming the keys, so the caller can
 * fix the request without reading Meta's component format.
 */
export async function resolveTemplateParams(
  input: ResolveTemplateParamsInput & { channel: "whatsapp" },
): Promise<WaTemplateParams>
export async function resolveTemplateParams(
  input: ResolveTemplateParamsInput,
): Promise<TemplateSendParams>
export async function resolveTemplateParams(
  input: ResolveTemplateParamsInput,
): Promise<TemplateSendParams> {
  return checkApplied(input, await applyForChannel(input))
}

type TemplateWithContentSet = {
  id: string
  /** Whether the template's default set gives any value, so it is filled with no set named. */
  fillsByDefault: boolean
  apply: (
    contentSetName: string | undefined,
  ) => AppliedTemplateParameters<TemplateSendParams>
}

/**
 * Channels whose templates have content sets, each with one batched read of
 * the workspace's templates by id. A channel not listed has none.
 */
const loadTemplatesWithContentSet: Partial<
  Record<
    ChannelType,
    (input: {
      workspaceId: string
      ids: string[]
    }) => Promise<TemplateWithContentSet[]>
  >
> = {
  messenger: async (input) => {
    const templates =
      await messengerMessageTemplateService.listByIdsForWorkspace(input)
    return templates.map((template) => ({
      id: template.id,
      fillsByDefault:
        Object.keys(resolveContentSetValues(template.contentSets)).length > 0,
      apply: (contentSetName) =>
        applyMessengerTemplate(template, {}, contentSetName),
    }))
  },
}

/**
 * For templates sent with no values at all: fills each one from its content sets
 * set (the set named if it has it, else the default), in one query per call. The result is
 * aligned with `entries` and holds undefined where nothing is filled (a channel
 * without sets, a template that is gone, or one with no default set when no set
 * was named), so the caller keeps what it was sent. A key with neither a value nor a set value is the
 * same 422 as `resolveTemplateParams`.
 */
export async function resolveTemplateParamsFromContentSet(input: {
  workspaceId: string
  channel: ChannelType
  entries: {
    templateId: string
    field: string
    contentSetName?: string
  }[]
}): Promise<(TemplateSendParams | undefined)[]> {
  const load = loadTemplatesWithContentSet[input.channel]
  if (!load || input.entries.length === 0) {
    return input.entries.map(() => undefined)
  }
  const templates = await load({
    workspaceId: input.workspaceId,
    ids: [...new Set(input.entries.map((entry) => entry.templateId))],
  })
  const byId = new Map(templates.map((template) => [template.id, template]))
  return input.entries.map((entry) => {
    const template = byId.get(entry.templateId)
    // A set the caller named is always applied: a template without it still
    // answers with the missing keys, never with nothing. With no set named, a
    // template with nothing to fill keeps what it was sent.
    return template &&
      (entry.contentSetName !== undefined || template.fillsByDefault)
      ? checkApplied(
          { channel: input.channel, field: entry.field },
          template.apply(entry.contentSetName),
        )
      : undefined
  })
}

/** A broadcast target after its content set rows are applied. */
export type ContentSetExpandedTarget = {
  inboxId: string
  /** The target's template: the one it named, else the one its row picks on that Page. */
  templateId: string
  /** The row's set, when the target's template is the row's template; otherwise unset. */
  contentSetName?: string
  /** Request path an error about this target's values is reported on. */
  field: string
}

/**
 * Applies a broadcast's ordered content set rows to its targets (Messenger),
 * reading the candidate templates in ONE query.
 *
 * - Every row must cover at least one Page, else a 422 on `contentSets.N`.
 * - Without `targets`: one target per Page some row covers, with the template
 *   and set of that Page's effective row (the last row that covers it).
 * - With `targets`: exactly those Pages. A target's own `templateId` wins; the
 *   row only supplies a missing one, and its set fills a target only when the
 *   target's template is the row's template on that Page. A target with no
 *   `templateId` and no covering row is a 422 on `targets.N.templateId`.
 */
export async function expandContentSetRows(input: {
  workspaceId: string
  rows: readonly ContentSetRow[]
  targets?: readonly { inboxId: string; templateId?: string }[]
}): Promise<ContentSetExpandedTarget[]> {
  if (input.targets?.length === 0) {
    throw validationException("targets", "Send at least one target, or none")
  }
  const candidates =
    await messengerMessageTemplateService.listContentSetCandidates({
      workspaceId: input.workspaceId,
      rows: input.rows,
    })
  for (const [index, row] of input.rows.entries()) {
    if (effectiveRowByPage([row], candidates).size === 0) {
      throw validationException(
        `contentSets.${index}`,
        `No connected Messenger Page has an approved template "${row.templateName}" (${row.language}) with a set named "${row.setName}"`,
      )
    }
  }
  const effective = effectiveRowByPage(input.rows, candidates)
  if (!input.targets) {
    return [...effective.values()].map(({ row, index, candidate }) => ({
      inboxId: candidate.inboxId,
      templateId: candidate.templateId,
      contentSetName: row.setName,
      field: `contentSets.${index}`,
    }))
  }
  return input.targets.map((target, index) => {
    const covering = effective.get(target.inboxId)
    const templateId = target.templateId ?? covering?.candidate.templateId
    if (!templateId) {
      throw validationException(
        `targets.${index}.templateId`,
        "Send a templateId, or a Page that a contentSets row covers",
      )
    }
    return {
      inboxId: target.inboxId,
      templateId,
      contentSetName:
        covering?.candidate.templateId === templateId
          ? covering.row.setName
          : undefined,
      field: `targets.${index}.templateParams`,
    }
  })
}

/** Whether templates of this channel have content sets a caller can name. */
export const channelHasContentSet = (channel: ChannelType): boolean =>
  channel in loadTemplatesWithContentSet

function checkApplied(
  input: Pick<ResolveTemplateParamsInput, "channel" | "field">,
  applied: AppliedTemplateParameters<TemplateSendParams>,
): TemplateSendParams {
  const problems = describeProblems(applied)
  if (problems.length > 0) {
    throw validationException(
      input.field,
      `Template parameters do not match the template (${problems.join("; ")})`,
    )
  }
  if (input.channel === "whatsapp") {
    const checked = waSendParamsSchema.safeParse(applied.params)
    if (!checked.success) {
      throw validationException(
        input.field,
        checked.error.issues.map((issue) => issue.message).join("; "),
      )
    }
  }
  return applied.params
}

/** The flat keys a caller fills for a template, by channel. */
export function describeTemplateParameters(
  input:
    | { channel: "whatsapp"; components: unknown }
    | { channel: "messenger"; components: unknown },
): TemplateParameterSpec[] {
  return input.channel === "whatsapp"
    ? describeWaTemplateParameters(input.components as TemplateComponent[])
    : describeMessengerTemplateParameters(
        input.components as MessengerTemplateComponent[],
      )
}
