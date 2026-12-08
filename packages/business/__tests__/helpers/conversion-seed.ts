import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  contactInboxModel,
  contactModel,
  inboxModel,
  integrationMessengerModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"

/**
 * `DATABASE_URL` when it points at a reachable database, else `null`, so a
 * database-backed suite can `describe.skipIf(!databaseUrl)` itself under plain
 * `pnpm test` (the vitest preset pins the URL to the non-routable port 1).
 */
export const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

/** Either the pool or a transaction: what a seed insert runs on. */
export type SeedExecutor = Pick<DatabaseClient, "insert">

/** One owner user. `email` is the whole address, so each suite keeps its own prefix. */
export const seedOwner = async (
  executor: SeedExecutor,
  email: string,
): Promise<string> => {
  const [owner] = await executor
    .insert(userModel)
    .values({ email })
    .returning({ id: userModel.id })
  return owner?.id ?? ""
}

/** One workspace; `values` carries what the suite is about (name, owner, timezone, ...). */
export const seedWorkspace = async (
  executor: SeedExecutor,
  values: typeof workspaceModel.$inferInsert,
): Promise<string> => {
  const [workspace] = await executor
    .insert(workspaceModel)
    .values(values)
    .returning({ id: workspaceModel.id })
  return workspace?.id ?? ""
}

/** One inbox on a workspace. */
export const seedInbox = async (
  executor: SeedExecutor,
  values: typeof inboxModel.$inferInsert,
): Promise<string> => {
  const [inbox] = await executor
    .insert(inboxModel)
    .values(values)
    .returning({ id: inboxModel.id })
  return inbox?.id ?? ""
}

/**
 * One Messenger integration on an inbox. The three array columns and `auth` are
 * TypeScript-only defaults (no database default), so they are written here once.
 */
export const seedMessengerIntegration = async (
  executor: SeedExecutor,
  values: Omit<
    typeof integrationMessengerModel.$inferInsert,
    "auth" | "conversationStarters" | "persistentMenus" | "personas"
  >,
): Promise<string> => {
  const [integration] = await executor
    .insert(integrationMessengerModel)
    .values({
      auth: {},
      conversationStarters: [],
      persistentMenus: [],
      personas: [],
      ...values,
    })
    .returning({ id: integrationMessengerModel.id })
  return integration?.id ?? ""
}

type ContactChatInput = {
  workspaceId: string
  inboxId: string
  sourceId: string
  channel?: "messenger" | "instagram" | "webchat"
  contact?: Partial<typeof contactModel.$inferInsert>
  contactInbox?: Partial<typeof contactInboxModel.$inferInsert>
}

/** A contact and its chat (contactInbox) on an inbox. */
export const seedContactChat = async (
  executor: SeedExecutor,
  input: ContactChatInput,
): Promise<{ contactId: string; contactInboxId: string }> => {
  const channel = input.channel ?? "messenger"
  const [contact] = await executor
    .insert(contactModel)
    .values({ workspaceId: input.workspaceId, ...input.contact })
    .returning({ id: contactModel.id })
  const contactId = contact?.id ?? ""
  const [contactInbox] = await executor
    .insert(contactInboxModel)
    .values({
      inboxId: input.inboxId,
      contactId,
      originalContactId: contactId,
      channel,
      source: channel,
      sourceId: input.sourceId,
      ...input.contactInbox,
    })
    .returning({ id: contactInboxModel.id })
  return { contactId, contactInboxId: contactInbox?.id ?? "" }
}
