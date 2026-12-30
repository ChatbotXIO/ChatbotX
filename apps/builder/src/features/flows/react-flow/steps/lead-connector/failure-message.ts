import type { LeadConnectorErrorCode } from "@chatbotx.io/flow-config"
import { LEADCONNECTOR_MAY_HAVE_SAVED } from "@chatbotx.io/integration-leadconnector/constants"
import { useFormatter, useTranslations } from "next-intl"
import type { LeadConnectorTestResult } from "@/features/integration-lead-connector/schema"
import { FIELD_LABEL_KEYS } from "./action-fields"

const MESSAGE_KEYS = {
  notConnected: "leadConnector.editor.failures.notConnected",
  needsReconnect: "leadConnector.editor.failures.needsReconnect",
  fieldRequired: "leadConnector.editor.failures.fieldRequired",
  oneFieldRequired: "leadConnector.editor.failures.oneFieldRequired",
  contactEmpty: "leadConnector.editor.failures.contactEmpty",
  queryTooShort: "leadConnector.editor.failures.queryTooShort",
  limitInvalid: "leadConnector.editor.failures.limitInvalid",
  statusInvalid: "leadConnector.editor.failures.statusInvalid",
  monetaryValueInvalid: "leadConnector.editor.failures.monetaryValueInvalid",
  customFieldsInvalid: "leadConnector.editor.failures.customFieldsInvalid",
  invalidId: "leadConnector.editor.failures.invalidId",
  unreachable: "leadConnector.editor.failures.unreachable",
  unreachableWrite: "leadConnector.editor.failures.unreachableWrite",
  timeout: "leadConnector.editor.failures.timeout",
  timeoutWrite: "leadConnector.editor.failures.timeoutWrite",
  httpError: "leadConnector.editor.failures.httpError",
  httpErrorWrite: "leadConnector.editor.failures.httpErrorWrite",
  crmErrorWrite: "leadConnector.editor.failures.crmErrorWrite",
  unreadable: "leadConnector.editor.failures.unreadable",
  unreadableWrite: "leadConnector.editor.failures.unreadableWrite",
  responseTooLarge: "leadConnector.editor.failures.responseTooLarge",
  tagsAddedNotRead: "leadConnector.editor.failures.tagsAddedNotRead",
  unexpected: "leadConnector.editor.failures.unexpected",
} as const satisfies Record<LeadConnectorErrorCode, string>

/**
 * Why a test failed, in the member's language. The CRM's own message has no
 * code and is shown as received, as is a code this page does not know yet. In
 * `crmErrorWrite` our own ending is taken off it and translated.
 */
export const useFailureMessage = () => {
  const t = useTranslations()
  const format = useFormatter()

  return ({ errorMessage, errorDetails }: LeadConnectorTestResult) => {
    if (!(errorDetails && Object.hasOwn(MESSAGE_KEYS, errorDetails.code))) {
      return errorMessage
    }
    const {
      code,
      fields = [],
      allowed = [],
      min,
      max,
      httpStatus,
    } = errorDetails
    return t(MESSAGE_KEYS[code], {
      fields: format.list(
        fields.map((key) => t(FIELD_LABEL_KEYS[key])),
        { type: "disjunction" },
      ),
      allowed: allowed.join(", "),
      min: String(min),
      max: String(max),
      status: String(httpStatus),
      message: (errorMessage ?? "").replace(LEADCONNECTOR_MAY_HAVE_SAVED, ""),
    })
  }
}
