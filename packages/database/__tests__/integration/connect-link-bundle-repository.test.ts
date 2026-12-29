// @vitest-environment node

/**
 * Real-Postgres coverage for the standing multi-channel connect link
 * repository: keyset listing with SQL-side filtering, the live-connection
 * account counts, the beacon update, the bounded purge order and the
 * encrypted-token compare-and-set used by key rotation. Transactional
 * fixtures roll back; the cross-connection checks commit a fixture and delete
 * its workspace afterwards.
 */

import type { EncryptedData } from "@chatbotx.io/encryption"
import { eq, inArray, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { connectLinkRepository } from "../../src/repositories/connect-link/repository"
import { connectLinkBundleRepository } from "../../src/repositories/connect-link-bundle/repository"
import { workspaceMemberRepository } from "../../src/repositories/workspace-member/repository"
import { workspacePurgeRepository } from "../../src/repositories/workspace-purge"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

class RollbackSignal extends Error {}

const createDatabase = (client: Client) =>
  drizzle({ client, schema, relations })

const withRolledBackTransaction = async (
  db: ReturnType<typeof createDatabase>,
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

const HOUR = 60 * 60 * 1000
const FUTURE = new Date(Date.now() + 24 * HOUR)
const PAST = new Date(Date.now() - HOUR)
let counter = 0

const seedWorkspace = async (tx: DatabaseClient) => {
  const [owner] = await tx
    .insert(schema.userModel)
    .values({ email: `clb-${Date.now()}-${Math.random()}@example.test` })
    .returning({ id: schema.userModel.id })
  const [workspace] = await tx
    .insert(schema.workspaceModel)
    .values({ name: "connect-link-bundle-test", ownerId: owner.id })
    .returning({ id: schema.workspaceModel.id })
  return { workspaceId: workspace.id, ownerId: owner.id }
}

const seedBundle = async (
  tx: DatabaseClient,
  workspaceId: string,
  overrides: Partial<typeof schema.connectLinkBundleModel.$inferInsert> = {},
) => {
  counter += 1
  return await connectLinkBundleRepository.insert(
    {
      workspaceId,
      name: `bundle-${counter}`,
      providers: ["messenger", "instagram"],
      tokenHash: `clb-hash-${Date.now()}-${counter}-${Math.random()}`,
      expiresAt: FUTURE,
      ...overrides,
    },
    tx,
  )
}

const seedChild = async (
  tx: DatabaseClient,
  input: {
    workspaceId: string
    bundleId: string
    provider?: "messenger" | "instagram"
    overrides?: Partial<typeof schema.connectLinkModel.$inferInsert>
  },
) => {
  counter += 1
  return await connectLinkRepository.insert(
    {
      workspaceId: input.workspaceId,
      bundleId: input.bundleId,
      provider: input.provider ?? "messenger",
      tokenHash: `cl-child-${Date.now()}-${counter}-${Math.random()}`,
      tokenPrefix: "cbx_cl_test",
      expiresAt: FUTURE,
      ...input.overrides,
    },
    tx,
  )
}

const seedConnection = async (
  tx: DatabaseClient,
  workspaceId: string,
  status: "connected" | "disconnected" | "degraded" = "connected",
) => {
  counter += 1
  const [integration] = await tx
    .insert(schema.integrationModel)
    .values({ workspaceId, integrationType: "googleSheets" })
    .returning({ id: schema.integrationModel.id })
  // CHECKs: only `connected` has no reason; only `disconnected` has a timestamp.
  const [connection] = await tx
    .insert(schema.connectionModel)
    .values({
      workspaceId,
      provider: "googleSheets",
      kind: "integration",
      sourceId: `source-${counter}-${Math.random()}`,
      displayName: `Live name ${counter}`,
      status,
      statusReason: status === "connected" ? undefined : "manual",
      disconnectedAt: status === "disconnected" ? new Date() : undefined,
      integrationId: integration.id,
    })
    .returning()
  return connection
}

const seedAccount = async (
  tx: DatabaseClient,
  input: {
    workspaceId: string
    bundleId: string
    connectionId: string
    provider?: "messenger" | "instagram"
  },
) => {
  await connectLinkBundleRepository.upsertAccount(
    {
      workspaceId: input.workspaceId,
      bundleId: input.bundleId,
      provider: input.provider ?? "messenger",
      connectionId: input.connectionId,
    },
    tx,
  )
}

const sealed = (kid: string, text: string): EncryptedData =>
  ({
    v: 1,
    kid,
    text,
    iv: "0".repeat(24),
    tag: "0".repeat(32),
  }) as unknown as EncryptedData

describe.skipIf(!databaseUrl)(
  "ConnectLinkBundle repository against Postgres",
  () => {
    let client: Client

    beforeAll(async () => {
      client = new Client({ connectionString: databaseUrl as string })
      await client.connect()
    })

    afterAll(async () => {
      await client.end()
    })

    const run = (fn: (tx: DatabaseClient) => Promise<void>) =>
      withRolledBackTransaction(createDatabase(client), fn)

    describe("list", () => {
      test("pages by keyset with active links first, then newest first", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const expired = await seedBundle(tx, workspaceId, {
            expiresAt: PAST,
          })
          const first = await seedBundle(tx, workspaceId)
          const off = await seedBundle(tx, workspaceId, { revokedAt: PAST })
          const last = await seedBundle(tx, workspaceId)

          const asOf = new Date()
          const walked: string[] = []
          let after: { rank: 0 | 1; id: string } | undefined
          for (let page = 0; page < 5; page += 1) {
            const rows = await connectLinkBundleRepository.list(
              { workspaceId, asOf, after, limit: 2 },
              tx,
            )
            walked.push(...rows.map((row) => row.id))
            const tail = rows.at(-1)
            if (rows.length < 2 || !tail) {
              break
            }
            after = { rank: tail.rank, id: tail.id }
          }

          expect(walked).toEqual([last.id, first.id, off.id, expired.id])
        }))

      test("filters by channel and status in SQL, so every page is full", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const ids = {
            messengerOnly: [] as string[],
            others: [] as string[],
          }
          for (let index = 0; index < 4; index += 1) {
            ids.messengerOnly.push(
              (
                await seedBundle(tx, workspaceId, {
                  providers: ["messenger"],
                })
              ).id,
            )
            // The newest ids are links the caller is not authorized for.
            ids.others.push(
              (
                await seedBundle(tx, workspaceId, {
                  providers: ["messenger", "tiktok"],
                })
              ).id,
            )
          }

          const firstPage = await connectLinkBundleRepository.list(
            {
              workspaceId,
              asOf: new Date(),
              limit: 3,
              allowedProviders: ["messenger", "instagram"],
            },
            tx,
          )
          const tail = firstPage.at(-1)
          const secondPage = await connectLinkBundleRepository.list(
            {
              workspaceId,
              asOf: new Date(),
              limit: 3,
              allowedProviders: ["messenger", "instagram"],
              after: tail && { rank: tail.rank, id: tail.id },
            },
            tx,
          )

          expect(firstPage).toHaveLength(3)
          expect(secondPage).toHaveLength(1)
          expect(
            [...firstPage, ...secondPage].every((row) =>
              ids.messengerOnly.includes(row.id),
            ),
          ).toBe(true)

          const turnedOff = await connectLinkBundleRepository.list(
            { workspaceId, asOf: new Date(), limit: 10, status: "turned_off" },
            tx,
          )
          expect(turnedOff).toEqual([])
        }))

      test("never returns the token hash or ciphertext", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          await seedBundle(tx, workspaceId, {
            tokenEncrypted: sealed("k1", "secret"),
          })

          const [row] = await connectLinkBundleRepository.list(
            { workspaceId, asOf: new Date(), limit: 1 },
            tx,
          )

          expect(row).not.toHaveProperty("tokenHash")
          expect(row).not.toHaveProperty("tokenEncrypted")
        }))
      test("a link turned off mid-walk is not listed twice, and the status filter judges now", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const stillActive = await seedBundle(tx, workspaceId)
          const expiresLater = await seedBundle(tx, workspaceId)
          const newest = await seedBundle(tx, workspaceId)
          // From the database clock, the one `revokedAt` is stamped with.
          const asOf = await connectLinkBundleRepository.databaseNow(tx)
          await tx.execute(
            sql`UPDATE "ConnectLinkBundle" SET "expiresAt" = ${new Date(asOf.getTime() + 20).toISOString()}::timestamptz WHERE "id" = ${expiresLater.id}`,
          )

          const first = await connectLinkBundleRepository.list(
            { workspaceId, asOf, limit: 1 },
            tx,
          )
          // After the first page: one link is turned off, one runs out.
          await connectLinkBundleRepository.revoke(
            { id: newest.id, workspaceId },
            tx,
          )
          // Until the database clock passes the link's expiry.
          await vi.waitFor(async () => {
            const now = await connectLinkBundleRepository.databaseNow(tx)
            expect(now.getTime()).toBeGreaterThan(asOf.getTime() + 20)
          })
          const rest = await connectLinkBundleRepository.list(
            {
              workspaceId,
              asOf,
              limit: 10,
              after: { rank: first[0].rank, id: first[0].id },
            },
            tx,
          )

          expect([...first, ...rest].map((row) => row.id)).toEqual([
            newest.id,
            expiresLater.id,
            stillActive.id,
          ])
          // `active` is judged now: neither the turned-off nor the expired link.
          const active = await connectLinkBundleRepository.list(
            { workspaceId, asOf, limit: 10, status: "active" },
            tx,
          )
          expect(active.map((row) => row.id)).toEqual([stillActive.id])
          const expired = await connectLinkBundleRepository.list(
            { workspaceId, asOf, limit: 10, status: "expired" },
            tx,
          )
          expect(expired.map((row) => row.id)).toEqual([expiresLater.id])
        }))
    })

    describe("accounts", () => {
      test("counts and lists only accounts whose Connection is still live, with the live name", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId)
          const live = await seedConnection(tx, workspaceId)
          const degraded = await seedConnection(tx, workspaceId, "degraded")
          const gone = await seedConnection(tx, workspaceId, "disconnected")
          for (const connection of [live, degraded, gone]) {
            await seedAccount(tx, {
              workspaceId,
              bundleId: bundle.id,
              connectionId: connection.id,
            })
          }

          const counts =
            await connectLinkBundleRepository.countConnectedAccounts(
              { workspaceId, bundleIds: [bundle.id] },
              tx,
            )
          const page = await connectLinkBundleRepository.listAccounts(
            { workspaceId, bundleId: bundle.id, limit: 10 },
            tx,
          )

          expect(counts.get(bundle.id)).toBe(2)
          expect(page.map((row) => row.connectionId).sort()).toEqual(
            [live.id, degraded.id].sort(),
          )
          expect(page.map((row) => row.displayName)).toContain(live.displayName)
        }))

      test("a reconnect of the same account keeps one row", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId)
          const connection = await seedConnection(tx, workspaceId)
          const input = {
            workspaceId,
            bundleId: bundle.id,
            connectionId: connection.id,
          }

          await seedAccount(tx, input)
          await connectLinkBundleRepository.upsertAccount(
            { ...input, provider: "messenger" },
            tx,
          )

          const rows = await tx
            .select()
            .from(schema.connectLinkBundleAccountModel)
            .where(eq(schema.connectLinkBundleAccountModel.bundleId, bundle.id))
          expect(rows).toHaveLength(1)
        }))

      test("pages accounts by keyset", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId)
          for (let index = 0; index < 5; index += 1) {
            const connection = await seedConnection(tx, workspaceId)
            await seedAccount(tx, {
              workspaceId,
              bundleId: bundle.id,
              connectionId: connection.id,
            })
          }

          const first = await connectLinkBundleRepository.listAccounts(
            { workspaceId, bundleId: bundle.id, limit: 3 },
            tx,
          )
          const second = await connectLinkBundleRepository.listAccounts(
            {
              workspaceId,
              bundleId: bundle.id,
              limit: 3,
              before: first.at(-1)?.id,
            },
            tx,
          )

          expect(first).toHaveLength(3)
          expect(second).toHaveLength(2)
          expect(new Set([...first, ...second].map((row) => row.id)).size).toBe(
            5,
          )
        }))
    })

    describe("summarizeAccounts", () => {
      test("counts every live account per channel and returns only the newest few, however many there are", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId)
          const messenger: string[] = []
          for (let index = 0; index < 120; index += 1) {
            const connection = await seedConnection(tx, workspaceId)
            await seedAccount(tx, {
              workspaceId,
              bundleId: bundle.id,
              connectionId: connection.id,
            })
            messenger.push(connection.displayName)
          }
          const instagram = await seedConnection(tx, workspaceId)
          await seedAccount(tx, {
            workspaceId,
            bundleId: bundle.id,
            connectionId: instagram.id,
            provider: "instagram",
          })
          const gone = await seedConnection(tx, workspaceId, "disconnected")
          await seedAccount(tx, {
            workspaceId,
            bundleId: bundle.id,
            connectionId: gone.id,
          })

          const summary = await connectLinkBundleRepository.summarizeAccounts(
            { workspaceId, bundleId: bundle.id, perProvider: 8 },
            tx,
          )

          const byProvider = new Map(
            summary.map((entry) => [entry.provider, entry]),
          )
          // 120 live messenger accounts: the disconnected one is not counted.
          expect(byProvider.get("messenger")?.total).toBe(120)
          expect(byProvider.get("messenger")?.newest).toHaveLength(8)
          expect(
            byProvider.get("messenger")?.newest.map((a) => a.displayName),
          ).toEqual(messenger.slice(-8).reverse())
          expect(byProvider.get("instagram")?.total).toBe(1)
          expect(byProvider.get("instagram")?.newest[0].displayName).toBe(
            instagram.displayName,
          )
        }))

      test("a bundle with no live account has no entries, and another bundle's accounts are not mixed in", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const mine = await seedBundle(tx, workspaceId)
          const other = await seedBundle(tx, workspaceId)
          const connection = await seedConnection(tx, workspaceId)
          await seedAccount(tx, {
            workspaceId,
            bundleId: other.id,
            connectionId: connection.id,
          })
          await expect(
            connectLinkBundleRepository.summarizeAccounts(
              { workspaceId, bundleId: mine.id, perProvider: 8 },
              tx,
            ),
          ).resolves.toEqual([])
        }))
    })

    describe("clearBrowserNonces", () => {
      test("clears finished attempts' cookies within the cookie window, and only this bundle's", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId)
          const other = await seedBundle(tx, workspaceId)
          const connected = await seedConnection(tx, workspaceId)
          const consumed = await seedChild(tx, {
            workspaceId,
            bundleId: bundle.id,
            overrides: {
              activeBrowserNonceHash: "nonce-a",
              consumedAt: new Date(),
              resultConnectionId: connected.id,
            },
          })
          const open = await seedChild(tx, {
            workspaceId,
            bundleId: bundle.id,
            overrides: { activeBrowserNonceHash: "nonce-b" },
          })
          const stale = await seedChild(tx, {
            workspaceId,
            bundleId: bundle.id,
            overrides: {
              activeBrowserNonceHash: "nonce-c",
              createdAt: new Date(Date.now() - 5 * HOUR),
            },
          })
          const elsewhere = await seedChild(tx, {
            workspaceId,
            bundleId: other.id,
            overrides: { activeBrowserNonceHash: "nonce-d" },
          })

          await connectLinkBundleRepository.clearBrowserNonces(
            { workspaceId, bundleId: bundle.id },
            tx,
          )

          const nonceOf = async (id: string) =>
            (
              await tx
                .select({
                  nonce: schema.connectLinkModel.activeBrowserNonceHash,
                })
                .from(schema.connectLinkModel)
                .where(eq(schema.connectLinkModel.id, id))
            )[0].nonce
          expect(await nonceOf(consumed.id)).toBeNull()
          expect(await nonceOf(open.id)).toBeNull()
          // Older than any cookie can be: left alone, so the statement stays bounded.
          expect(await nonceOf(stale.id)).toBe("nonce-c")
          expect(await nonceOf(elsewhere.id)).toBe("nonce-d")
        }))
    })

    describe("findChildBundleId", () => {
      test("reports the bundle of an attempt and nothing for a legacy link", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId)
          const child = await seedChild(tx, {
            workspaceId,
            bundleId: bundle.id,
          })
          await expect(
            connectLinkBundleRepository.findChildBundleId({ id: child.id }, tx),
          ).resolves.toBe(bundle.id)
          await expect(
            connectLinkBundleRepository.findChildBundleId({ id: "0" }, tx),
          ).resolves.toBeUndefined()
        }))
    })

    describe("composite foreign keys", () => {
      test("a child or account cannot point at a bundle of another workspace", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const { workspaceId: otherWorkspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId)

          await expect(
            tx.transaction(async (inner) => {
              await seedChild(inner, {
                workspaceId: otherWorkspaceId,
                bundleId: bundle.id,
              })
            }),
          ).rejects.toMatchObject({ cause: { code: "23503" } })
        }))
    })

    describe("beacon (touchOpened)", () => {
      test("records once per window and leaves revision and updatedAt untouched", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId, {
            tokenHash: "beacon-hash-1",
          })
          await tx.execute(
            sql`UPDATE "ConnectLinkBundle" SET "updatedAt" = now() - interval '1 day' WHERE "id" = ${bundle.id}`,
          )
          const before = await connectLinkBundleRepository.findById(
            { id: bundle.id, workspaceId },
            tx,
          )

          const results: boolean[] = []
          for (let burst = 0; burst < 5; burst += 1) {
            results.push(
              await connectLinkBundleRepository.touchOpened(
                { tokenHash: "beacon-hash-1" },
                tx,
              ),
            )
          }
          const after = await connectLinkBundleRepository.findById(
            { id: bundle.id, workspaceId },
            tx,
          )

          expect(results).toEqual([true, false, false, false, false])
          expect(after?.lastOpenedAt).toBeTruthy()
          expect(after?.revision).toBe(before?.revision)
          expect(after?.updatedAt).toEqual(before?.updatedAt)
        }))

      test("records again once the window has passed", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId, {
            tokenHash: "beacon-hash-2",
          })
          await connectLinkBundleRepository.touchOpened(
            { tokenHash: "beacon-hash-2" },
            tx,
          )
          await tx.execute(
            sql`UPDATE "ConnectLinkBundle" SET "lastOpenedAt" = now() - interval '2 minutes' WHERE "id" = ${bundle.id}`,
          )

          await expect(
            connectLinkBundleRepository.touchOpened(
              { tokenHash: "beacon-hash-2" },
              tx,
            ),
          ).resolves.toBe(true)
        }))

      test.each([
        ["turned off", { revokedAt: PAST }],
        ["expired", { expiresAt: PAST }],
      ])("never records a %s link", (_name, overrides) =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          await seedBundle(tx, workspaceId, {
            tokenHash: `beacon-${_name}`,
            ...overrides,
          })

          await expect(
            connectLinkBundleRepository.touchOpened(
              { tokenHash: `beacon-${_name}` },
              tx,
            ),
          ).resolves.toBe(false)
        }))
    })

    describe("revokeUnfinishedChildren", () => {
      test("revokes only live attempts of the given channels, mid-OAuth ones included, and wipes their sessions", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId)
          const base = { workspaceId, bundleId: bundle.id }
          const seedSession = async () => {
            const [session] = await tx
              .insert(schema.connectSessionModel)
              .values({
                workspaceId,
                provider: "messenger",
                purpose: "connect",
                stateNonceHash: `n-${Math.random()}`,
                status: "authorized",
                encryptedAuth: { sealed: "x" } as never,
                nextAction: { type: "open_url", url: "https://x.example" },
                expiresAt: FUTURE,
              })
              .returning({ id: schema.connectSessionModel.id })
            return session.id
          }
          const midOauthSession = await seedSession()
          const otherSession = await seedSession()
          const midOauth = await seedChild(tx, {
            ...base,
            provider: "instagram",
            overrides: { activeSessionId: midOauthSession },
          })
          const pending = await seedChild(tx, {
            ...base,
            provider: "instagram",
          })
          const otherChannel = await seedChild(tx, {
            ...base,
            provider: "messenger",
            overrides: { activeSessionId: otherSession },
          })
          const consumed = await seedChild(tx, {
            ...base,
            provider: "instagram",
            overrides: { consumedAt: PAST, resultConnectionId: "conn-1" },
          })

          await connectLinkBundleRepository.revokeUnfinishedChildren(
            { ...base, providers: ["instagram"] },
            tx,
          )

          const after = await Promise.all(
            [midOauth, pending, otherChannel, consumed].map((child) =>
              connectLinkRepository.findById({ id: child.id }, tx),
            ),
          )
          expect(after.map((child) => Boolean(child?.revokedAt))).toEqual([
            true,
            true,
            false,
            false,
          ])
          expect(after[0]?.activeSessionId).toBeNull()
          const statuses = await tx
            .select({
              id: schema.connectSessionModel.id,
              status: schema.connectSessionModel.status,
              encryptedAuth: schema.connectSessionModel.encryptedAuth,
              nextAction: schema.connectSessionModel.nextAction,
            })
            .from(schema.connectSessionModel)
            .where(
              inArray(schema.connectSessionModel.id, [
                midOauthSession,
                otherSession,
              ]),
            )
          const byId = new Map(statuses.map((row) => [row.id, row]))
          expect(byId.get(midOauthSession)).toMatchObject({
            status: "cancelled",
            encryptedAuth: null,
            nextAction: null,
          })
          expect(byId.get(otherSession)?.status).toBe("authorized")
        }))

      test("without a channel list revokes every live attempt", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId)
          const base = { workspaceId, bundleId: bundle.id }
          await seedChild(tx, { ...base, provider: "instagram" })
          await seedChild(tx, { ...base, provider: "messenger" })

          await connectLinkBundleRepository.revokeUnfinishedChildren(base, tx)

          await expect(
            connectLinkBundleRepository.countOccupiedChildren(base, tx),
          ).resolves.toBe(0)
        }))
    })

    describe("countOccupiedChildren", () => {
      const seedSession = async (
        tx: DatabaseClient,
        input: {
          workspaceId: string
          linkId: string
          status?: "pending" | "authorized" | "awaiting_selection" | "failed"
          expiresAt?: Date
        },
      ) => {
        const [session] = await tx
          .insert(schema.connectSessionModel)
          .values({
            workspaceId: input.workspaceId,
            provider: "messenger",
            purpose: "connect",
            connectLinkId: input.linkId,
            stateNonceHash: `n-${Math.random()}`,
            status: input.status ?? "pending",
            consumedAt: input.status === "failed" ? PAST : undefined,
            expiresAt: input.expiresAt ?? FUTURE,
          })
          .returning({ id: schema.connectSessionModel.id })
        return session.id
      }
      const GRACE_AGO = new Date(Date.now() - 3 * 60 * 1000)

      test("counts a recent unbound child and each child bound to an in-flight, unexpired session, and nothing else", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId)
          const base = { workspaceId, bundleId: bundle.id }
          const bound = async (
            session: Omit<
              Parameters<typeof seedSession>[1],
              "workspaceId" | "linkId"
            >,
          ) => {
            const child = await seedChild(tx, base)
            const sessionId = await seedSession(tx, {
              workspaceId,
              linkId: child.id,
              ...session,
            })
            await tx
              .update(schema.connectLinkModel)
              .set({ activeSessionId: sessionId })
              .where(eq(schema.connectLinkModel.id, child.id))
          }
          await seedChild(tx, base) // unbound, just created: counts
          await bound({ status: "pending" })
          await bound({ status: "authorized" })
          await bound({ status: "awaiting_selection" })
          // None of these hold a slot:
          await seedChild(tx, { ...base, overrides: { createdAt: GRACE_AGO } })
          await bound({ status: "pending", expiresAt: PAST })
          await bound({ status: "failed" })
          await seedChild(tx, { ...base, overrides: { revokedAt: PAST } })
          await seedChild(tx, {
            ...base,
            overrides: { consumedAt: PAST, resultConnectionId: "conn-1" },
          })
          await seedChild(tx, { ...base, overrides: { expiresAt: PAST } })
          await seedChild(tx, {
            ...base,
            overrides: { expiredRecordedAt: PAST },
          })

          await expect(
            connectLinkBundleRepository.countOccupiedChildren(base, tx),
          ).resolves.toBe(4)
        }))

      test("a session of another link bound by id does not count, and the count stops at the cap", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId)
          const base = { workspaceId, bundleId: bundle.id }
          const stranger = await seedChild(tx, base)
          const strangerSession = await seedSession(tx, {
            workspaceId,
            linkId: stranger.id,
          })
          const orphan = await seedChild(tx, {
            ...base,
            overrides: {
              createdAt: GRACE_AGO,
              activeSessionId: strangerSession,
            },
          })
          expect(orphan.activeSessionId).toBe(strangerSession)
          await tx
            .update(schema.connectLinkModel)
            .set({ createdAt: GRACE_AGO })
            .where(eq(schema.connectLinkModel.id, stranger.id))

          await expect(
            connectLinkBundleRepository.countOccupiedChildren(base, tx),
          ).resolves.toBe(0)

          for (let index = 0; index < 12; index += 1) {
            await seedChild(tx, base)
          }
          await expect(
            connectLinkBundleRepository.countOccupiedChildren(base, tx),
          ).resolves.toBe(10)
        }))
    })

    describe("expiry of attempts", () => {
      test("the legacy expiry scan and recordExpiry leave the attempts of a standing link alone", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId)
          const child = await seedChild(tx, {
            workspaceId,
            bundleId: bundle.id,
            overrides: { expiresAt: PAST },
          })

          const ids = (
            await connectLinkRepository.listExpiredUnrecorded(
              { limit: 100_000 },
              tx,
            )
          ).map((row) => row.id)

          expect(ids).not.toContain(child.id)
          await expect(
            connectLinkRepository.recordExpiry({ id: child.id }, tx),
          ).resolves.toBe(false)
        }))
    })

    describe("legacy list", () => {
      test("leaves the attempts of a standing link out of connectLinks.list", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId)
          await seedChild(tx, { workspaceId, bundleId: bundle.id })
          const legacy = await connectLinkRepository.insert(
            {
              workspaceId,
              provider: "messenger",
              tokenHash: `legacy-${Math.random()}`,
              tokenPrefix: "cbx_cl_test",
              expiresAt: FUTURE,
            },
            tx,
          )

          const rows = await connectLinkRepository.listByWorkspace(
            { workspaceId, limit: 10 },
            tx,
          )

          expect(rows.map((row) => row.id)).toEqual([legacy.id])
        }))
      test("the legacy by-id get and revoke cannot reach an attempt", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId)
          const child = await seedChild(tx, {
            workspaceId,
            bundleId: bundle.id,
            overrides: { activeSessionId: "s1" },
          })

          await expect(
            connectLinkRepository.findByIdForWorkspace(
              { id: child.id, workspaceId },
              tx,
            ),
          ).resolves.toBeUndefined()
          await expect(
            connectLinkRepository.revoke({ id: child.id, workspaceId }, tx),
          ).resolves.toBeUndefined()
          const after = await connectLinkRepository.findById(
            { id: child.id },
            tx,
          )
          expect(after?.revokedAt).toBeNull()
          expect(after?.activeSessionId).toBe("s1")
        }))
    })

    describe("lockIssuersForKeyShare", () => {
      test("a user with a deletion request, or a missing issuer, is not a valid issuer", () =>
        run(async (tx) => {
          const { ownerId } = await seedWorkspace(tx)
          await expect(
            connectLinkBundleRepository.lockIssuersForKeyShare(
              { issuerUserId: ownerId, issuerTokenId: null },
              tx,
            ),
          ).resolves.toBe(true)

          await tx
            .update(schema.userModel)
            .set({ deletionRequestedAt: new Date() })
            .where(eq(schema.userModel.id, ownerId))
          await expect(
            connectLinkBundleRepository.lockIssuersForKeyShare(
              { issuerUserId: ownerId, issuerTokenId: null },
              tx,
            ),
          ).resolves.toBe(false)
          await expect(
            connectLinkBundleRepository.lockIssuersForKeyShare(
              { issuerUserId: null, issuerTokenId: "2147483647" },
              tx,
            ),
          ).resolves.toBe(false)
        }))
    })

    describe("issuer deletion", () => {
      test("turns off the issuer's links, revokes their attempts and wipes their sessions in bundle-then-attempt order", () =>
        run(async (tx) => {
          const { workspaceId, ownerId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId, {
            issuerUserId: ownerId,
            tokenEncrypted: sealed("k1", "a"),
          })
          const other = await seedBundle(tx, workspaceId)
          const [session] = await tx
            .insert(schema.connectSessionModel)
            .values({
              workspaceId,
              provider: "messenger",
              purpose: "connect",
              stateNonceHash: `n-${Math.random()}`,
              status: "authorized",
              encryptedAuth: { sealed: "x" } as never,
              nextAction: { type: "open_url", url: "https://x.example" },
              expiresAt: FUTURE,
            })
            .returning({ id: schema.connectSessionModel.id })
          const child = await seedChild(tx, {
            workspaceId,
            bundleId: bundle.id,
            overrides: { activeSessionId: session.id },
          })

          const count = await connectLinkBundleRepository.revokeByIssuerUser(
            { issuerUserId: ownerId },
            tx,
          )

          expect(count).toBe(1)
          const off = await connectLinkBundleRepository.findById(
            { id: bundle.id, workspaceId },
            tx,
          )
          expect(off?.revokedAt).toBeTruthy()
          await expect(
            connectLinkBundleRepository.findTokenEncrypted(
              { id: bundle.id, workspaceId },
              tx,
            ),
          ).resolves.toBeNull()
          expect(
            (await connectLinkRepository.findById({ id: child.id }, tx))
              ?.revokedAt,
          ).toBeTruthy()
          const [after] = await tx
            .select()
            .from(schema.connectSessionModel)
            .where(eq(schema.connectSessionModel.id, session.id))
          expect(after).toMatchObject({
            status: "cancelled",
            encryptedAuth: null,
            nextAction: null,
          })
          // Another issuer's link is untouched.
          expect(
            (
              await connectLinkBundleRepository.findById(
                { id: other.id, workspaceId },
                tx,
              )
            )?.revokedAt,
          ).toBeNull()
        }))
    })

    describe("a member leaving one workspace", () => {
      test("turns off the member's links, attempts and legacy links in that workspace only", () =>
        run(async (tx) => {
          const first = await seedWorkspace(tx)
          const second = await seedWorkspace(tx)
          const inFirst = await seedBundle(tx, first.workspaceId, {
            issuerUserId: first.ownerId,
          })
          const attempt = await seedChild(tx, {
            workspaceId: first.workspaceId,
            bundleId: inFirst.id,
            overrides: { issuerUserId: first.ownerId },
          })
          const inSecond = await seedBundle(tx, second.workspaceId, {
            issuerUserId: first.ownerId,
          })
          const otherIssuer = await seedBundle(tx, first.workspaceId, {
            issuerUserId: second.ownerId,
          })

          await expect(
            connectLinkBundleRepository.revokeByIssuerUserInWorkspace(
              { issuerUserId: first.ownerId, workspaceId: first.workspaceId },
              tx,
            ),
          ).resolves.toBe(1)

          const revokedAt = async (bundleId: string, workspaceId: string) =>
            (
              await connectLinkBundleRepository.findById(
                { id: bundleId, workspaceId },
                tx,
              )
            )?.revokedAt
          expect(await revokedAt(inFirst.id, first.workspaceId)).toBeTruthy()
          expect(await revokedAt(inSecond.id, second.workspaceId)).toBeNull()
          expect(await revokedAt(otherIssuer.id, first.workspaceId)).toBeNull()
          expect(
            (await connectLinkRepository.findById({ id: attempt.id }, tx))
              ?.revokedAt,
          ).toBeTruthy()
        }))
    })

    describe("an issuer's membership of the link's workspace", () => {
      test("reads the member's role and permissions, and nothing for a user who is not a member", () =>
        run(async (tx) => {
          const { workspaceId, ownerId } = await seedWorkspace(tx)
          const stranger = await seedWorkspace(tx)
          await tx.insert(schema.workspaceMemberModel).values({
            workspaceId,
            userId: ownerId,
            role: "owner",
            permissions: { superAdmin: true },
          })

          await expect(
            workspaceMemberRepository.lockMembershipForShare(
              { userId: ownerId, workspaceId },
              tx,
            ),
          ).resolves.toEqual({
            role: "owner",
            permissions: { superAdmin: true },
          })
          await expect(
            workspaceMemberRepository.lockMembershipForShare(
              { userId: stranger.ownerId, workspaceId },
              tx,
            ),
          ).resolves.toBeUndefined()
        }))
    })

    describe("an MCP OAuth grant as an issuer", () => {
      test("locks only while the user's consent for that client exists", () =>
        run(async (tx) => {
          const { workspaceId, ownerId } = await seedWorkspace(tx)
          const clientId = `client-${Date.now()}-${Math.random()}`
          await tx
            .insert(schema.oauthClientModel)
            .values({ clientId, redirectUris: [] })
          await tx.insert(schema.oauthConsentModel).values({
            clientId,
            userId: ownerId,
            scopes: ["openid"],
            workspaceId,
          })
          const grant = { userId: ownerId, clientId }

          await expect(
            connectLinkBundleRepository.lockIssuersForKeyShare(
              {
                issuerUserId: ownerId,
                issuerTokenId: null,
                issuerOauthGrant: grant,
              },
              tx,
            ),
          ).resolves.toBe(true)

          await tx
            .delete(schema.oauthConsentModel)
            .where(eq(schema.oauthConsentModel.clientId, clientId))
          await expect(
            connectLinkBundleRepository.lockIssuersForKeyShare(
              {
                issuerUserId: ownerId,
                issuerTokenId: null,
                issuerOauthGrant: grant,
              },
              tx,
            ),
          ).resolves.toBe(false)
        }))
    })

    describe("issuer deletion: scope and batches", () => {
      const seedToken = async (tx: DatabaseClient, workspaceId: string) => {
        counter += 1
        const [token] = await tx
          .insert(schema.workspaceApiTokenModel)
          .values({
            workspaceId,
            tokenHash: `wat-hash-${Date.now()}-${counter}-${Math.random()}`,
            name: "issuer",
            permission: "full",
            tokenPrefix: "cbx_ws_test",
          })
          .returning({ id: schema.workspaceApiTokenModel.id })
        return token.id
      }

      test("a token revoke leaves an expired link alone and revokes every active one, past a single batch", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const issuerTokenId = await seedToken(tx, workspaceId)
          const expired = await seedBundle(tx, workspaceId, {
            issuerTokenId,
            expiresAt: PAST,
            tokenEncrypted: sealed("k1", "expired"),
          })
          // More than the repository's batch size of 100.
          const active = await Promise.all(
            Array.from({ length: 105 }, () =>
              seedBundle(tx, workspaceId, { issuerTokenId }),
            ),
          )

          const count = await connectLinkBundleRepository.revokeByIssuerToken(
            { issuerTokenId, workspaceId },
            tx,
          )

          expect(count).toBe(active.length)
          const untouched = await connectLinkBundleRepository.findById(
            { id: expired.id, workspaceId },
            tx,
          )
          expect(untouched?.revokedAt).toBeNull()
          await expect(
            connectLinkBundleRepository.countActive({ workspaceId }, tx),
          ).resolves.toBe(0)
        }))

      test("also revokes the one-off links an issuer made, whether it is a user, a token or a credential", () =>
        run(async (tx) => {
          const { workspaceId, ownerId } = await seedWorkspace(tx)
          const issuerTokenId = await seedToken(tx, workspaceId)
          const issuerCredentialId = `account:${Math.random()}`
          const oneOff = (
            issuer: Partial<typeof schema.connectLinkModel.$inferInsert>,
          ) =>
            connectLinkRepository.insert(
              {
                workspaceId,
                provider: "messenger",
                tokenHash: `one-off-${Math.random()}`,
                tokenPrefix: "cbx_cl_test",
                expiresAt: FUTURE,
                ...issuer,
              },
              tx,
            )
          const byUser = await oneOff({ issuerUserId: ownerId })
          const byToken = await oneOff({ issuerTokenId })
          const byCredential = await oneOff({ issuerCredentialId })

          await connectLinkBundleRepository.revokeByIssuerUser(
            { issuerUserId: ownerId },
            tx,
          )
          await connectLinkBundleRepository.revokeByIssuerToken(
            { issuerTokenId, workspaceId },
            tx,
          )
          await connectLinkBundleRepository.revokeByIssuerCredential(
            { issuerCredentialId },
            tx,
          )

          for (const link of [byUser, byToken, byCredential]) {
            expect(
              (await connectLinkRepository.findById({ id: link.id }, tx))
                ?.revokedAt,
            ).toBeTruthy()
          }
        }))

      test("a token revoke scoped to another workspace revokes nothing", () =>
        run(async (tx) => {
          const mine = await seedWorkspace(tx)
          const theirs = await seedWorkspace(tx)
          const issuerTokenId = await seedToken(tx, theirs.workspaceId)
          const bundle = await seedBundle(tx, theirs.workspaceId, {
            issuerTokenId,
          })

          const count = await connectLinkBundleRepository.revokeByIssuerToken(
            { issuerTokenId, workspaceId: mine.workspaceId },
            tx,
          )

          expect(count).toBe(0)
          expect(
            (
              await connectLinkBundleRepository.findById(
                { id: bundle.id, workspaceId: theirs.workspaceId },
                tx,
              )
            )?.revokedAt,
          ).toBeNull()
        }))
    })

    describe("purgeFinishedStep", () => {
      const OLD = sql`now() - interval '200 days'`

      test("drains accounts, then attempts, and deletes the link only when nothing is left, never more than the row limit per step", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId)
          const fresh = await seedBundle(tx, workspaceId)
          for (let index = 0; index < 3; index += 1) {
            const connection = await seedConnection(tx, workspaceId)
            await seedAccount(tx, {
              workspaceId,
              bundleId: bundle.id,
              connectionId: connection.id,
            })
            await seedChild(tx, { workspaceId, bundleId: bundle.id })
          }
          await tx.execute(
            sql`UPDATE "ConnectLinkBundle" SET "revokedAt" = ${OLD} WHERE "id" = ${bundle.id}`,
          )
          const options = { olderThanDays: 90, bundleLimit: 10, rowLimit: 2 }

          const first = await connectLinkBundleRepository.purgeFinishedStep(
            options,
            tx,
          )
          // A bundle with history left is not deleted yet.
          expect(first).toEqual({ accounts: 2, links: 2, bundles: 0 })

          const second = await connectLinkBundleRepository.purgeFinishedStep(
            options,
            tx,
          )
          expect(second).toEqual({ accounts: 1, links: 1, bundles: 1 })

          const third = await connectLinkBundleRepository.purgeFinishedStep(
            options,
            tx,
          )
          expect(third).toEqual({ accounts: 0, links: 0, bundles: 0 })
          await expect(
            connectLinkBundleRepository.findById(
              { id: fresh.id, workspaceId },
              tx,
            ),
          ).resolves.toBeDefined()
        }))

      test("purges an expired link and a turned-off link past retention through their own indexed predicates", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const expired = await seedBundle(tx, workspaceId)
          const off = await seedBundle(tx, workspaceId)
          await tx.execute(
            sql`UPDATE "ConnectLinkBundle" SET "expiresAt" = ${OLD} WHERE "id" = ${expired.id}`,
          )
          await tx.execute(
            sql`UPDATE "ConnectLinkBundle" SET "revokedAt" = ${OLD} WHERE "id" = ${off.id}`,
          )

          const result = await connectLinkBundleRepository.purgeFinishedStep(
            { olderThanDays: 90, bundleLimit: 10, rowLimit: 10 },
            tx,
          )

          expect(result.bundles).toBe(2)
        }))

      test("each step touches at most its limit under a nested-loop semi-join plan, whatever the table statistics", () =>
        run(async (tx) => {
          // Forces the plan shape that re-runs a LIMIT subquery per outer row.
          await tx.execute(sql`SET LOCAL enable_hashagg = off`)
          await tx.execute(sql`SET LOCAL enable_hashjoin = off`)
          await tx.execute(sql`SET LOCAL enable_mergejoin = off`)
          // Without Materialize the semi join re-runs the LIMIT subquery per row.
          await tx.execute(sql`SET LOCAL enable_material = off`)
          await tx.execute(sql`SET LOCAL enable_sort = off`)
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId)
          for (let index = 0; index < 6; index += 1) {
            const connection = await seedConnection(tx, workspaceId)
            await seedAccount(tx, {
              workspaceId,
              bundleId: bundle.id,
              connectionId: connection.id,
            })
            await seedChild(tx, { workspaceId, bundleId: bundle.id })
          }
          await tx.execute(
            sql`UPDATE "ConnectLinkBundle" SET "revokedAt" = now() - interval '200 days' WHERE "id" = ${bundle.id}`,
          )

          const step = await connectLinkBundleRepository.purgeFinishedStep(
            { olderThanDays: 90, bundleLimit: 10, rowLimit: 2 },
            tx,
          )

          expect(step.accounts).toBe(2)
          expect(step.links).toBe(2)
          expect(step.bundles).toBe(0)
        }))

      test("clearExpiredTokens clears at most its limit under the same forced plan", () =>
        run(async (tx) => {
          await tx.execute(sql`SET LOCAL enable_hashagg = off`)
          await tx.execute(sql`SET LOCAL enable_hashjoin = off`)
          await tx.execute(sql`SET LOCAL enable_mergejoin = off`)
          // Without Materialize the semi join re-runs the LIMIT subquery per row.
          await tx.execute(sql`SET LOCAL enable_material = off`)
          await tx.execute(sql`SET LOCAL enable_sort = off`)
          const { workspaceId } = await seedWorkspace(tx)
          for (let index = 0; index < 5; index += 1) {
            await seedBundle(tx, workspaceId, {
              expiresAt: PAST,
              tokenEncrypted: sealed("k1", `t${index}`),
            })
          }

          await expect(
            connectLinkBundleRepository.clearExpiredTokens({ limit: 2 }, tx),
          ).resolves.toBeLessThanOrEqual(2)
        }))

      test("keeps turned-off and expired links inside the retention window", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          await seedBundle(tx, workspaceId, { revokedAt: PAST })
          await seedBundle(tx, workspaceId, { expiresAt: PAST })

          await expect(
            connectLinkBundleRepository.purgeFinishedStep(
              { olderThanDays: 90, bundleLimit: 10, rowLimit: 10 },
              tx,
            ),
          ).resolves.toEqual({ accounts: 0, links: 0, bundles: 0 })
        }))

      test("clears the token of an expired link but not of an active one", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const expired = await seedBundle(tx, workspaceId, {
            expiresAt: PAST,
            tokenEncrypted: sealed("k1", "a"),
          })
          const active = await seedBundle(tx, workspaceId, {
            tokenEncrypted: sealed("k1", "b"),
          })

          await connectLinkBundleRepository.clearExpiredTokens(
            { limit: 1000 },
            tx,
          )

          await expect(
            connectLinkBundleRepository.findTokenEncrypted(
              { id: expired.id, workspaceId },
              tx,
            ),
          ).resolves.toBeNull()
          await expect(
            connectLinkBundleRepository.findTokenEncrypted(
              { id: active.id, workspaceId },
              tx,
            ),
          ).resolves.not.toBeNull()
        }))
    })

    describe("workspace purge drain order", () => {
      test("the registered tables drain account, then attempts, then the link, each in bounded batches", async () => {
        const { HEAVY_WORKSPACE_TABLES } = await import(
          "../../src/repositories/workspace-purge"
        )
        const order: readonly string[] = HEAVY_WORKSPACE_TABLES
        expect(order.indexOf("ConnectLinkBundleAccount")).toBeLessThan(
          order.indexOf("ConnectLink"),
        )
        expect(order.indexOf("ConnectLink")).toBeLessThan(
          order.indexOf("ConnectLinkBundle"),
        )

        const db = createDatabase(client)
        const { workspaceId, ownerId } = await seedWorkspace(
          db as unknown as DatabaseClient,
        )
        try {
          const tx = db as unknown as DatabaseClient
          const bundle = await seedBundle(tx, workspaceId)
          for (let index = 0; index < 3; index += 1) {
            const connection = await seedConnection(tx, workspaceId)
            await seedAccount(tx, {
              workspaceId,
              bundleId: bundle.id,
              connectionId: connection.id,
            })
            await seedChild(tx, { workspaceId, bundleId: bundle.id })
          }

          // The purge worker loops each table until it is empty, in order.
          const batches: Record<string, number[]> = {}
          for (const table of [
            "ConnectLinkBundleAccount",
            "ConnectLink",
            "ConnectLinkBundle",
          ] as const) {
            batches[table] = []
            for (;;) {
              const deleted =
                await workspacePurgeRepository.deleteWorkspaceRowsBatch(
                  table,
                  workspaceId,
                  2,
                  tx,
                )
              if (deleted === 0) {
                break
              }
              batches[table].push(deleted)
            }
            if (table === "ConnectLinkBundle") {
              continue
            }
            await expect(
              workspacePurgeRepository.hasWorkspaceRows(table, workspaceId, tx),
            ).resolves.toBe(false)
          }

          // Never more than the limit per statement, and the link goes last,
          // so deleting it cascades nothing.
          expect(batches).toEqual({
            ConnectLinkBundleAccount: [2, 1],
            ConnectLink: [2, 1],
            ConnectLinkBundle: [1],
          })
        } finally {
          await db
            .delete(schema.workspaceModel)
            .where(eq(schema.workspaceModel.id, workspaceId))
          await db
            .delete(schema.userModel)
            .where(eq(schema.userModel.id, ownerId))
        }
      })
    })

    describe("key rotation", () => {
      test("lists only links that still hold a token, by keyset", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const withToken = [
            await seedBundle(tx, workspaceId, {
              tokenEncrypted: sealed("old", "a"),
            }),
            await seedBundle(tx, workspaceId, {
              tokenEncrypted: sealed("old", "b"),
            }),
          ]
          await seedBundle(tx, workspaceId, { revokedAt: PAST })

          const page = await connectLinkBundleRepository.listTokenRowsAfter(
            { afterId: String(BigInt(withToken[0].id) - 1n), limit: 100 },
            tx,
          )
          const mine = page.filter((row) => row.workspaceId === workspaceId)

          expect(mine.map((row) => row.id)).toEqual(withToken.map((b) => b.id))
        }))

      test("replaces the ciphertext only while unchanged and never touches revision or updatedAt", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId, {
            tokenEncrypted: sealed("old", "a"),
          })
          await tx.execute(
            sql`UPDATE "ConnectLinkBundle" SET "updatedAt" = now() - interval '1 day' WHERE "id" = ${bundle.id}`,
          )
          const before = await connectLinkBundleRepository.findById(
            { id: bundle.id, workspaceId },
            tx,
          )

          const rotated = await connectLinkBundleRepository.compareAndSetToken(
            {
              id: bundle.id,
              workspaceId,
              expected: sealed("old", "a"),
              tokenEncrypted: sealed("new", "a"),
            },
            tx,
          )
          const stale = await connectLinkBundleRepository.compareAndSetToken(
            {
              id: bundle.id,
              workspaceId,
              expected: sealed("old", "a"),
              tokenEncrypted: sealed("new", "zzz"),
            },
            tx,
          )
          const after = await connectLinkBundleRepository.findById(
            { id: bundle.id, workspaceId },
            tx,
          )

          expect(rotated).toBe(true)
          expect(stale).toBe(false)
          await expect(
            connectLinkBundleRepository.findTokenEncrypted(
              { id: bundle.id, workspaceId },
              tx,
            ),
          ).resolves.toEqual(sealed("new", "a"))
          expect(after?.revision).toBe(before?.revision)
          expect(after?.updatedAt).toEqual(before?.updatedAt)
        }))

      test("a link turned off meanwhile is not resurrected", () =>
        run(async (tx) => {
          const { workspaceId } = await seedWorkspace(tx)
          const bundle = await seedBundle(tx, workspaceId, {
            tokenEncrypted: sealed("old", "a"),
          })
          await connectLinkBundleRepository.revoke(
            { id: bundle.id, workspaceId },
            tx,
          )

          await expect(
            connectLinkBundleRepository.compareAndSetToken(
              {
                id: bundle.id,
                workspaceId,
                expected: sealed("old", "a"),
                tokenEncrypted: sealed("new", "a"),
              },
              tx,
            ),
          ).resolves.toBe(false)
          await expect(
            connectLinkBundleRepository.findTokenEncrypted(
              { id: bundle.id, workspaceId },
              tx,
            ),
          ).resolves.toBeNull()
        }))
    })
  },
)
