// @vitest-environment node

/**
 * Pages connected with a pasted Meta System User token, against Postgres. Every
 * test but the lock one runs in a transaction that always rolls back; the lock
 * test needs two connections, so it commits its fixture and deletes it again.
 * Run with `pnpm --filter @chatbotx.io/database test:db:parallel integration-messenger-system-user`.
 */
import { eq, inArray, like } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { integrationMessengerRepository } from "../../src/repositories/integration-messenger/repository"
import { publishFanOutRepository } from "../../src/repositories/publish-destination/fan-out"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

class RollbackSignal extends Error {}

const createDatabase = (client: Client) =>
  drizzle({ client, schema, relations })

const withRolledBackTransaction = async (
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

const authOf = (input: {
  appId: string
  loginType?: "facebookLogin" | "systemUser"
  systemUserId?: string
  secret?: string
}) => ({
  authType: "oauth2",
  clientId: input.appId,
  clientSecret: input.secret ?? "secret-1",
  redirectUrl: "",
  tokens: { accessToken: "page-token" },
  metadata: {
    pageId: "ignored",
    pageName: "Page",
    version: "v23.0",
    ...(input.loginType ? { loginType: input.loginType } : {}),
    ...(input.systemUserId ? { systemUserId: input.systemUserId } : {}),
  },
})

const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`

const createOwnerWorkspace = async (tx: DatabaseClient, label: string) => {
  const [owner] = await tx
    .insert(schema.userModel)
    .values({ email: `su-${label}-${unique()}@example.test` })
    .returning({ id: schema.userModel.id })
  const [workspace] = await tx
    .insert(schema.workspaceModel)
    .values({ name: `su-${label}`, ownerId: owner.id })
    .returning({ id: schema.workspaceModel.id })
  return { ownerId: owner.id, workspaceId: workspace.id }
}

const createPage = async (
  tx: DatabaseClient,
  input: {
    workspaceId: string
    auth: ReturnType<typeof authOf>
    userId?: string
  },
) => {
  const pageId = `page-${unique()}`
  const [inbox] = await tx
    .insert(schema.inboxModel)
    .values({
      name: pageId,
      channel: "messenger",
      sourceId: pageId,
      workspaceId: input.workspaceId,
    })
    .returning({ id: schema.inboxModel.id })
  const [row] = await tx
    .insert(schema.integrationMessengerModel)
    .values({
      auth: input.auth,
      pageId,
      name: pageId,
      workspaceId: input.workspaceId,
      inboxId: inbox.id,
      // The schema's `.default(sql\`[]\`)` is not a database default.
      conversationStarters: [],
      persistentMenus: [],
      personas: [],
      ...(input.userId ? { userInfo: { userId: input.userId } } : {}),
    } as typeof schema.integrationMessengerModel.$inferInsert)
    .returning({
      id: schema.integrationMessengerModel.id,
      pageId: schema.integrationMessengerModel.pageId,
    })
  return { id: row.id, pageId: row.pageId, inboxId: inbox.id }
}

/** Email prefix of the committed fixtures of the lock test, so leftovers of a crashed run can be found. */
const LOCK_FIXTURE_PREFIX = "su-lock-"

/** Deletes committed lock-test fixtures: workspaces first (they restrict their owner's deletion), then users, which cascade the credential. */
const removeLockFixtures = async (
  client: Client,
  only?: { workspaceId?: string; ownerId?: string },
) => {
  const db = createDatabase(client)
  if (only) {
    if (only.workspaceId) {
      await db
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, only.workspaceId))
    }
    if (only.ownerId) {
      await db
        .delete(schema.userModel)
        .where(eq(schema.userModel.id, only.ownerId))
    }
    return
  }
  const leftovers = db
    .select({ id: schema.userModel.id })
    .from(schema.userModel)
    .where(like(schema.userModel.email, `${LOCK_FIXTURE_PREFIX}%@example.test`))
  await db
    .delete(schema.workspaceModel)
    .where(inArray(schema.workspaceModel.ownerId, leftovers))
  await db
    .delete(schema.userModel)
    .where(like(schema.userModel.email, `${LOCK_FIXTURE_PREFIX}%@example.test`))
}

describe.skipIf(!databaseUrl)(
  "Messenger System User pages against Postgres",
  () => {
    let client: Client

    beforeAll(async () => {
      client = new Client({ connectionString: databaseUrl as string })
      await client.connect()
      // A crashed earlier run may have left its committed fixtures behind.
      await removeLockFixtures(client)
    })

    afterAll(async () => {
      await client.end()
    })

    test("a row with no loginType is a Facebook Login row: refreshable, never counted, never a System User row", async () => {
      await withRolledBackTransaction(createDatabase(client), async (tx) => {
        const { ownerId, workspaceId } = await createOwnerWorkspace(
          tx,
          "legacy",
        )
        const legacy = await createPage(tx, {
          workspaceId,
          auth: authOf({ appId: "app-1" }),
        })
        const explicit = await createPage(tx, {
          workspaceId,
          auth: authOf({ appId: "app-1", loginType: "facebookLogin" }),
        })

        const refreshable = await tx
          .select({ id: schema.integrationMessengerModel.id })
          .from(schema.integrationMessengerModel)
          .where(integrationMessengerRepository.autoRefreshableFilter())
        const refreshableIds = refreshable.map((row) => row.id)

        expect(refreshableIds).toEqual(
          expect.arrayContaining([legacy.id, explicit.id]),
        )
        await expect(
          integrationMessengerRepository.countSystemUserPagesForOwnerApp(
            { ownerId, appId: "app-1" },
            tx,
          ),
        ).resolves.toBe(0)
        await expect(
          integrationMessengerRepository.isSystemUserRow(
            { id: legacy.id, workspaceId },
            tx,
          ),
        ).resolves.toBe(false)
      })
    })

    test("the usage count spans the owner's workspaces and excludes another owner, another app and Facebook Login rows", async () => {
      await withRolledBackTransaction(createDatabase(client), async (tx) => {
        const first = await createOwnerWorkspace(tx, "count-a")
        const [secondWorkspace] = await tx
          .insert(schema.workspaceModel)
          .values({ name: "su-count-a2", ownerId: first.ownerId })
          .returning({ id: schema.workspaceModel.id })
        const other = await createOwnerWorkspace(tx, "count-b")
        const systemUser = (systemUserId: string, appId = "app-1") =>
          authOf({ appId, loginType: "systemUser", systemUserId })

        await createPage(tx, {
          workspaceId: first.workspaceId,
          auth: systemUser("su-1"),
        })
        await createPage(tx, {
          workspaceId: secondWorkspace.id,
          auth: systemUser("su-2"),
        })
        await createPage(tx, {
          workspaceId: first.workspaceId,
          auth: systemUser("su-1", "app-2"),
        })
        await createPage(tx, {
          workspaceId: first.workspaceId,
          auth: authOf({ appId: "app-1", loginType: "facebookLogin" }),
        })
        await createPage(tx, {
          workspaceId: other.workspaceId,
          auth: systemUser("su-9"),
        })

        await expect(
          integrationMessengerRepository.countSystemUserPagesForOwnerApp(
            { ownerId: first.ownerId, appId: "app-1" },
            tx,
          ),
        ).resolves.toBe(2)
        await expect(
          integrationMessengerRepository.countSystemUserPagesForOwnerApp(
            { ownerId: other.ownerId, appId: "app-1" },
            tx,
          ),
        ).resolves.toBe(1)
      })
    })

    test("the same-System-User read is isolated by workspace, app and System User", async () => {
      await withRolledBackTransaction(createDatabase(client), async (tx) => {
        const one = await createOwnerWorkspace(tx, "list-a")
        const two = await createOwnerWorkspace(tx, "list-b")
        const mine = await createPage(tx, {
          workspaceId: one.workspaceId,
          auth: authOf({
            appId: "app-1",
            loginType: "systemUser",
            systemUserId: "su-1",
          }),
        })
        await createPage(tx, {
          workspaceId: one.workspaceId,
          auth: authOf({
            appId: "app-1",
            loginType: "systemUser",
            systemUserId: "su-2",
          }),
        })
        await createPage(tx, {
          workspaceId: one.workspaceId,
          auth: authOf({
            appId: "app-2",
            loginType: "systemUser",
            systemUserId: "su-1",
          }),
        })
        await createPage(tx, {
          workspaceId: two.workspaceId,
          auth: authOf({
            appId: "app-1",
            loginType: "systemUser",
            systemUserId: "su-1",
          }),
        })

        const rows =
          await integrationMessengerRepository.listBySystemUserInWorkspace(
            {
              workspaceId: one.workspaceId,
              appId: "app-1",
              systemUserId: "su-1",
            },
            tx,
          )

        expect(rows.map((row) => row.id)).toEqual([mine.id])
      })
    })

    test("the refresh filter drops System User rows, and the fan-out never lists or locks one", async () => {
      await withRolledBackTransaction(createDatabase(client), async (tx) => {
        const { workspaceId } = await createOwnerWorkspace(tx, "fanout")
        const facebookUserId = `fb-${unique()}`
        const login = await createPage(tx, {
          workspaceId,
          auth: authOf({ appId: "app-1" }),
          userId: facebookUserId,
        })
        const pasted = await createPage(tx, {
          workspaceId,
          auth: authOf({
            appId: "app-1",
            loginType: "systemUser",
            systemUserId: "su-1",
          }),
          userId: facebookUserId,
        })

        const refreshable = await tx
          .select({ id: schema.integrationMessengerModel.id })
          .from(schema.integrationMessengerModel)
          .where(
            inArray(schema.integrationMessengerModel.id, [login.id, pasted.id]),
          )
        expect(refreshable).toHaveLength(2)
        const kept = await tx
          .select({ id: schema.integrationMessengerModel.id })
          .from(schema.integrationMessengerModel)
          .where(integrationMessengerRepository.autoRefreshableFilter())
        expect(kept.map((row) => row.id)).toContain(login.id)
        expect(kept.map((row) => row.id)).not.toContain(pasted.id)

        const candidates = await publishFanOutRepository.findCandidates(
          {
            clientId: "app-1",
            facebookUserId,
            kinds: ["messenger"],
            limit: 10,
            pageIds: [login.pageId, pasted.pageId],
            workspaceId,
          },
          tx,
        )
        expect(candidates.map((candidate) => candidate.id)).toEqual([login.id])

        const lockable = (candidate: { id: string; inboxId: string }) =>
          publishFanOutRepository.lockUnchangedCandidate(
            {
              authorizedAt: new Date(Date.now() + 60_000),
              candidate: { ...candidate, kind: "messenger" },
              clientId: "app-1",
              facebookUserId,
              workspaceId,
            },
            tx,
          )
        await expect(lockable(login)).resolves.toBe(true)
        await expect(lockable(pasted)).resolves.toBe(false)
      })
    })

    test("lock order: a credential save (credential FOR UPDATE) and a Page bind (credential FOR SHARE, then the Page row) wait for each other and never deadlock", async () => {
      const saver = new Client({ connectionString: databaseUrl as string })
      const binder = new Client({ connectionString: databaseUrl as string })
      await Promise.all([saver.connect(), binder.connect()])
      const committed = createDatabase(client)
      let ownerId: string | undefined
      let workspaceId: string | undefined
      try {
        const [owner] = await committed
          .insert(schema.userModel)
          .values({ email: `${LOCK_FIXTURE_PREFIX}${unique()}@example.test` })
          .returning({ id: schema.userModel.id })
        ownerId = owner.id
        const [workspace] = await committed
          .insert(schema.workspaceModel)
          .values({ name: "su-lock", ownerId: owner.id })
          .returning({ id: schema.workspaceModel.id })
        workspaceId = workspace.id
        const page = await createPage(committed, {
          workspaceId: workspace.id,
          auth: authOf({
            appId: "app-1",
            loginType: "systemUser",
            systemUserId: "su-1",
          }),
        })
        const [credential] = await committed
          .insert(schema.platformCredentialModel)
          .values({
            userId: owner.id,
            type: "metaOwnApp",
            publicConfig: {
              clientId: "app-1",
              version: "v23.0",
              verifyToken: "v",
            },
            value: {} as never,
          })
          .returning({ id: schema.platformCredentialModel.id })

        const savingDb = createDatabase(saver)
        const bindingDb = createDatabase(binder)
        const lockCredential = (db: DatabaseClient, mode: "update" | "share") =>
          db
            .select({ id: schema.platformCredentialModel.id })
            .from(schema.platformCredentialModel)
            .where(eq(schema.platformCredentialModel.id, credential.id))
            .for(mode)

        // The saver (what `saveOwnerApp` does) holds the credential exclusively...
        await saver.query("BEGIN")
        await lockCredential(savingDb, "update")

        // ...so the binder (what the picker guard does) waits at its first lock.
        await binder.query("BEGIN")
        let bound = false
        const binding = (async () => {
          await lockCredential(bindingDb, "share")
          await integrationMessengerRepository.findByIdForUpdate(
            { id: page.id, workspaceId: workspace.id },
            bindingDb,
          )
          bound = true
        })()
        await new Promise((resolve) => setTimeout(resolve, 300))
        expect(bound).toBe(false)

        // The saver commits, which releases the binder.
        await saver.query("COMMIT")
        await binding
        expect(bound).toBe(true)
        await binder.query("COMMIT")
      } finally {
        await saver.query("ROLLBACK").catch(() => undefined)
        await binder.query("ROLLBACK").catch(() => undefined)
        await Promise.all([saver.end(), binder.end()])
        await removeLockFixtures(client, { workspaceId, ownerId })
      }
    })
  },
)
