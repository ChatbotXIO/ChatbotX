import type { ConversionEventImportFailureCode } from "@chatbotx.io/database/partials"

/** Why a whole import failed, as the member reads it (the server's English `errorMessage` is not shown). */
export const importFailureKey = {
  noDestination: "conversions.imports.failures.noDestination",
  destinationGone: "conversions.imports.failures.destinationGone",
  destinationNotConnected:
    "conversions.imports.failures.destinationNotConnected",
  importTooManyRows: "conversions.imports.failures.importTooManyRows",
  importFailed: "conversions.imports.failures.importFailed",
} as const satisfies Record<ConversionEventImportFailureCode, string>
