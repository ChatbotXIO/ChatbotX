import type { AccountApiTokenScope } from "@chatbotx.io/database/partials"

/** Display order of the scopes in the create dialog. */
export const ACCOUNT_TOKEN_SCOPE_ORDER: AccountApiTokenScope[] = [
  "workspaces:provision",
  "connect_links",
  "workspaces:rename",
  "workspaces:delete",
  "workspace_data",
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
    default:
      return t("scopes.workspaceData")
  }
}
