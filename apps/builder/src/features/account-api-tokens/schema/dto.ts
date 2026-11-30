import type { AccountApiTokenModel } from "@chatbotx.io/database/types"

/** Client-safe projection: never carries `tokenHash`. */
export type AccountApiTokenDto = Pick<
  AccountApiTokenModel,
  | "id"
  | "name"
  | "permission"
  | "tokenPrefix"
  | "scopes"
  | "createdAt"
  | "lastUsedAt"
>

export const toAccountApiTokenDto = (
  token: AccountApiTokenModel,
): AccountApiTokenDto => ({
  id: token.id,
  name: token.name,
  permission: token.permission,
  tokenPrefix: token.tokenPrefix,
  scopes: token.scopes,
  createdAt: token.createdAt,
  lastUsedAt: token.lastUsedAt,
})
