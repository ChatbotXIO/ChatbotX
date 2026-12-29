import {
  assertPublicUrl,
  buildContext,
  messengerMessageTemplateService,
} from "@chatbotx.io/business"
import {
  ChatbotXException,
  toPublicErrorMessage,
  validationException,
} from "@chatbotx.io/business/errors"
import { miniAppService } from "@chatbotx.io/business/mini-app"
import type { ContentSet } from "@chatbotx.io/database/partials"
import type { IntegrationMessengerModel } from "@chatbotx.io/database/types"
import {
  createPageMessageTemplate,
  updatePageMessageTemplate,
} from "@chatbotx.io/integration-messenger/apis/message-templates"
import { resumableUploadImage } from "@chatbotx.io/integration-messenger/apis/upload"
import type { MessengerAuthValue } from "@chatbotx.io/integration-messenger/schema"
import { invalidateCacheByTags } from "@chatbotx.io/redis"
import { SdkException } from "@chatbotx.io/sdk"
import { chunk } from "remeda"
import { integrations } from "@/integration"
import { logger } from "@/lib/log"
import type {
  CreateMessengerMessageTemplateRequest,
  UpdateMessengerMessageTemplateRequest,
} from "../schema/mutation"
import { buildMessengerMessageTemplateComponents } from "./build-template-components"
import { canEditMessengerTemplate } from "./template-form-values"

// The shared Messenger template operations behind both the builder actions and
// the public API: one implementation, so the SSRF policy, the cache
// invalidation and the Meta calls cannot drift between the two callers.

const CLONE_BATCH_SIZE = 5

const messengerTemplatesCacheTag = (workspaceId: string): string =>
  `workspaces:${workspaceId}#messenger#messageTemplates`

export const invalidateMessengerTemplatesCache = (
  workspaceIds: Iterable<string>,
): Promise<void> =>
  invalidateCacheByTags(
    [...new Set(workspaceIds)].map((id) => messengerTemplatesCacheTag(id)),
  )

/** Saves a content set, then drops the cached lists that carry the template's sets. */
export async function saveContentSet(
  props: Parameters<typeof messengerMessageTemplateService.upsertContentSet>[0],
) {
  const result = await messengerMessageTemplateService.upsertContentSet(props)
  await invalidateMessengerTemplatesCache([props.workspaceId])
  return result
}

/** Deletes a content set, then drops the cached lists that carry the template's sets. */
export async function deleteContentSet(
  props: Parameters<typeof messengerMessageTemplateService.deleteContentSet>[0],
) {
  const result = await messengerMessageTemplateService.deleteContentSet(props)
  await invalidateMessengerTemplatesCache([props.workspaceId])
  return result
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === "http:" || url.protocol === "https:"
  } catch {
    return false
  }
}

function isMetaImageUrl(value: string): boolean {
  try {
    const hostname = new URL(value).hostname
    return (
      hostname === "facebook.com" ||
      hostname.endsWith(".facebook.com") ||
      hostname.endsWith(".fbcdn.net") ||
      hostname.endsWith(".fbsbx.com")
    )
  } catch {
    return false
  }
}

function stripLegacyInternalHeaderImageUrl(
  // biome-ignore lint/suspicious/noExplicitAny: Meta component example shape varies
  example: any,
) {
  if (!example || typeof example !== "object") {
    return example
  }

  const { header_image_url: _headerImageUrl, ...rest } = example
  return rest
}

function getStoredHeaderImageUrl(
  // biome-ignore lint/suspicious/noExplicitAny: Meta component shape varies
  component: any,
): string | undefined {
  const headerHandle: string | undefined = component.example?.header_handle?.[0]
  if (headerHandle && isHttpUrl(headerHandle)) {
    return headerHandle
  }

  const legacyInternalImageUrl: string | undefined =
    component.example?.header_image_url
  if (legacyInternalImageUrl && isHttpUrl(legacyInternalImageUrl)) {
    return legacyInternalImageUrl
  }

  return
}

function withHeaderHandle(
  // biome-ignore lint/suspicious/noExplicitAny: Meta component shape varies
  component: any,
  headerHandle: string,
) {
  return {
    ...component,
    example: {
      ...stripLegacyInternalHeaderImageUrl(component.example),
      header_handle: [headerHandle],
    },
  }
}

/**
 * Downloads `imageUrl` and uploads it to the Page for a template header. Every
 * image URL that reaches Meta's uploader goes through here: it must resolve to
 * a public address (a caller-supplied or stored URL is otherwise a way to make
 * the server fetch internal hosts).
 */
async function uploadHeaderImage(
  auth: MessengerAuthValue,
  imageUrl: string,
  options: { authenticatedDownload: boolean },
): Promise<string> {
  try {
    await assertPublicUrl(imageUrl, "Template header image URL")
    return await resumableUploadImage(auth, imageUrl, options)
  } catch (error) {
    // A bad image (not an image, too large, unreachable) is the caller's to
    // fix: a 4xx with the reason, not a 500. Meta's own errors keep their type.
    if (error instanceof SdkException || !(error instanceof Error)) {
      throw error
    }
    throw new ChatbotXException(error.message)
  }
}

// IMAGE header handles are page-scoped. The DB stores Meta's listed image URL in
// example.header_handle[0], while the create-template request needs a freshly
// uploaded handle for each target Page.
export async function prepareComponentsForClone(
  // biome-ignore lint/suspicious/noExplicitAny: Meta API component shape varies
  components: any[],
  auth: MessengerAuthValue,
  // biome-ignore lint/suspicious/noExplicitAny: Meta API component shape varies
): Promise<any[]> {
  return await Promise.all(
    // biome-ignore lint/suspicious/noExplicitAny: Meta API component shape varies
    components.map(async (c: any) => {
      if (
        c.type?.toUpperCase() !== "HEADER" ||
        c.format?.toUpperCase() !== "IMAGE"
      ) {
        return c
      }
      const storedHeaderImageUrl = getStoredHeaderImageUrl(c)

      if (!storedHeaderImageUrl) {
        throw new Error(
          "Image header cannot be cloned because Meta returned a page-owned file handle instead of a downloadable image URL. Recreate the template on the target channel with the original image.",
        )
      }

      return withHeaderHandle(
        c,
        // Only Meta's own CDN hosts are fetched with the Page token.
        await uploadHeaderImage(auth, storedHeaderImageUrl, {
          authenticatedDownload: isMetaImageUrl(storedHeaderImageUrl),
        }),
      )
    }),
  )
}

/**
 * Pulls the Page's templates from Meta into the local table (all of them, or
 * the one just created/cloned), then drops the cached lists.
 */
export async function syncMessengerMessageTemplatesForIntegration({
  workspaceId,
  integrationMessenger,
  templateId,
  templateName,
  templateLanguage,
}: {
  workspaceId: string
  integrationMessenger: IntegrationMessengerModel
  templateId?: string
  templateName?: string
  templateLanguage?: string
}) {
  const isPartialSync = Boolean(templateId || templateName || templateLanguage)
  const ctx = await buildContext({
    workspaceId,
    integrationType: "messenger",
    integration: {
      ...integrationMessenger,
      auth: integrationMessenger.auth as MessengerAuthValue,
    },
  })
  let res: Awaited<
    ReturnType<typeof integrations.messenger.runAction<"listMessageTemplates">>
  >
  try {
    res = await integrations.messenger.runAction("listMessageTemplates", {
      ctx,
      input: templateName ? { name: templateName } : undefined,
    })
  } catch (error) {
    throw new SdkException(
      `Failed to fetch Messenger templates from Facebook API: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  const templates = res.data.filter((template) => {
    if (templateId && template.id !== templateId) {
      return false
    }

    if (templateName && template.name !== templateName) {
      return false
    }

    if (templateLanguage && template.language !== templateLanguage) {
      return false
    }

    return true
  })

  await messengerMessageTemplateService.syncFromMeta({
    integrationMessengerId: integrationMessenger.id,
    templates,
    isPartialSync,
  })
  return templates.length
}

export type CreatedMessengerTemplate = {
  id: string
  /** Local id of the mirrored template, or null when Meta did not list it. */
  templateId: string | null
  status: string
  rejectionReason?: string
  specificRejectionReason?: string
}

/**
 * Creates a utility template on the Page (uploading the header image first when
 * there is one), mirrors it locally and drops the cached lists. A template Meta
 * rejects is still created and mirrored: the caller decides how to report it.
 */
export async function createMessengerMessageTemplate(props: {
  workspaceId: string
  integrationMessenger: IntegrationMessengerModel
  request: CreateMessengerMessageTemplateRequest
}): Promise<CreatedMessengerTemplate> {
  const { workspaceId, integrationMessenger, request } = props
  await assertMiniAppButtonsInWorkspace(workspaceId, request.buttons)
  const auth = integrationMessenger.auth as MessengerAuthValue
  const headerHandle =
    request.headerType === "text_and_image" && request.headerImageUrl
      ? await uploadHeaderImage(auth, request.headerImageUrl, {
          authenticatedDownload: false,
        })
      : undefined

  const resp = await createPageMessageTemplate(auth, {
    name: request.name,
    language: request.language,
    category: "UTILITY",
    components: buildMessengerMessageTemplateComponents(request, headerHandle),
  })

  await syncMessengerMessageTemplatesForIntegration({
    workspaceId,
    integrationMessenger,
    templateId: resp.id,
    templateName: request.name,
    templateLanguage: request.language,
  })
  await invalidateMessengerTemplatesCache([workspaceId])

  return {
    id: resp.id,
    templateId: await messengerMessageTemplateService.findIdBySourceId({
      integrationMessengerId: integrationMessenger.id,
      sourceId: resp.id,
    }),
    status: resp.status,
    rejectionReason: resp.rejection_reason,
    specificRejectionReason: resp.specific_rejection_reason,
  }
}

const storedHeaderImageUrlOf = (template: {
  components: unknown
}): string | undefined =>
  (template.components as unknown[])
    .map((component) => getStoredHeaderImageUrl(component))
    .find((url) => url !== undefined)

const CHOOSE_IMAGE_AGAIN =
  "The template's current header image could not be read from Meta. Choose the image again."

/**
 * The stored header link read again from Meta: the links Meta lists expire, so
 * an old one cannot be downloaded. Refreshes this one template (the partial
 * sync) and reads the new link. Fails with a 422 asking for the image again
 * when Meta cannot be read or lists no image.
 */
async function refreshedStoredImageUrl(props: {
  workspaceId: string
  template: Awaited<
    ReturnType<typeof messengerMessageTemplateService.findEditableForWorkspace>
  >
}): Promise<string> {
  const { workspaceId, template } = props
  try {
    await syncMessengerMessageTemplatesForIntegration({
      workspaceId,
      integrationMessenger: template.integrationMessenger,
      templateId: template.sourceId,
      templateName: template.name,
      templateLanguage: template.language,
    })
    const refreshed =
      await messengerMessageTemplateService.findEditableForWorkspace({
        id: template.id,
        workspaceId,
      })
    const url = storedHeaderImageUrlOf(refreshed)
    if (url) {
      return url
    }
  } catch (error) {
    if (error instanceof ChatbotXException) {
      throw error
    }
    logger.warn(
      { err: error, templateId: template.id },
      "Could not refresh a Messenger template's header image before an edit",
    )
  }
  throw validationException("headerImageUrl", CHOOSE_IMAGE_AGAIN)
}

export type UpdatedMessengerTemplate = {
  /** Meta's template id (unchanged by an edit). */
  id: string
  /** Local id of the mirrored template. */
  templateId: string
  /** The status after the edit, as Meta lists it: normally PENDING (re-review). */
  status: string
}

/**
 * Edits a template's components on Meta, then mirrors it locally. Name,
 * language and category are fixed; only APPROVED, REJECTED or PAUSED templates
 * can be edited, and only when the form can show all its components (422
 * otherwise, before any Meta call). Meta replaces every
 * component, so the request carries them all, and it sends the template back to
 * review. When the edit reached Meta but the scoped sync fails or Meta's list
 * omits the template, the local row is marked PENDING (it is under review) and
 * the next sync reconciles it, instead of reporting an error for an applied
 * edit. The partial sync writes the new `components` and `parameterSignature`
 * and drops, from this Page's content sets, the values of fields the template
 * no longer has; other Pages' copies keep theirs and leave the group, because
 * the signature changes. Keeping the current header image first refreshes the
 * template from Meta, as its stored link expires.
 */
export async function updateMessengerMessageTemplate(props: {
  workspaceId: string
  /** Local template id. */
  id: string
  request: UpdateMessengerMessageTemplateRequest
}): Promise<UpdatedMessengerTemplate> {
  const { workspaceId, request } = props
  const template =
    await messengerMessageTemplateService.findEditableForWorkspace({
      id: props.id,
      workspaceId,
    })
  // Meta replaces every component: one this API cannot send would be dropped.
  if (!canEditMessengerTemplate(template)) {
    throw validationException(
      "components",
      "This template has a footer, a video or document header, named parameters or quick-reply buttons, which cannot be edited here",
    )
  }
  const { integrationMessenger } = template
  await assertMiniAppButtonsInWorkspace(workspaceId, request.buttons)
  const auth = integrationMessenger.auth as MessengerAuthValue

  // The stored header image is Meta's own CDN link, fetched with the Page token
  // like a clone; any other URL the caller sends is fetched without it.
  const wantsImage =
    request.headerType === "text_and_image" && Boolean(request.headerImageUrl)
  const keepsStoredImage =
    wantsImage && request.headerImageUrl === storedHeaderImageUrlOf(template)
  // Those links expire (`oe=`): keeping the image means fetching a fresh link.
  const imageUrl = keepsStoredImage
    ? await refreshedStoredImageUrl({ workspaceId, template })
    : request.headerImageUrl
  const headerHandle =
    wantsImage && imageUrl
      ? await uploadHeaderImage(auth, imageUrl, {
          authenticatedDownload: keepsStoredImage && isMetaImageUrl(imageUrl),
        })
      : undefined

  await updatePageMessageTemplate(auth, template.sourceId, {
    components: buildMessengerMessageTemplateComponents(request, headerHandle),
  })

  // Meta applied the edit: from here on the caller never gets an error.
  let isRefreshed = false
  try {
    isRefreshed =
      (await syncMessengerMessageTemplatesForIntegration({
        workspaceId,
        integrationMessenger,
        templateId: template.sourceId,
        templateName: template.name,
        templateLanguage: template.language,
      })) > 0
  } catch (error) {
    logger.warn(
      { err: error, workspaceId, templateId: template.id },
      "Messenger template edited on Meta but the scoped sync failed",
    )
  }
  if (!isRefreshed) {
    await messengerMessageTemplateService.markPending({
      id: template.id,
      workspaceId,
    })
  }
  await invalidateMessengerTemplatesCache([workspaceId])
  if (!isRefreshed) {
    return { id: template.sourceId, templateId: template.id, status: "PENDING" }
  }

  const refreshed = await messengerMessageTemplateService.findByIdForWorkspace({
    id: template.id,
    workspaceId,
  })
  return {
    id: template.sourceId,
    templateId: template.id,
    status: refreshed?.status ?? "PENDING",
  }
}

/**
 * A Mini App button may only open one of this workspace's Mini Apps: its link
 * identifies the recipient to that Mini App, so another workspace's would
 * receive this workspace's contacts. Throws `notFound` otherwise.
 */
async function assertMiniAppButtonsInWorkspace(
  workspaceId: string,
  buttons: UpdateMessengerMessageTemplateRequest["buttons"],
): Promise<void> {
  const miniAppIds = new Set(
    buttons.flatMap((button) =>
      button.type === "MINI_APP" ? [button.miniAppId] : [],
    ),
  )
  await Promise.all(
    [...miniAppIds].map((id) => miniAppService.findOrFail({ workspaceId, id })),
  )
}

export type CloneTemplateResult = {
  succeeded: { channel: string }[]
  failed: { channel: string; error: string }[]
}

type CloneSourceTemplate = {
  name: string
  category: string
  language: string
  parameterFormat: string
  components: unknown
  /** Copied onto each clone, so the copies prefill like the source. */
  contentSets?: ContentSet[] | null
}

/**
 * Puts the source's content sets on the clone once it is mirrored locally. A
 * clone Meta has not listed yet has no local row and gets nothing. Variables
 * such as `{{custom_field}}` belong to the source's workspace, so a clone in
 * another workspace gets nothing either. The sets are copied together or not at
 * all. A failure here never fails the clone: Meta already created it, it is
 * logged, and the sets can be saved again.
 */
async function copyContentSetsToClone(props: {
  sourceWorkspaceId: string
  target: IntegrationMessengerModel
  clonedSourceId: string
  contentSets: ContentSet[] | null | undefined
}): Promise<void> {
  if (
    !props.contentSets?.length ||
    props.target.workspaceId !== props.sourceWorkspaceId
  ) {
    return
  }
  try {
    const clonedId = await messengerMessageTemplateService.findIdBySourceId({
      integrationMessengerId: props.target.id,
      sourceId: props.clonedSourceId,
    })
    if (!clonedId) {
      return
    }
    await messengerMessageTemplateService.copyContentSets({
      workspaceId: props.target.workspaceId,
      id: clonedId,
      sets: props.contentSets,
    })
  } catch (error) {
    logger.warn(
      { err: error, integrationMessengerId: props.target.id },
      "Could not copy the content sets onto a cloned Messenger template",
    )
  }
}

/**
 * Creates the source template on every target Page (already authorized by the
 * caller: the builder allows the Pages the user administers, the public API
 * only Pages of the token's workspace). A target that fails is reported without
 * blocking the others.
 */
export async function cloneMessengerMessageTemplate(props: {
  sourceWorkspaceId: string
  sourceTemplate: CloneSourceTemplate
  targets: IntegrationMessengerModel[]
}): Promise<CloneTemplateResult> {
  const { sourceTemplate, targets } = props
  const result: CloneTemplateResult = { succeeded: [], failed: [] }

  const cloneOne = async (target: IntegrationMessengerModel): Promise<void> => {
    const auth = target.auth as MessengerAuthValue
    try {
      // Re-upload IMAGE headers to the target page before creating the template.
      const components = await prepareComponentsForClone(
        // biome-ignore lint/suspicious/noExplicitAny: Meta API component shape varies
        sourceTemplate.components as any[],
        auth,
      )

      const resp = await createPageMessageTemplate(auth, {
        name: sourceTemplate.name,
        category: sourceTemplate.category as
          | "AUTHENTICATION"
          | "MARKETING"
          | "UTILITY",
        language: sourceTemplate.language,
        parameter_format: sourceTemplate.parameterFormat,
        components,
      })

      if (resp.status === "APPROVED") {
        await syncMessengerMessageTemplatesForIntegration({
          workspaceId: target.workspaceId,
          integrationMessenger: target,
          templateId: resp.id,
          templateName: sourceTemplate.name,
          templateLanguage: sourceTemplate.language,
        })
        await copyContentSetsToClone({
          sourceWorkspaceId: props.sourceWorkspaceId,
          target,
          clonedSourceId: resp.id,
          contentSets: sourceTemplate.contentSets,
        })
        result.succeeded.push({ channel: target.name })
      } else {
        result.failed.push({
          channel: target.name,
          error: `Template returned status: ${resp.status}`,
        })
      }
    } catch (error) {
      // Never the raw message: a failed local write carries SQL and bound
      // parameters. Meta's and our own validation messages survive.
      result.failed.push({
        channel: target.name,
        error: toPublicErrorMessage(error, "Could not clone the template"),
      })
    }
  }

  for (const batch of chunk(targets, CLONE_BATCH_SIZE)) {
    await Promise.allSettled(batch.map(cloneOne))
  }

  // Revalidate every workspace that received a clone, plus the source.
  await invalidateMessengerTemplatesCache([
    props.sourceWorkspaceId,
    ...targets.map((target) => target.workspaceId),
  ])

  return result
}
