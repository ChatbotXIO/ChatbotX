import type { DatabaseClient } from "../../src/client"
// biome-ignore lint/performance/noNamespaceImport: the seeds insert into several tables
import * as schema from "../../src/schema"

class RollbackSignal extends Error {}

/** Runs `fn` in a transaction and rolls it back, so a test leaves no rows behind. */
export const withRolledBackTransaction = async (
  db: DatabaseClient,
  fn: (tx: DatabaseClient) => Promise<void>,
): Promise<void> => {
  try {
    await db.transaction(async (tx) => {
      await fn(tx)
      throw new RollbackSignal()
    })
  } catch (error) {
    if (!(error instanceof RollbackSignal)) {
      throw error
    }
  }
}

/** A user and the workspace it owns; `prefix` keeps each suite's rows recognisable. */
export const seedOwnerWorkspace = async (
  tx: DatabaseClient,
  input: { prefix: string; suffix: string; ownerName?: string },
): Promise<{ workspaceId: string; ownerId: string }> => {
  const [owner] = await tx
    .insert(schema.userModel)
    .values({
      email: `${input.prefix}-${input.suffix}@example.test`,
      ...(input.ownerName ? { name: input.ownerName } : {}),
    })
    .returning({ id: schema.userModel.id })
  const [workspace] = await tx
    .insert(schema.workspaceModel)
    .values({
      name: `${input.prefix}-${input.suffix}`,
      ownerId: owner?.id ?? "",
    })
    .returning({ id: schema.workspaceModel.id })
  return { workspaceId: workspace?.id ?? "", ownerId: owner?.id ?? "" }
}

/** An inbox on a workspace. */
export const seedInbox = async (
  tx: DatabaseClient,
  values: typeof schema.inboxModel.$inferInsert,
): Promise<string> => {
  const [inbox] = await tx
    .insert(schema.inboxModel)
    .values(values)
    .returning({ id: schema.inboxModel.id })
  return inbox?.id ?? ""
}

/**
 * A Messenger integration on an inbox. `auth` and the three array columns are
 * TypeScript-only defaults (no database default), so they are written here once.
 */
export const seedMessengerIntegration = async (
  tx: DatabaseClient,
  values: Omit<
    typeof schema.integrationMessengerModel.$inferInsert,
    "auth" | "conversationStarters" | "persistentMenus" | "personas"
  >,
): Promise<string> => {
  const [integration] = await tx
    .insert(schema.integrationMessengerModel)
    .values({
      auth: {},
      conversationStarters: [],
      persistentMenus: [],
      personas: [],
      ...values,
    })
    .returning({ id: schema.integrationMessengerModel.id })
  return integration?.id ?? ""
}
