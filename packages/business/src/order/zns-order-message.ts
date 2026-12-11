import type {
  OrderMessageField,
  OrderMessageTemplate,
  OrderMessageTemplates,
} from "@chatbotx.io/database/partials"
import type { OrderModel } from "@chatbotx.io/database/types"
import type { ZaloAuthValue } from "@chatbotx.io/integration-zalo"
import {
  getZnsTemplate,
  listZnsTemplates,
  type ZnsTemplateInfo,
  type ZnsTemplateParam,
} from "@chatbotx.io/integration-zalo/zns"
import { isPlatformFeatureEnabled } from "../enterprise/tenant/platform-features"
import { ChatbotXException, validationException } from "../errors"
import { zaloIntegrationService } from "../integration-zalo/service"
import { logger } from "../logger"

/** Zalo's status of a template that can be sent. */
const ENABLED_TEMPLATE_STATUS = "ENABLE"

/** Zalo's parameter types that take a plain number. */
const NUMBER_PARAM_TYPES = new Set(["NUMBER", "CURRENCY"])

/** Vietnam's country code: ZNS only reaches Vietnamese numbers. */
const VIETNAM_CODE = "84"
const VIETNAMESE_MOBILE = /^84[35789]\d{8}$/

/** The ZNS switch is off for the platform (`/admin/platform-features`). */
export const znsDisabledException = () =>
  new ChatbotXException(
    "Zalo ZNS is not enabled on this platform.",
    "featureDisabled",
    403,
  )

const assertZnsEnabled = async () => {
  if (!(await isPlatformFeatureEnabled("zaloZnsOrders"))) {
    throw znsDisabledException()
  }
}

/** `0912 345 678` / `+84 912…` → `84912345678`; `null` for a non-Vietnamese number. */
export const toZnsPhone = (phone: string | null | undefined): string | null => {
  const digits = (phone ?? "").replace(/\D/g, "")
  const international = digits.startsWith("0")
    ? `${VIETNAM_CODE}${digits.slice(1)}`
    : digits
  return VIETNAMESE_MOBILE.test(international) ? international : null
}

/** The OA's token for one Zalo inbox of the workspace. */
const zaloAuthOf = async (
  workspaceId: string,
  inboxId: string,
): Promise<ZaloAuthValue> => {
  // Not found (another workspace's inbox, or not a Zalo OA) is a 404.
  const integration = await zaloIntegrationService.findByInboxIdForWorkspace({
    workspaceId,
    inboxId,
  })
  return integration.auth as ZaloAuthValue
}

/** The OA's approved ZNS templates (the platform switch must be on). */
export const listZnsTemplatesForInbox = async (input: {
  workspaceId: string
  inboxId: string
}) => {
  await assertZnsEnabled()
  const auth = await zaloAuthOf(input.workspaceId, input.inboxId)
  const templates = await listZnsTemplates(auth)
  return templates.map((template) => ({
    templateId: String(template.templateId),
    name: template.templateName,
    status: template.status,
  }))
}

/** One ZNS template with the parameters it takes. */
export const getZnsTemplateForInbox = async (input: {
  workspaceId: string
  inboxId: string
  templateId: string
}) => {
  await assertZnsEnabled()
  const auth = await zaloAuthOf(input.workspaceId, input.inboxId)
  const template = await getZnsTemplate(auth, input.templateId)
  return toTemplateView(template)
}

const toTemplateView = (template: ZnsTemplateInfo) => ({
  templateId: String(template.templateId),
  name: template.templateName,
  status: template.status,
  parameters: template.listParams.map((param) => ({
    name: param.name,
    type: param.type,
    required: param.require,
    maxLength: param.maxLength,
  })),
})

/**
 * Checks one Zalo entry of the order confirmation templates: the switch is on,
 * the inbox is a Zalo OA of the workspace, the template is approved, every
 * variable is one of the template's and every required one is filled.
 */
export const assertZnsEntry = async (
  workspaceId: string,
  inboxId: string,
  entry: OrderMessageTemplate,
): Promise<void> => {
  await assertZnsEnabled()
  const field = `zaloZns.${inboxId}`
  const auth = await zaloAuthOf(workspaceId, inboxId)
  const template = await getZnsTemplate(auth, entry.templateId).catch(() => {
    throw validationException(
      `${field}.templateId`,
      "This ZNS template does not belong to the Official Account.",
    )
  })
  if (template.status !== ENABLED_TEMPLATE_STATUS) {
    throw validationException(
      `${field}.templateId`,
      "This ZNS template is not approved.",
    )
  }
  const names = new Set(template.listParams.map((param) => param.name))
  const unknown = Object.keys(entry.params).filter((key) => !names.has(key))
  const missing = template.listParams
    .filter((param) => param.require && !(param.name in entry.params))
    .map((param) => param.name)
  if (unknown.length > 0 || missing.length > 0) {
    const problems = [
      unknown.length > 0 ? `unknown: ${unknown.join(", ")}` : null,
      missing.length > 0 ? `missing: ${missing.join(", ")}` : null,
    ].filter(Boolean)
    throw validationException(
      `${field}.params`,
      `Template parameters do not match the template (${problems.join("; ")})`,
    )
  }
}

/** Plain numbers for the order details Zalo may type as a number. */
const numericValueOf = (
  order: Pick<OrderModel, "number" | "total">,
  field: OrderMessageField,
  values: Record<OrderMessageField, string>,
): string | null => {
  switch (field) {
    case "total":
      return String(Math.round(order.total))
    case "orderNumber":
      return String(order.number)
    case "itemCount":
      return values.itemCount
    default:
      return null
  }
}

/** One variable as Zalo takes it: a number for a number type, cut to its length. */
const formatParam = (
  param: ZnsTemplateParam | undefined,
  raw: string,
  numeric: string | null,
): string => {
  if (param && NUMBER_PARAM_TYPES.has(param.type) && numeric !== null) {
    return numeric
  }
  const maxLength = param?.maxLength ?? 0
  return maxLength > 0 ? raw.slice(0, maxLength) : raw
}

/**
 * `contentAttributes.znsTemplate` for a member's order confirmed on a Zalo OA
 * with a ZNS template: the Zalo channel sends it to the order's phone and,
 * when Zalo refuses it, sends the message text instead. `null` (send the text
 * only) when the switch is off, the inbox has no template, the phone is not a
 * Vietnamese mobile number or the template can no longer be read. One per
 * order: the move to `accepted` is a guarded update that happens once.
 */
export const buildZnsOrderAttributes = async (input: {
  order: OrderModel
  templates: OrderMessageTemplates
  values: Record<OrderMessageField, string>
}): Promise<{ znsTemplate: Record<string, unknown> } | null> => {
  const { order, templates, values } = input
  if (!order.inboxId) {
    return null
  }
  const entry = templates.zaloZns?.[order.inboxId]
  const phone = toZnsPhone(order.customerPhone)
  if (!(entry && phone)) {
    return null
  }
  try {
    await assertZnsEnabled()
    const auth = await zaloAuthOf(order.workspaceId, order.inboxId)
    const template = await getZnsTemplate(auth, entry.templateId)
    const params = new Map(
      template.listParams.map((param) => [param.name, param]),
    )
    const templateData = Object.fromEntries(
      Object.entries(entry.params).map(([key, param]) => {
        const raw = "field" in param ? values[param.field] : param.text
        const numeric =
          "field" in param ? numericValueOf(order, param.field, values) : null
        return [key, formatParam(params.get(key), raw, numeric)]
      }),
    )
    return {
      znsTemplate: {
        phone,
        templateId: entry.templateId,
        templateData,
        trackingId: order.id,
      },
    }
  } catch (err) {
    logger.warn(
      { err, orderId: order.id, workspaceId: order.workspaceId },
      "[order] ZNS confirmation not prepared; sending the text",
    )
    return null
  }
}
