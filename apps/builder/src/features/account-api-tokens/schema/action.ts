import {
  accountApiTokenScopes,
  workspaceApiTokenPermissions,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

export const createAccountTokenRequest = z.object({
  name: z.string().trim().min(1).max(100),
  permission: workspaceApiTokenPermissions,
  scopes: z.array(accountApiTokenScopes).min(1, "Select at least one scope"),
})
export type CreateAccountTokenRequest = z.infer<
  typeof createAccountTokenRequest
>

export const deleteAccountTokenRequest = z.object({ id: z.string().min(1) })
export type DeleteAccountTokenRequest = z.infer<
  typeof deleteAccountTokenRequest
>
