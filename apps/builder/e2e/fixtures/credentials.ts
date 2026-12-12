import { randomBytes } from "node:crypto"
import { createAuth } from "@chatbotx.io/auth/server"
import { workspaceService } from "@chatbotx.io/business"
import { hashPassword } from "better-auth/crypto"
import { E2E_WORKSPACE_NAME } from "./environment"

const PASSWORD_BYTES = 24

/** A strong one-off password (192 random bits, URL-safe). */
export const randomPassword = (): string =>
  randomBytes(PASSWORD_BYTES).toString("base64url")

// No business service or repository sets a credential password or revokes a
// user's sessions on its own (the account-deletion service does the latter
// only as part of scheduling the account's deletion). better-auth's internal
// adapter is what the product's own password reset and sign-out use, so the
// fixtures use it too, through the product's auth instance.
const internalAdapter = async () =>
  (await createAuth({ seedMcpResources: false }).$context).internalAdapter

/** Replaces the user's credential password. The value is never logged. */
export const setUserPassword = async (
  userId: string,
  password: string,
): Promise<void> => {
  const adapter = await internalAdapter()
  await adapter.updatePassword(userId, await hashPassword(password))
}

export const revokeUserSessions = async (userId: string): Promise<void> => {
  const adapter = await internalAdapter()
  await adapter.deleteUserSessions(userId)
}

/**
 * The E2E user's fixture workspace, or undefined when it has none yet. Setup
 * and teardown change only a workspace with the fixture's name: a user that
 * owns a workspace of another name is not the fixture user, and nothing is
 * touched.
 */
export const findFixtureWorkspace = async (ownerId: string) => {
  const workspace = await workspaceService.find({ where: { ownerId } })
  if (workspace && workspace.name !== E2E_WORKSPACE_NAME) {
    throw new Error(
      `The E2E user owns a workspace that is not "${E2E_WORKSPACE_NAME}"; refusing to change it`,
    )
  }
  return workspace
}
