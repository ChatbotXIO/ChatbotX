import type { AccountApiTokenScope } from "@chatbotx.io/database/partials"

/** Display order of the scopes in the create dialog. */
export const ACCOUNT_TOKEN_SCOPE_ORDER: AccountApiTokenScope[] = [
  "workspaces:provision",
  "connect_links",
  "workspaces:rename",
  "workspaces:delete",
  "workspace_data",
  "ai_credit_usage",
  "legal_pages",
]

type Translate = (key: string) => string

/** Static keys: the i18n source scan verifies literal keys, not template strings. */
export const accountScopeLabel = (
  t: Translate,
  scope: AccountApiTokenScope,
): string => {
  switch (scope) {
    case "workspaces:provision":
      return t("scopes.provision")
    case "connect_links":
      return t("scopes.connectLinks")
    case "workspaces:rename":
      return t("scopes.rename")
    case "workspaces:delete":
      return t("scopes.delete")
    case "ai_credit_usage":
      return t("scopes.aiCreditUsage")
    case "legal_pages":
      return t("scopes.legalPages")
    default:
      return t("scopes.workspaceData")
  }
}
