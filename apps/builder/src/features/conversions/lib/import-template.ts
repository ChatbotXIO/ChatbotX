import {
  type ConversionEventTemplateLabels,
  createConversionEventImportTemplate,
} from "@chatbotx.io/imports"
import type { Locale } from "@chatbotx.io/utils/ui-locale"
import { getTranslations } from "next-intl/server"
import { PRODUCT_IMPORT_TEMPLATE_MIME_TYPE } from "@/features/products/lib/product-import-template"

const CONVERSION_EVENT_IMPORT_TEMPLATE_MIME_TYPE =
  PRODUCT_IMPORT_TEMPLATE_MIME_TYPE

const conversionEventImportTemplateFileName = (locale: Locale): string =>
  `conversion-events-import-${locale}.xlsx`

/**
 * The XLSX conversion-import template: a header row in `locale` (every label is
 * one the column matcher recognises, so the file imports without a `columnMap`)
 * plus an in-store and a chat example row.
 */
export async function buildConversionEventImportTemplate(
  locale: Locale,
): Promise<Buffer> {
  const t = await getTranslations({
    locale,
    namespace: "conversionImport.template",
  })
  const labels: ConversionEventTemplateLabels = {
    eventId: t("eventId"),
    eventName: t("eventName"),
    eventTime: t("eventTime"),
    psid: t("psid"),
    phone: t("phone"),
    email: t("email"),
    orderId: t("orderId"),
    orderNumber: t("orderNumber"),
    value: t("value"),
    currency: t("currency"),
  }
  return await createConversionEventImportTemplate({
    sheetName: t("sheetName"),
    labels,
    examples: [
      {
        eventId: "INV-1001",
        eventName: "purchase",
        eventTime: "2026-03-01 14:30",
        psid: "",
        phone: "+84901234567",
        email: "customer@example.com",
        orderId: "INV-1001",
        orderNumber: "",
        value: 199,
        currency: "USD",
      },
      {
        eventId: "INV-1002",
        eventName: "lead",
        eventTime: "2026-03-02 09:15",
        psid: "5123456789012345",
        phone: "",
        email: "",
        orderId: "",
        orderNumber: "",
        value: "",
        currency: "",
      },
    ],
  })
}

/** The template as the public route and the browser return it: a name, a type and base64 content. */
export async function conversionEventImportTemplateFile(locale: Locale) {
  return {
    fileName: conversionEventImportTemplateFileName(locale),
    mimeType: CONVERSION_EVENT_IMPORT_TEMPLATE_MIME_TYPE,
    contentBase64: (await buildConversionEventImportTemplate(locale)).toString(
      "base64",
    ),
  }
}
