import { contactsImportHandler } from "./handler/contacts/handler"
import { conversionEventsImportHandler } from "./handler/conversion-events/handler"
import { couponsImportHandler } from "./handler/coupons/handler"
import { productsImportHandler } from "./handler/products/handler"

export const importHandlers = {
  contacts: contactsImportHandler,
  conversionEvents: conversionEventsImportHandler,
  coupons: couponsImportHandler,
  products: productsImportHandler,
} as const

export type { ImportRow, ImportTypeHandler } from "./base-import"
export { resolveRunnableImport, runImportPipeline } from "./base-import"
