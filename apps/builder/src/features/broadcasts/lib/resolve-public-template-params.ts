import {
  channelHasContentSet,
  expandContentSetRows,
  resolveTemplateParams,
  resolveTemplateParamsFromContentSet,
} from "@chatbotx.io/business"
import { validationException } from "@chatbotx.io/business/errors"
import {
  type CreateBroadcastRequest,
  createBroadcastRequest,
} from "../schema/action"
import type { CreateBroadcastPublicRequest } from "../schema/public"

/** Fields a request with `contentSets` may not carry at the top level: rows pick the template of each Page. */
const CONTENT_SET_ROW_CONFLICTS = [
  "templateId",
  "templateData",
  "templateParams",
  "flowId",
] as const satisfies readonly (keyof CreateBroadcastPublicRequest)[]

type PublicTarget = NonNullable<CreateBroadcastPublicRequest["targets"]>[number]

/** The first rule a payload breaks, as the 422 the caller reads. */
function assertBroadcastRules(payload: CreateBroadcastRequest): void {
  const checked = createBroadcastRequest.safeParse(payload)
  if (!checked.success) {
    const [issue] = checked.error.issues
    throw validationException(issue.path.join("."), issue.message)
  }
}

/**
 * Turns the public request's flat `templateParams` (per target) and ordered
 * `contentSets` rows into the nested `templateData` and the targets the
 * broadcast service stores, so the API and the builder hand the service the
 * same payload.
 *
 * Order: the rows are validated and expanded into targets (`expandContentSetRows`
 * documents the precedence), then every target is filled like any other, then
 * the full broadcast rules run on the resolved payload. A template sent with
 * neither `templateParams` nor `templateData` is filled from its content set:
 * the row's set for a Page a row covers with that template, else the
 * template's default set (a template without either keeps what it was sent).
 */
export async function resolvePublicBroadcastTemplateParams(input: {
  workspaceId: string
  request: CreateBroadcastPublicRequest
}): Promise<CreateBroadcastRequest> {
  const { templateParams, contentSets: rows, targets, ...rest } = input.request
  if (rows) {
    if (!channelHasContentSet(rest.channel)) {
      throw validationException(
        "contentSets",
        `Content sets are not available for ${rest.channel} templates`,
      )
    }
    const conflict = CONTENT_SET_ROW_CONFLICTS.find(
      (field) => input.request[field] !== undefined,
    )
    if (conflict) {
      throw validationException(
        conflict,
        `Send ${conflict} per target, not with contentSets`,
      )
    }
    const flowTargetIndex = targets?.findIndex((target) => target.flowId)
    if (flowTargetIndex !== undefined && flowTargetIndex >= 0) {
      throw validationException(
        `targets.${flowTargetIndex}.flowId`,
        "contentSets sends templates, not flows",
      )
    }
  }
  // The root template and every target, in one shape: `params` is what the
  // caller sent flat, `data` what it sent nested.
  type TemplateRequest = {
    field: string
    templateId: string | undefined
    params: Record<string, string> | undefined
    data: CreateBroadcastRequest["templateData"]
    contentSetName?: string
  }
  const rootRequest: TemplateRequest = {
    field: "templateParams",
    templateId: rest.templateId,
    params: templateParams,
    data: rest.templateData,
  }
  // With rows, the Pages and templates come from the rows (and `targets`).
  const expanded = rows
    ? await expandContentSetRows({
        workspaceId: input.workspaceId,
        rows,
        targets: targets?.map(({ inboxId, templateId }) => ({
          inboxId,
          templateId,
        })),
      })
    : undefined
  const sentTargets: PublicTarget[] | undefined =
    expanded && !targets
      ? expanded.map(({ inboxId }) => ({ inboxId }))
      : targets
  const targetEntries = (sentTargets ?? []).map(
    ({ templateParams: params, ...target }, index) => {
      const expandedTarget = expanded?.[index]
      return {
        target: {
          ...target,
          templateId: expandedTarget?.templateId ?? target.templateId,
        },
        request: {
          field: expandedTarget?.field ?? `targets.${index}.templateParams`,
          templateId: expandedTarget?.templateId ?? target.templateId,
          params,
          data: target.templateData,
          contentSetName: expandedTarget?.contentSetName,
        } satisfies TemplateRequest,
      }
    },
  )

  // Templates sent with neither params nor data are filled from their auto
  // fill sets, all looked up together in one query.
  const needed = [rootRequest, ...targetEntries.map((entry) => entry.request)]
    .map((request) => ({ request, templateId: request.templateId }))
    .filter(
      (item): item is typeof item & { templateId: string } =>
        Boolean(item.templateId) && !item.request.params && !item.request.data,
    )
  const filled = await resolveTemplateParamsFromContentSet({
    workspaceId: input.workspaceId,
    channel: rest.channel,
    entries: needed.map(({ request, templateId }) => ({
      templateId,
      field: request.field,
      contentSetName: request.contentSetName,
    })),
  })

  const filledByRequest = new Map(
    needed.flatMap(({ request }, position) => {
      const data = filled[position]
      return data === undefined ? [] : [[request, data] as const]
    }),
  )

  const dataOf = async (request: TemplateRequest) => {
    if (request.params) {
      if (!request.templateId) {
        throw validationException(
          request.field,
          "templateParams needs a templateId",
        )
      }
      return await resolveTemplateParams({
        workspaceId: input.workspaceId,
        channel: rest.channel,
        templateId: request.templateId,
        values: request.params,
        contentSetName: request.contentSetName,
        field: request.field,
      })
    }
    return filledByRequest.get(request) ?? request.data
  }

  const templateData = await dataOf(rootRequest)
  const resolvedTargets = sentTargets
    ? await Promise.all(
        targetEntries.map(async ({ target, request }) => ({
          ...target,
          templateData: await dataOf(request),
        })),
      )
    : undefined

  const resolved = { ...rest, templateData, targets: resolvedTargets }
  if (rows) {
    assertBroadcastRules(resolved)
  }
  return resolved
}
