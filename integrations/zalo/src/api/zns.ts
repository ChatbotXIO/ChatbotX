import { ZALO_API_ENDPOINTS, ZALO_BUSINESS_API_BASE_URL } from "../constants"
import { handleZaloError } from "../lib/exception"
import { ZaloHttpClient } from "../lib/http-client"
import type { ZaloAuthValue } from "../schema/definition"

export { isZnsPermissionDeniedError } from "../lib/error-mapper"

/** Zalo lists at most this many templates per page. */
const ZNS_TEMPLATE_PAGE_SIZE = 100

/** Only approved ("ENABLE") templates can be sent. */
const ZNS_ENABLED_STATUS = 1

/**
 * A ZNS send is charged per message, so it is never retried by the client: a
 * timeout is reported as an error and the caller decides.
 */
const znsClient = (auth: ZaloAuthValue) =>
  new ZaloHttpClient({
    accessToken: auth.tokens.accessToken,
    baseUrl: ZALO_BUSINESS_API_BASE_URL,
    retries: 0,
  })

export type ZnsTemplateSummary = {
  templateId: number
  templateName: string
  status: string
}

export type ZnsTemplateParam = {
  name: string
  require: boolean
  type: string
  maxLength: number
  minLength: number
  acceptNull: boolean
}

export type ZnsTemplateInfo = {
  templateId: number
  templateName: string
  status: string
  listParams: ZnsTemplateParam[]
  previewUrl?: string
  /**
   * Zalo's tag: `TRANSACTION` (Tag 1), `CUSTOMER_CARE` (Tag 2) or
   * `PROMOTION` (Tag 3). Since 15/10/2026 Tag 2 and 3 only send 7h–22h.
   */
  templateTag?: string
}

/** The OA's approved ZNS templates (one page of up to 100). */
export const listZnsTemplates = (
  auth: ZaloAuthValue,
): Promise<ZnsTemplateSummary[]> =>
  handleZaloError("List ZNS templates", async () => {
    const response = await znsClient(auth).get<{
      data?: ZnsTemplateSummary[]
    }>(ZALO_API_ENDPOINTS.ZNS.LIST_TEMPLATES, {
      searchParams: {
        offset: 0,
        limit: ZNS_TEMPLATE_PAGE_SIZE,
        status: ZNS_ENABLED_STATUS,
      },
    })
    return response.data ?? []
  })

/** One template with the parameters it takes (name, type, length limits). */
export const getZnsTemplate = (
  auth: ZaloAuthValue,
  templateId: string,
): Promise<ZnsTemplateInfo> =>
  handleZaloError("Get ZNS template", async () => {
    const response = await znsClient(auth).get<{ data: ZnsTemplateInfo }>(
      ZALO_API_ENDPOINTS.ZNS.TEMPLATE_INFO,
      { searchParams: { template_id: templateId } },
    )
    return response.data
  })

export type SendZnsMessageInput = {
  /** International format without `+`: `84912345678`. */
  phone: string
  templateId: string
  templateData: Record<string, string>
  /** Our id for the send (the order id), echoed in Zalo's delivery webhook. */
  trackingId: string
}

/** Sends one approved ZNS template to a phone number. */
export const sendZnsMessage = (
  auth: ZaloAuthValue,
  input: SendZnsMessageInput,
): Promise<{ msgId: string | null }> =>
  handleZaloError("Send ZNS message", async () => {
    const response = await znsClient(auth).post<{
      data?: { msg_id?: string }
    }>(ZALO_API_ENDPOINTS.ZNS.SEND_TEMPLATE, {
      json: {
        phone: input.phone,
        template_id: input.templateId,
        template_data: input.templateData,
        tracking_id: input.trackingId,
      },
    })
    return { msgId: response.data?.msg_id ?? null }
  })
