import { rmSync } from "node:fs"
// Registers the audit recorder that workspace and channel writes dispatch to.
import "@chatbotx.io/business/audit"
import {
  integrationApiService,
  workspaceApiTokenService,
  workspaceService,
} from "@chatbotx.io/business"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/partials"
import { userRepository } from "@chatbotx.io/database/repositories"
import {
  findFixtureWorkspace,
  randomPassword,
  revokeUserSessions,
  setUserPassword,
} from "./credentials"
import {
  AUTH_FILE,
  assertCommunityEdition,
  E2E_USER,
  FIXTURE_STATE_FILE,
  type FixtureState,
  readFixtureState,
} from "./environment"

/**
 * Removes what `setup.ts` created and leaves no usable login, touching only
 * the E2E user and its workspace:
 *
 * 1. disconnects the fixtures' API channel and deletes the fixtures' token;
 * 2. hands the E2E workspace to the product's deletion path
 *    (`scheduleDeletion`; the worker purges it after the grace period and the
 *    database cascades its contents);
 * 3. replaces the E2E user's password with a random value that is kept
 *    nowhere, and revokes its sessions: the user stays in the database
 *    (account deletion is a separate, mailed flow) but nobody can sign in;
 * 4. removes the browser session and the ids file, which holds the last
 *    password and the channel token.
 *
 * Every step tolerates having been done already, so teardown can run twice, or
 * without a setup. `setup.ts` brings the user and workspace back.
 *
 *   dotenv -e ../../.env -- tsx e2e/fixtures/teardown.ts
 */

const WORKSPACE_TOKEN_NAME = "e2e-fixtures"

const log = (message: string): void => {
  process.stdout.write(`[e2e teardown] ${message}\n`)
}

const readState = (): FixtureState | null => {
  try {
    return readFixtureState()
  } catch {
    return null
  }
}

const main = async (): Promise<void> => {
  assertCommunityEdition()
  const owner = await userRepository.findIdByEmail({
    email: E2E_USER.email,
    tenantId: ROOT_TENANT_ID,
  })
  if (owner) {
    const workspace = await findFixtureWorkspace(owner.id)
    const state = readState()
    if (workspace) {
      if (state?.workspaceId === workspace.id) {
        await integrationApiService
          .disconnect({
            id: state.channelInboxId,
            inboxId: state.channelInboxId,
            workspaceId: workspace.id,
            ownerId: owner.id,
          })
          .catch((error: unknown) => {
            // Already disconnected by an earlier teardown.
            log(
              `channel not disconnected: ${error instanceof Error ? error.message : String(error)}`,
            )
          })
      }
      const tokens = await workspaceApiTokenService.listTokens({
        workspaceId: workspace.id,
      })
      for (const token of tokens) {
        if (token.name === WORKSPACE_TOKEN_NAME) {
          await workspaceApiTokenService.deleteToken({
            workspaceId: workspace.id,
            id: token.id,
          })
        }
      }
      if (!workspace.scheduledDeletionAt) {
        await workspaceService.scheduleDeletion({
          actorId: owner.id,
          id: workspace.id,
        })
      }
      log(`workspace ${workspace.id} is scheduled for deletion`)
    }
    // Never printed and never stored: the account cannot be signed in to.
    await setUserPassword(owner.id, randomPassword())
    await revokeUserSessions(owner.id)
    log("the E2E user's password was replaced and its sessions revoked")
  } else {
    log("no E2E user found, nothing to remove")
  }
  rmSync(FIXTURE_STATE_FILE, { force: true })
  rmSync(AUTH_FILE, { force: true })
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    process.stderr.write(
      `[e2e teardown] failed: ${error instanceof Error ? error.message : String(error)}\n`,
    )
    process.exit(1)
  })
