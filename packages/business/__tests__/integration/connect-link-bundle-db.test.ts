// @vitest-environment node

/**
 * The standing multi-channel connect link against a real database: the
 * live-attempt cap under concurrent Connect clicks, edit / rotate
 * compare-and-set, the beacon, and an untick or turn-off racing a connect
 * that is committing. Commits for real, so each test deletes its workspace
 * afterwards. Scratch database only.
 */

import {
  and,
  type DatabaseClient,
  db,
  eq,
  sql,
} from "@chatbotx.io/database/client"
import {
  CONNECT_LINK_BUNDLE_COOKIE_WINDOW_SECONDS,
  CONNECT_LINK_BUNDLE_MAX_LIVE_ATTEMPTS,
  CONNECT_LINK_BUNDLE_UNBOUND_GRACE_MS,
} from "@chatbotx.io/database/partials"
import {
  connectLinkBundleRepository,
  connectLinkRepository,
  connectSessionRepository,
  userRepository,
  workspaceApiTokenRepository,
} from "@chatbotx.io/database/repositories"
import {
  accountApiTokenModel,
  connectionModel,
  connectLinkBundleAccountModel,
  connectLinkBundleModel,
  connectLinkModel,
  connectSessionModel,
  integrationModel,
  userModel,
  workspaceApiTokenModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterEach, describe, expect, test, vi } from "vitest"

/** The shared Vitest preset uses a non-routable port so DB suites self-skip. */
const realDatabaseUrl = (): string | null => {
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

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, fn: () => Promise<unknown>) => fn(),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("../../src/audit/dispatcher", () => ({
  dispatchAuditRecord: vi.fn(async () => undefined),
  dispatchAuditRecordSafely: vi.fn(async () => undefined),
}))

const {
  CONNECT_LINK_BUNDLE_TOKEN_PREFIX,
  connectLinkBundleService,
  deriveConnectLinkBundleStatus,
} = await import("../../src/connect-link-bundle/service")
const { hashToken } = await import("../../src/workspace-api-token/credentials")
const { connectLinkService } = await import("../../src/connect-link/service")
const { userService } = await import("../../src/user/service")
const { accountApiTokenService } = await import(
  "../../src/account-api-token/service"
)
const { accountCredentialId } = await import(
  "../../src/account-api-token/credential-id"
)
const { workspaceApiTokenService } = await import(
  "../../src/workspace-api-token/service"
)

const databaseUrl = realDatabaseUrl()

const deferred = <T>() => {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

const backendPid = async (tx: { execute: typeof db.execute }) => {
  const result = await tx.execute<{ pid: number }>(
    sql`SELECT pg_backend_pid() AS pid`,
  )
  return Number(result.rows[0].pid)
}

/**
 * Resolves once some backend is blocked behind `holderPid` (Postgres says so:
 * `pg_blocking_pids`), so waits of other suites on the same database never
 * release a test early.
 */
const waitForBlockedBy = async (holderPid: number) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const result = await db.execute<{ waiting: number }>(
      sql`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND ${holderPid} = ANY(pg_blocking_pids(pid))`,
    )
    if (Number(result.rows[0]?.waiting) > 0) {
      return
    }
    await new Promise((wake) => setTimeout(wake, 25))
  }
  throw new Error(`no backend ever blocked behind backend ${holderPid}`)
}

type TransactionalMethod = (
  input: never,
  tx: DatabaseClient,
) => Promise<unknown>
type TransactionalMethodName<Target> = {
  [Name in keyof Target]: Target[Name] extends TransactionalMethod
    ? Name
    : never
}[keyof Target] &
  string

type RaceScope = {
  /** A gate the test opens itself; it is opened for good when the race ends. */
  gate: () => ReturnType<typeof deferred<void>>
  /** Registers an operation the test started, so the race waits for it to settle. */
  started: <T>(operation: Promise<T>) => Promise<T>
  /**
   * Pauses the first call of `target[method]`: `paused` resolves with the
   * backend pid once it has reached the pause (after the real call when `at` is
   * "after", before it when "before"), and the call goes on after `release()`.
   */
  pause: <Target extends object>(
    target: Target,
    method: TransactionalMethodName<Target>,
    at?: "before" | "after",
  ) => { paused: Promise<number>; release: () => void }
}

/**
 * One forced interleaving. Whatever the body does, the gates it opened are
 * released, the operations it started are awaited and the spies it set are
 * restored, so a failed assertion cannot leave a transaction held or a method
 * replaced for the tests that follow.
 */
const race = async <Result>(
  body: (scope: RaceScope) => Promise<Result>,
): Promise<Result> => {
  const gates: ReturnType<typeof deferred<void>>[] = []
  const operations: Promise<unknown>[] = []
  const spies: { mockRestore: () => void }[] = []
  const scope: RaceScope = {
    gate: () => {
      const gate = deferred<void>()
      gates.push(gate)
      return gate
    },
    started: (operation) => {
      operations.push(operation)
      return operation
    },
    pause: (target, method, at = "after") => {
      const paused = deferred<number>()
      const release = scope.gate()
      paused.promise.catch(() => undefined)
      const original = (target[method] as TransactionalMethod).bind(target)
      spies.push(
        vi.spyOn(target, method as never).mockImplementationOnce((async (
          input: never,
          tx: DatabaseClient,
        ) => {
          try {
            const before =
              at === "after" ? await original(input, tx) : undefined
            paused.resolve(await backendPid(tx))
            await release.promise
            return at === "after" ? before : await original(input, tx)
          } catch (err) {
            // A real call that throws must not leave `paused` pending forever.
            paused.reject(err)
            throw err
          }
        }) as never),
      )
      return { paused: paused.promise, release: release.resolve }
    },
  }
  try {
    return await body(scope)
  } finally {
    for (const gate of gates) {
      gate.resolve()
    }
    await Promise.allSettled(operations)
    for (const spy of spies) {
      spy.mockRestore()
    }
  }
}

describe.skipIf(!databaseUrl)("connect link bundles (database)", () => {
  const created: { workspaceId: string; userId: string }[] = []

  afterEach(async () => {
    for (const { workspaceId, userId } of created.splice(0)) {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, userId))
    }
  })

  const seedWorkspace = async () => {
    const suffix = createId()
    const [owner] = await db
      .insert(userModel)
      .values({ email: `connect-bundle-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `connect-bundle-${suffix}`, ownerId: owner.id })
      .returning({ id: workspaceModel.id })
    created.push({ workspaceId: workspace.id, userId: owner.id })
    return { workspaceId: workspace.id, ownerId: owner.id }
  }

  const seedBundle = async (
    providers: ("messenger" | "instagram")[] = ["messenger", "instagram"],
  ) => {
    const { workspaceId, ownerId } = await seedWorkspace()
    const { view, token } = await connectLinkBundleService.create({
      workspaceId,
      providers,
      eligibleProviders: providers,
      issuerUserId: ownerId,
    })
    return { workspaceId, ownerId, bundle: view.bundle, token }
  }

  const liveChildren = async (bundleId: string) =>
    (
      await db
        .select({ id: connectLinkModel.id })
        .from(connectLinkModel)
        .where(
          and(
            eq(connectLinkModel.bundleId, bundleId),
            sql`${connectLinkModel.revokedAt} IS NULL AND ${connectLinkModel.consumedAt} IS NULL`,
          ),
        )
    ).length

  test("more than ten concurrent Connect clicks never exceed the live-attempt cap", async () => {
    const { bundle, token } = await seedBundle()

    const results = await Promise.allSettled(
      Array.from({ length: 25 }, (_, index) =>
        connectLinkBundleService.createAttempt({
          token,
          provider: index % 2 === 0 ? "messenger" : "instagram",
        }),
      ),
    )

    const created = results.filter((result) => result.status === "fulfilled")
    const busy = results.filter(
      (result) =>
        result.status === "rejected" &&
        (result.reason as { httpStatusCode?: number }).httpStatusCode === 429,
    )
    expect(created).toHaveLength(10)
    expect(busy).toHaveLength(15)
    expect(await liveChildren(bundle.id)).toBe(10)
  })

  test("concurrent creates around the workspace cap never overshoot it, and finished links free a slot", async () => {
    const { workspaceId, ownerId } = await seedWorkspace()
    const create = () =>
      connectLinkBundleService.create({
        workspaceId,
        providers: ["messenger"],
        eligibleProviders: ["messenger"],
        issuerUserId: ownerId,
      })
    const now = new Date()
    const filler = (index: number, overrides: object = {}) => ({
      id: createId(),
      workspaceId,
      name: `filler-${index}`,
      providers: ["messenger" as const],
      tokenHash: `filler-hash-${workspaceId}-${index}`,
      tokenEncrypted: null,
      expiresAt: new Date(now.getTime() + 60_000),
      issuerUserId: ownerId,
      ...overrides,
    })
    // 90 active, plus one turned off and one expired that must not count.
    await db
      .insert(connectLinkBundleModel)
      .values([
        ...Array.from({ length: 90 }, (_, index) => filler(index)),
        filler(90, { revokedAt: now }),
        filler(91, { expiresAt: new Date(now.getTime() - 60_000) }),
      ])

    const results = await Promise.allSettled(
      Array.from({ length: 25 }, () => create()),
    )

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(10)
    const rejected = results.filter((r) => r.status === "rejected")
    expect(rejected).toHaveLength(15)
    for (const result of rejected) {
      expect(result.reason).toMatchObject({
        code: "connectLinkBundleLimitReached",
        httpStatusCode: 409,
      })
    }
    expect(await connectLinkBundleRepository.countActive({ workspaceId })).toBe(
      100,
    )
  })

  test("a double submit with the same attempt token mints one child", async () => {
    const { bundle, token } = await seedBundle()

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        connectLinkBundleService.createAttempt({
          token,
          provider: "messenger",
          attemptToken: "card-1",
        }),
      ),
    )

    expect(results.filter((result) => result.kind === "created")).toHaveLength(
      1,
    )
    expect(new Set(results.map((result) => result.link.id)).size).toBe(1)
    expect(await liveChildren(bundle.id)).toBe(1)
  })

  test("two edits with the same revision: one wins, the other is a 409, and revision moves once", async () => {
    const { workspaceId, bundle } = await seedBundle()

    const results = await Promise.allSettled([
      connectLinkBundleService.update({
        id: bundle.id,
        workspaceId,
        expectedRevision: bundle.revision,
        name: "first",
      }),
      connectLinkBundleService.update({
        id: bundle.id,
        workspaceId,
        expectedRevision: bundle.revision,
        name: "second",
      }),
    ])

    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1)
    const failed = results.find((result) => result.status === "rejected")
    expect((failed as PromiseRejectedResult).reason).toMatchObject({
      code: "connectLinkBundleStale",
      httpStatusCode: 409,
    })
    const after = await connectLinkBundleService.get({
      id: bundle.id,
      workspaceId,
    })
    expect(after.bundle.revision).toBe(bundle.revision + 1)
  })

  test("a stale 'New link' keeps the old token and attempts", async () => {
    const { workspaceId, bundle, token } = await seedBundle()
    await connectLinkBundleService.update({
      id: bundle.id,
      workspaceId,
      expectedRevision: bundle.revision,
      name: "renamed",
    })
    await connectLinkBundleService.createAttempt({
      token,
      provider: "messenger",
    })

    await expect(
      connectLinkBundleService.rotate({
        id: bundle.id,
        workspaceId,
        expectedRevision: bundle.revision,
      }),
    ).rejects.toMatchObject({ httpStatusCode: 409 })

    expect(await liveChildren(bundle.id)).toBe(1)
    await expect(connectLinkBundleService.revealToken(bundle)).resolves.toBe(
      token,
    )
  })

  test("rotating replaces the token, cancels attempts, and the old URL stops working", async () => {
    const { workspaceId, bundle, token } = await seedBundle()
    await connectLinkBundleService.createAttempt({
      token,
      provider: "messenger",
    })

    const rotated = await connectLinkBundleService.rotate({
      id: bundle.id,
      workspaceId,
      expectedRevision: bundle.revision,
    })

    expect(rotated.token).not.toBe(token)
    expect(await liveChildren(bundle.id)).toBe(0)
    await expect(
      connectLinkBundleService.createAttempt({ token, provider: "messenger" }),
    ).rejects.toMatchObject({ httpStatusCode: 410 })
    await expect(connectLinkBundleService.revealToken(bundle)).resolves.toBe(
      rotated.token,
    )
  })

  test("a failing connected-accounts count rolls a rotate back instead of answering an error for a change that committed", async () => {
    const { workspaceId, bundle, token } = await seedBundle()
    const spy = vi
      .spyOn(connectLinkBundleRepository, "countConnectedAccounts")
      .mockRejectedValueOnce(new Error("db hiccup"))

    await expect(
      connectLinkBundleService.rotate({
        id: bundle.id,
        workspaceId,
        expectedRevision: bundle.revision,
      }),
    ).rejects.toThrow("db hiccup")
    spy.mockRestore()

    // Nothing changed: same revision, same address, so the caller can retry as is.
    const after = await connectLinkBundleService.getBundle({
      id: bundle.id,
      workspaceId,
    })
    expect(after.revision).toBe(bundle.revision)
    await expect(connectLinkBundleService.revealToken(after)).resolves.toBe(
      token,
    )
  })

  test("a failing connected-accounts count leaves a link on when turning it off, and when editing it", async () => {
    const { workspaceId, bundle } = await seedBundle()
    const spy = vi
      .spyOn(connectLinkBundleRepository, "countConnectedAccounts")
      .mockRejectedValue(new Error("db hiccup"))

    await expect(
      connectLinkBundleService.revoke({ id: bundle.id, workspaceId }),
    ).rejects.toThrow("db hiccup")
    await expect(
      connectLinkBundleService.update({
        id: bundle.id,
        workspaceId,
        expectedRevision: bundle.revision,
        name: "renamed",
      }),
    ).rejects.toThrow("db hiccup")
    spy.mockRestore()

    const after = await connectLinkBundleService.getBundle({
      id: bundle.id,
      workspaceId,
    })
    expect(deriveConnectLinkBundleStatus(after)).toBe("active")
    expect(after.revision).toBe(bundle.revision)
    expect(after.name).toBe(bundle.name)
  })

  test("a beacon burst records once, keeps revision and updatedAt, and a turned-off link is rejected", async () => {
    const { workspaceId, bundle, token } = await seedBundle()
    await db.execute(
      sql`UPDATE "ConnectLinkBundle" SET "updatedAt" = now() - interval '1 day' WHERE "id" = ${bundle.id}`,
    )
    const before = await connectLinkBundleService.get({
      id: bundle.id,
      workspaceId,
    })
    const touch = vi.spyOn(connectLinkBundleRepository, "touchOpened")

    try {
      // Settled, not just awaited: a failing call must not let the fixtures be
      // deleted under the ones still running.
      const calls = await Promise.allSettled(
        Array.from({ length: 20 }, () =>
          connectLinkBundleService.recordOpened(token),
        ),
      )
      expect(calls.filter((call) => call.status === "rejected")).toEqual([])
      const writes = await Promise.all(
        touch.mock.results.map((result) => result.value as Promise<boolean>),
      )
      expect(writes.filter(Boolean)).toHaveLength(1)
    } finally {
      touch.mockRestore()
    }

    const after = await connectLinkBundleService.get({
      id: bundle.id,
      workspaceId,
    })
    expect(after.bundle.lastOpenedAt).toBeTruthy()
    expect(after.bundle.revision).toBe(before.bundle.revision)
    expect(after.bundle.updatedAt).toEqual(before.bundle.updatedAt)

    // The edit that follows a burst is not spuriously stale.
    await expect(
      connectLinkBundleService.update({
        id: bundle.id,
        workspaceId,
        expectedRevision: after.bundle.revision,
        name: "still editable",
      }),
    ).resolves.toBeDefined()

    await connectLinkBundleService.revoke({ id: bundle.id, workspaceId })
    await expect(
      connectLinkBundleService.recordOpened(token),
    ).rejects.toMatchObject({ httpStatusCode: 410 })
  })

  describe("untick / turn off versus a connect that is committing", () => {
    const seedAttemptWithSession = async (input: {
      workspaceId: string
      ownerId: string
      token: string
      provider: "messenger" | "instagram"
      /** The browser cookie's secret half, when the test follows the cookie. */
      browserNonce?: string
    }) => {
      const attempt = await connectLinkBundleService.createAttempt({
        token: input.token,
        provider: input.provider,
      })
      if (attempt.kind !== "created") {
        throw new Error("a fresh click must mint a new attempt")
      }
      const sessionId = createId()
      await db.insert(connectSessionModel).values({
        id: sessionId,
        workspaceId: input.workspaceId,
        provider: input.provider,
        purpose: "connect",
        connectLinkId: attempt.link.id,
        stateNonceHash: `nonce-${sessionId}`,
        status: "pending",
        nextAction: { type: "open_url", url: "https://provider.example/oauth" },
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      })
      await connectLinkService.bindSession({
        id: attempt.link.id,
        sessionId,
        browserNonce: input.browserNonce,
      })
      return { linkId: attempt.link.id, sessionId, childToken: attempt.token }
    }

    /**
     * The production commit step (`completeConnect`, the one connect-targets
     * runs in its persisting transaction) with a barrier between its two
     * writes: `consumed` resolves once the attempt row is locked by this
     * transaction; `finish` lets the account write and the commit go on.
     * Only the account insert is intercepted; the body is the real code.
     */
    const startCommit = (
      scope: RaceScope,
      input: {
        workspaceId: string
        linkId: string
        sessionId: string
      },
    ) => {
      const accountWrite = scope.pause(
        connectLinkBundleRepository,
        "upsertAccount",
        "before",
      )
      const committed = scope.started(
        db.transaction(async (tx) => {
          const [integration] = await tx
            .insert(integrationModel)
            .values({
              workspaceId: input.workspaceId,
              integrationType: "googleSheets",
            })
            .returning({ id: integrationModel.id })
          const [connection] = await tx
            .insert(connectionModel)
            .values({
              workspaceId: input.workspaceId,
              provider: "googleSheets",
              kind: "integration",
              sourceId: `src-${createId()}`,
              displayName: "Racing account",
              integrationId: integration.id,
            })
            .returning()
          await connectLinkBundleService.completeConnect({
            linkId: input.linkId,
            sessionId: input.sessionId,
            resultConnectionId: connection.id,
            resultInboxId: null,
            resultExternalAccountId: connection.sourceId,
            tx,
          })
          return connection.id
        }),
      )
      return {
        /** The commit's backend pid once it is about to write the account; fails if the commit ends first. */
        untilPaused: () =>
          Promise.race([
            accountWrite.paused,
            committed.then(() => {
              throw new Error("the commit ended before its account write")
            }),
          ]),
        finish: accountWrite.release,
        committed,
      }
    }

    const commitConnect = (input: {
      workspaceId: string
      linkId: string
      sessionId: string
    }) =>
      race(async (scope) => {
        const commit = startCommit(scope, input)
        commit.finish()
        return await commit.committed
      })

    const rows = async (workspaceId: string, linkId: string) => {
      const [link] = await db
        .select()
        .from(connectLinkModel)
        .where(eq(connectLinkModel.id, linkId))
      const connections = await db
        .select({ id: connectionModel.id })
        .from(connectionModel)
        .where(eq(connectionModel.workspaceId, workspaceId))
      const accounts = await db
        .select({ id: connectLinkBundleAccountModel.id })
        .from(connectLinkBundleAccountModel)
        .where(eq(connectLinkBundleAccountModel.workspaceId, workspaceId))
      return { link, connections, accounts }
    }

    test("an untick that commits first leaves no Connection or account, and wipes the session", async () => {
      const seeded = await seedBundle()
      const attempt = await seedAttemptWithSession({
        ...seeded,
        provider: "instagram",
      })
      await db
        .update(connectSessionModel)
        .set({ encryptedAuth: { sealed: "x" } as never })
        .where(eq(connectSessionModel.id, attempt.sessionId))

      await connectLinkBundleService.update({
        id: seeded.bundle.id,
        workspaceId: seeded.workspaceId,
        expectedRevision: seeded.bundle.revision,
        providers: ["messenger"],
        eligibleProviders: ["messenger"],
      })
      await expect(
        commitConnect({ workspaceId: seeded.workspaceId, ...attempt }),
      ).rejects.toMatchObject({ code: "connectLinkUnavailable" })

      const after = await rows(seeded.workspaceId, attempt.linkId)
      expect(after.connections).toEqual([])
      expect(after.accounts).toEqual([])
      expect(after.link.revokedAt).toBeTruthy()
      const [session] = await db
        .select()
        .from(connectSessionModel)
        .where(eq(connectSessionModel.id, attempt.sessionId))
      expect(session).toMatchObject({
        status: "cancelled",
        encryptedAuth: null,
        nextAction: null,
      })
    })

    /**
     * Holds the attempt's row lock in transaction A, starts `operation` on
     * another connection, waits until Postgres shows it blocked on a lock, then
     * lets A write its account and commit. Neither side may fail with a
     * deadlock: that is the forced interleaving, not a lucky one.
     */
    const operationBlockedBehindCommit = <T>(
      seeded: { workspaceId: string },
      attempt: { linkId: string; sessionId: string },
      operation: () => Promise<T>,
    ) =>
      race(async (scope) => {
        const commit = startCommit(scope, {
          workspaceId: seeded.workspaceId,
          ...attempt,
        })
        const holderPid = await commit.untilPaused()
        const blocked = scope.started(operation())
        await waitForBlockedBy(holderPid)
        commit.finish()
        const [connectionId, result] = await Promise.all([
          commit.committed,
          blocked,
        ])
        return { connectionId, result }
      })

    test("an untick that is blocked behind a committing connect lets it finish: connected, one account, session untouched", async () => {
      const seeded = await seedBundle()
      const attempt = await seedAttemptWithSession({
        ...seeded,
        provider: "instagram",
      })

      const { connectionId } = await operationBlockedBehindCommit(
        seeded,
        attempt,
        () =>
          connectLinkBundleService.update({
            id: seeded.bundle.id,
            workspaceId: seeded.workspaceId,
            expectedRevision: seeded.bundle.revision,
            providers: ["messenger"],
            eligibleProviders: ["messenger"],
          }),
      )

      const after = await rows(seeded.workspaceId, attempt.linkId)
      expect(after.link.consumedAt).toBeTruthy()
      expect(after.link.revokedAt).toBeNull()
      expect(after.connections.map((row) => row.id)).toEqual([connectionId])
      expect(after.accounts).toHaveLength(1)
      const view = await connectLinkBundleService.get({
        id: seeded.bundle.id,
        workspaceId: seeded.workspaceId,
      })
      expect(view.bundle.providers).toEqual(["messenger"])
    })

    test("a turn-off blocked behind a committing connect lets it finish and still turns the link off", async () => {
      const seeded = await seedBundle()
      const attempt = await seedAttemptWithSession({
        ...seeded,
        provider: "messenger",
      })

      await operationBlockedBehindCommit(seeded, attempt, () =>
        connectLinkBundleService.revoke({
          id: seeded.bundle.id,
          workspaceId: seeded.workspaceId,
        }),
      )

      const after = await rows(seeded.workspaceId, attempt.linkId)
      expect(after.link.consumedAt).toBeTruthy()
      expect(after.accounts).toHaveLength(1)
      const [bundle] = await db
        .select({
          revokedAt: connectLinkBundleModel.revokedAt,
          tokenEncrypted: connectLinkBundleModel.tokenEncrypted,
        })
        .from(connectLinkBundleModel)
        .where(eq(connectLinkBundleModel.id, seeded.bundle.id))
      expect(bundle.revokedAt).toBeTruthy()
      expect(bundle.tokenEncrypted).toBeNull()
    })

    test("a rotate blocked behind a committing connect (the key-update lock path) completes without a deadlock", async () => {
      const seeded = await seedBundle()
      const attempt = await seedAttemptWithSession({
        ...seeded,
        provider: "messenger",
      })

      const { result } = await operationBlockedBehindCommit(
        seeded,
        attempt,
        () =>
          connectLinkBundleService.rotate({
            id: seeded.bundle.id,
            workspaceId: seeded.workspaceId,
            expectedRevision: seeded.bundle.revision,
          }),
      )

      const after = await rows(seeded.workspaceId, attempt.linkId)
      expect(after.accounts).toHaveLength(1)
      await expect(
        connectLinkBundleService.revealToken(seeded.bundle),
      ).resolves.toBe(result.token)
    })

    test("an issuer deletion blocked behind a committing connect lets it finish, in bundle-then-attempt order", async () => {
      const seeded = await seedBundle()
      const attempt = await seedAttemptWithSession({
        ...seeded,
        provider: "messenger",
      })

      await operationBlockedBehindCommit(seeded, attempt, () =>
        db.transaction(async (tx) => {
          await connectLinkBundleRepository.revokeByIssuerUser(
            { issuerUserId: seeded.ownerId },
            tx,
          )
        }),
      )

      const after = await rows(seeded.workspaceId, attempt.linkId)
      expect(after.link.consumedAt).toBeTruthy()
      expect(after.accounts).toHaveLength(1)
    })

    test("an issuer deletion holding the bundle makes an untick wait, then the untick finds the link off (410), never a deadlock", async () => {
      const seeded = await seedBundle()
      const attempt = await seedAttemptWithSession({
        ...seeded,
        provider: "instagram",
      })
      await race(async (scope) => {
        const issuerDeletion = scope.pause(
          connectLinkBundleRepository,
          "revokeByIssuerUser",
        )
        const deleting = scope.started(
          db.transaction(async (tx) => {
            await connectLinkBundleRepository.revokeByIssuerUser(
              { issuerUserId: seeded.ownerId },
              tx,
            )
          }),
        )
        const holderPid = await issuerDeletion.paused
        const untick = scope.started(
          connectLinkBundleService.update({
            id: seeded.bundle.id,
            workspaceId: seeded.workspaceId,
            expectedRevision: seeded.bundle.revision,
            providers: ["messenger"],
            eligibleProviders: ["messenger"],
          }),
        )
        await waitForBlockedBy(holderPid)
        issuerDeletion.release()
        await deleting

        await expect(untick).rejects.toMatchObject({ httpStatusCode: 410 })
      })
      const [session] = await db
        .select()
        .from(connectSessionModel)
        .where(eq(connectSessionModel.id, attempt.sessionId))
      // The issuer deletion wiped what the attempt's session carried.
      expect(session).toMatchObject({
        status: "cancelled",
        encryptedAuth: null,
        nextAction: null,
      })
      const after = await rows(seeded.workspaceId, attempt.linkId)
      expect(after.link.revokedAt).toBeTruthy()
    })

    test("a Connect click on the old URL that waits behind a 'New link' is refused (410) and mints no attempt", async () => {
      const seeded = await seedBundle()
      await race(async (scope) => {
        const gate = scope.gate()
        const holding = deferred<number>()
        const rotation = scope.started(
          db.transaction(async (tx) => {
            await connectLinkBundleRepository.lockById(
              { id: seeded.bundle.id, workspaceId: seeded.workspaceId },
              tx,
            )
            holding.resolve(await backendPid(tx))
            await gate.promise
            const next = `${CONNECT_LINK_BUNDLE_TOKEN_PREFIX}rotated-${createId()}`
            await connectLinkBundleRepository.update(
              {
                id: seeded.bundle.id,
                workspaceId: seeded.workspaceId,
                expectedRevision: seeded.bundle.revision,
                values: { tokenHash: await hashToken(next) },
              },
              tx,
            )
          }),
        )
        const holderPid = await holding.promise
        const click = scope.started(
          connectLinkBundleService.createAttempt({
            token: seeded.token,
            provider: "messenger",
          }),
        )
        await waitForBlockedBy(holderPid)
        gate.resolve()
        await rotation

        await expect(click).rejects.toMatchObject({ httpStatusCode: 410 })
      })
      expect(await liveChildren(seeded.bundle.id)).toBe(0)
    })

    test("releasing an attempt through its bundle needs its own token and leaves a running session alone", async () => {
      const seeded = await seedBundle()
      const attempt = await seedAttemptWithSession({
        ...seeded,
        provider: "messenger",
      })

      await connectLinkBundleService.releaseAttempt({
        linkId: attempt.linkId,
        workspaceId: seeded.workspaceId,
        childToken: "cbx_cl_not-the-attempts-token",
      })
      expect(await liveChildren(seeded.bundle.id)).toBe(1)

      // A session is bound: another request won the race for this attempt, so it is left running.
      expect(
        await connectLinkBundleService.releaseAttempt({
          linkId: attempt.linkId,
          workspaceId: seeded.workspaceId,
          childToken: attempt.childToken,
        }),
      ).toBe(true)
      expect(await liveChildren(seeded.bundle.id)).toBe(1)
      const [running] = await db
        .select()
        .from(connectSessionModel)
        .where(eq(connectSessionModel.id, attempt.sessionId))
      expect(running.status).toBe("pending")

      // Without a session the creator can give the attempt up.
      const unstarted = await connectLinkBundleService.createAttempt({
        token: seeded.token,
        provider: "instagram",
      })
      if (unstarted.kind !== "created") {
        throw new Error("a fresh click must mint a new attempt")
      }
      expect(
        await connectLinkBundleService.releaseAttempt({
          linkId: unstarted.link.id,
          workspaceId: seeded.workspaceId,
          childToken: unstarted.token,
        }),
      ).toBe(false)
      expect(await liveChildren(seeded.bundle.id)).toBe(1)
    })

    describe("the browser cookie after the link changes", () => {
      const cookieOf = (linkId: string, nonce: string) => `${linkId}.${nonce}`

      test("a browser that finished an attempt loses its cookie when the link gets a new address (New link)", async () => {
        const seeded = await seedBundle()
        const attempt = await seedAttemptWithSession({
          ...seeded,
          provider: "messenger",
          browserNonce: "nonce-finished",
        })
        await commitConnect({ workspaceId: seeded.workspaceId, ...attempt })
        const cookie = cookieOf(attempt.linkId, "nonce-finished")
        expect((await connectLinkService.findByBrowserCookie(cookie))?.id).toBe(
          attempt.linkId,
        )

        await connectLinkBundleService.rotate({
          id: seeded.bundle.id,
          workspaceId: seeded.workspaceId,
          expectedRevision: seeded.bundle.revision,
        })

        // The continue page derives the link's address from this lookup: no match, no address.
        expect(await connectLinkService.findByBrowserCookie(cookie)).toBe(
          undefined,
        )
      })

      test("a browser that finished an attempt keeps its cookie when the link is turned off, and learns no address", async () => {
        const seeded = await seedBundle()
        const attempt = await seedAttemptWithSession({
          ...seeded,
          provider: "messenger",
          browserNonce: "nonce-finished",
        })
        await commitConnect({ workspaceId: seeded.workspaceId, ...attempt })
        const cookie = cookieOf(attempt.linkId, "nonce-finished")

        await connectLinkBundleService.revoke({
          id: seeded.bundle.id,
          workspaceId: seeded.workspaceId,
        })

        // The continue page uses the match to tell the browser the link is off...
        const child = await connectLinkService.findByBrowserCookie(cookie)
        expect(child?.id).toBe(attempt.linkId)
        const bundle = await connectLinkBundleService.getBundle({
          id: seeded.bundle.id,
          workspaceId: seeded.workspaceId,
        })
        expect(deriveConnectLinkBundleStatus(bundle)).toBe("turned_off")
        // ...and no address can be derived from it.
        await expect(
          connectLinkBundleService.revealToken(bundle),
        ).resolves.toBeNull()
      })

      test("unticking a channel keeps the cookie of the attempt it cancelled, and a later New link clears it", async () => {
        const seeded = await seedBundle()
        const attempt = await seedAttemptWithSession({
          ...seeded,
          provider: "instagram",
          browserNonce: "nonce-mid-attempt",
        })
        const cookie = cookieOf(attempt.linkId, "nonce-mid-attempt")

        const edited = await connectLinkBundleService.update({
          id: seeded.bundle.id,
          workspaceId: seeded.workspaceId,
          expectedRevision: seeded.bundle.revision,
          providers: ["messenger"],
          eligibleProviders: ["messenger"],
        })

        const cancelled = await connectLinkService.findByBrowserCookie(cookie)
        expect(cancelled?.id).toBe(attempt.linkId)
        expect(cancelled?.revokedAt).toBeTruthy()

        await connectLinkBundleService.rotate({
          id: seeded.bundle.id,
          workspaceId: seeded.workspaceId,
          expectedRevision: edited.bundle.revision,
        })
        expect(await connectLinkService.findByBrowserCookie(cookie)).toBe(
          undefined,
        )
      })
    })

    const requestDeletion = (userId: string) =>
      userService.requestAccountDeletion({ actor: { userId }, userId })
    const seedToken = async (workspaceId: string) => {
      const suffix = createId()
      const [token] = await db
        .insert(workspaceApiTokenModel)
        .values({
          workspaceId,
          tokenHash: `wat-${suffix}`,
          name: "issuer",
          permission: "full",
          tokenPrefix: "cbx_ws_test",
        })
        .returning({ id: workspaceApiTokenModel.id })
      return token.id
    }
    const seedTokenBundle = async () => {
      const { workspaceId } = await seedWorkspace()
      const issuerTokenId = await seedToken(workspaceId)
      const { view, token } = await connectLinkBundleService.create({
        workspaceId,
        providers: ["messenger"],
        eligibleProviders: ["messenger"],
        issuerTokenId,
      })
      return { workspaceId, issuerTokenId, bundle: view.bundle, token }
    }

    describe("an account API token's deletion versus a new link it issues", () => {
      const seedAccountToken = async () => {
        const { workspaceId, ownerId } = await seedWorkspace()
        const [token] = await db
          .insert(accountApiTokenModel)
          .values({
            userId: ownerId,
            name: "agency",
            permission: "full",
            tokenHash: `aat-${createId()}`,
            tokenPrefix: "cbx_acc_test",
            scopes: [],
          })
          .returning({ id: accountApiTokenModel.id })
        return { workspaceId, ownerId, tokenId: token.id }
      }
      const createFor = (
        seeded: Awaited<ReturnType<typeof seedAccountToken>>,
      ) =>
        connectLinkBundleService.create({
          workspaceId: seeded.workspaceId,
          providers: ["messenger"],
          eligibleProviders: ["messenger"],
          issuerUserId: seeded.ownerId,
          issuerCredentialId: accountCredentialId(seeded.tokenId),
        })
      const bundleRowsOfWorkspace = async (workspaceId: string) =>
        await db
          .select({
            id: connectLinkBundleModel.id,
            revokedAt: connectLinkBundleModel.revokedAt,
          })
          .from(connectLinkBundleModel)
          .where(eq(connectLinkBundleModel.workspaceId, workspaceId))

      test("deletion commits first: the create is rejected and no link exists", async () => {
        const seeded = await seedAccountToken()
        await race(async (scope) => {
          // The deletion has removed the token and revoked its links, not yet committed.
          const revoke = scope.pause(
            connectLinkBundleRepository,
            "revokeByIssuerCredential",
          )
          const deleting = scope.started(
            accountApiTokenService.deleteToken({
              userId: seeded.ownerId,
              id: seeded.tokenId,
            }),
          )
          const deletionPid = await revoke.paused

          const creating = scope.started(createFor(seeded))
          await waitForBlockedBy(deletionPid)
          revoke.release()

          await expect(deleting).resolves.toBe(true)
          await expect(creating).rejects.toMatchObject({
            code: "INVALID_CHATBOT_TOKEN",
            httpStatusCode: 401,
          })
        })
        expect(await bundleRowsOfWorkspace(seeded.workspaceId)).toEqual([])
      })

      test("create holds the token first: the deletion waits, then revokes the new link", async () => {
        const seeded = await seedAccountToken()
        await race(async (scope) => {
          const issuerLock = scope.pause(
            connectLinkBundleRepository,
            "lockIssuersForKeyShare",
          )
          const creating = scope.started(createFor(seeded))
          const createPid = await issuerLock.paused

          const deleting = scope.started(
            accountApiTokenService.deleteToken({
              userId: seeded.ownerId,
              id: seeded.tokenId,
            }),
          )
          await waitForBlockedBy(createPid)
          issuerLock.release()

          await expect(creating).resolves.toBeDefined()
          await expect(deleting).resolves.toBe(true)
        })
        const rows = await bundleRowsOfWorkspace(seeded.workspaceId)
        expect(rows).toHaveLength(1)
        expect(rows[0].revokedAt).not.toBeNull()
      })
    })

    describe("an account's deletion versus a new link its user or account token issues", () => {
      const issuers = [
        {
          name: "an account API token",
          issuer: (tokenId: string, ownerId: string) => ({
            issuerUserId: ownerId,
            issuerCredentialId: accountCredentialId(tokenId),
          }),
        },
        {
          name: "a signed-in user",
          issuer: (_tokenId: string, ownerId: string) => ({
            issuerUserId: ownerId,
          }),
        },
      ]
      const seedOwnerWithToken = async () => {
        const { workspaceId, ownerId } = await seedWorkspace()
        const [token] = await db
          .insert(accountApiTokenModel)
          .values({
            userId: ownerId,
            name: "agency",
            permission: "full",
            tokenHash: `aat-${createId()}`,
            tokenPrefix: "cbx_acc_test",
            scopes: [],
          })
          .returning({ id: accountApiTokenModel.id })
        return { workspaceId, ownerId, tokenId: token.id }
      }
      const rowsOf = async (workspaceId: string) =>
        await db
          .select({ revokedAt: connectLinkBundleModel.revokedAt })
          .from(connectLinkBundleModel)
          .where(eq(connectLinkBundleModel.workspaceId, workspaceId))

      test.each(
        issuers,
      )("deletion first, for $name: the create waits for the user, is rejected, and no link exists", async ({
        issuer,
      }) => {
        const seeded = await seedOwnerWithToken()
        await race(async (scope) => {
          const userLock = scope.pause(userRepository, "findForAccountDeletion")
          const deleting = scope.started(requestDeletion(seeded.ownerId))
          const deletionPid = await userLock.paused

          const creating = scope.started(
            connectLinkBundleService.create({
              workspaceId: seeded.workspaceId,
              providers: ["messenger"],
              eligibleProviders: ["messenger"],
              ...issuer(seeded.tokenId, seeded.ownerId),
            }),
          )
          await waitForBlockedBy(deletionPid)
          const rejected = expect(creating).rejects.toMatchObject({
            code: "INVALID_CHATBOT_TOKEN",
            httpStatusCode: 401,
          })
          userLock.release()

          await expect(deleting).resolves.toMatchObject({})
          await rejected
        })
        expect(await rowsOf(seeded.workspaceId)).toEqual([])
      })

      test.each(
        issuers,
      )("create first, for $name: the deletion waits for it, then revokes the new link, never a deadlock", async ({
        issuer,
      }) => {
        const seeded = await seedOwnerWithToken()
        await race(async (scope) => {
          const issuerLock = scope.pause(
            connectLinkBundleRepository,
            "lockIssuersForKeyShare",
          )
          const creating = scope.started(
            connectLinkBundleService.create({
              workspaceId: seeded.workspaceId,
              providers: ["messenger"],
              eligibleProviders: ["messenger"],
              ...issuer(seeded.tokenId, seeded.ownerId),
            }),
          )
          const createPid = await issuerLock.paused

          const deleting = scope.started(requestDeletion(seeded.ownerId))
          await waitForBlockedBy(createPid)
          issuerLock.release()

          await expect(creating).resolves.toBeDefined()
          await expect(deleting).resolves.toMatchObject({})
        })
        const rows = await rowsOf(seeded.workspaceId)
        expect(rows).toHaveLength(1)
        expect(rows[0].revokedAt).not.toBeNull()
      })
    })

    describe("a workspace token's deletion versus a new link it issues", () => {
      test("deletion first: the create waits, then is rejected with a 401, not a foreign-key error", async () => {
        const { workspaceId } = await seedWorkspace()
        const issuerTokenId = await seedToken(workspaceId)
        await race(async (scope) => {
          const revoke = scope.pause(
            connectLinkBundleRepository,
            "revokeByIssuerToken",
          )
          const deleting = scope.started(
            workspaceApiTokenService.deleteToken({
              workspaceId,
              id: issuerTokenId,
            }),
          )
          const deletionPid = await revoke.paused

          const creating = scope.started(
            connectLinkBundleService.create({
              workspaceId,
              providers: ["messenger"],
              eligibleProviders: ["messenger"],
              issuerTokenId,
            }),
          )
          await waitForBlockedBy(deletionPid)
          const rejected = expect(creating).rejects.toMatchObject({
            code: "INVALID_CHATBOT_TOKEN",
            httpStatusCode: 401,
          })
          revoke.release()

          await expect(deleting).resolves.toBe(true)
          await rejected
        })
      })
    })

    describe("an account's deletion versus a Connect click", () => {
      test("deletion first (it holds the user, then asks for the link): the click waits for the user, then finds the link off, never a deadlock", async () => {
        const seeded = await seedBundle()
        await race(async (scope) => {
          const userRevoke = scope.pause(
            connectLinkBundleRepository,
            "revokeByIssuerUser",
            "before",
          )
          const deleting = scope.started(requestDeletion(seeded.ownerId))
          const deletionPid = await userRevoke.paused

          const clicking = scope.started(
            connectLinkBundleService.createAttempt({
              token: seeded.token,
              provider: "messenger",
            }),
          )
          // Not holding the link while it waits, so releasing the deletion cannot close a cycle.
          await waitForBlockedBy(deletionPid)
          userRevoke.release()

          await expect(deleting).resolves.toMatchObject({})
          await expect(clicking).rejects.toMatchObject({ httpStatusCode: 410 })
        })
        expect(await liveChildren(seeded.bundle.id)).toBe(0)
      })
    })

    describe("a Connect click holding the link versus its issuer's deletion", () => {
      const issuers = [
        {
          name: "an account",
          start: async () => {
            const seeded = await seedBundle()
            return {
              token: seeded.token,
              bundleId: seeded.bundle.id,
              deleteIssuer: () => requestDeletion(seeded.ownerId),
            }
          },
        },
        {
          name: "a workspace token",
          start: async () => {
            const seeded = await seedTokenBundle()
            return {
              token: seeded.token,
              bundleId: seeded.bundle.id,
              deleteIssuer: () =>
                workspaceApiTokenService.deleteToken({
                  workspaceId: seeded.workspaceId,
                  id: seeded.issuerTokenId,
                }),
            }
          },
        },
      ]

      test.each(
        issuers,
      )("click first, for $name's deletion (it holds the link and the issuer's key-share): the deletion waits for it, then revokes the new attempt too, never a deadlock", async ({
        start,
      }) => {
        const seeded = await start()
        await race(async (scope) => {
          const childInsert = scope.pause(
            connectLinkService,
            "createBundleChild",
          )
          const clicking = scope.started(
            connectLinkBundleService.createAttempt({
              token: seeded.token,
              provider: "messenger",
            }),
          )
          const clickPid = await childInsert.paused

          const deleting = scope.started(seeded.deleteIssuer())
          await waitForBlockedBy(clickPid)
          childInsert.release()

          await expect(clicking).resolves.toMatchObject({ kind: "created" })
          await expect(deleting).resolves.toBeTruthy()
        })
        expect(await liveChildren(seeded.bundleId)).toBe(0)
      })
    })

    describe("a workspace token's deletion", () => {
      const isActive = async (workspaceId: string, id: string) =>
        deriveConnectLinkBundleStatus(
          await connectLinkBundleService.getBundle({ id, workspaceId }),
        ) === "active"

      test("revokes the links the token issued and deletes it", async () => {
        const seeded = await seedTokenBundle()
        await connectLinkBundleService.createAttempt({
          token: seeded.token,
          provider: "messenger",
        })

        await expect(
          workspaceApiTokenService.deleteToken({
            workspaceId: seeded.workspaceId,
            id: seeded.issuerTokenId,
          }),
        ).resolves.toBe(true)

        expect(await isActive(seeded.workspaceId, seeded.bundle.id)).toBe(false)
        expect(await liveChildren(seeded.bundle.id)).toBe(0)
      })

      test("a token id of ANOTHER workspace revokes nothing there and deletes nothing", async () => {
        const mine = await seedWorkspace()
        const theirs = await seedTokenBundle()
        await connectLinkBundleService.createAttempt({
          token: theirs.token,
          provider: "messenger",
        })

        await expect(
          workspaceApiTokenService.deleteToken({
            workspaceId: mine.workspaceId,
            id: theirs.issuerTokenId,
          }),
        ).resolves.toBe(false)

        expect(await isActive(theirs.workspaceId, theirs.bundle.id)).toBe(true)
        expect(await liveChildren(theirs.bundle.id)).toBe(1)
        const [stillThere] = await db
          .select({ id: workspaceApiTokenModel.id })
          .from(workspaceApiTokenModel)
          .where(eq(workspaceApiTokenModel.id, theirs.issuerTokenId))
        expect(stillThere).toBeDefined()
      })

      test("a session insert holding its issuer token and the deletion revoking its attempt never deadlock, in either order", async () => {
        const seeded = await seedTokenBundle()
        const attempt = await connectLinkBundleService.createAttempt({
          token: seeded.token,
          provider: "messenger",
        })
        if (attempt.kind !== "created") {
          throw new Error("a fresh click must mint a new attempt")
        }
        await race(async (scope) => {
          const sessionInserted = deferred<number>()
          const releaseInsert = scope.gate()
          // The session insert: FOR KEY SHARE on its issuer token, then on its
          // attempt. It stays open (uncommitted) while the deletion runs.
          const inserting = scope.started(
            db.transaction(async (tx) => {
              await tx.execute(sql`SET LOCAL lock_timeout = '5s'`)
              await tx.insert(connectSessionModel).values({
                workspaceId: seeded.workspaceId,
                provider: "messenger",
                purpose: "connect",
                connectLinkId: attempt.link.id,
                actorTokenId: seeded.issuerTokenId,
                stateNonceHash: `nonce-${createId()}`,
                status: "pending",
                nextAction: {
                  type: "open_url",
                  url: "https://p.example/oauth",
                },
                expiresAt: new Date(Date.now() + 10 * 60 * 1000),
              })
              sessionInserted.resolve(await backendPid(tx))
              await releaseInsert.promise
            }),
          )
          const insertPid = await sessionInserted.promise

          const deleting = scope.started(
            workspaceApiTokenService.deleteToken({
              workspaceId: seeded.workspaceId,
              id: seeded.issuerTokenId,
            }),
          )
          // The deletion waits for the insert (it needs the token's row lock) ...
          await waitForBlockedBy(insertPid)
          releaseInsert.resolve()
          // ... and both finish: Postgres would abort one with 40P01 on a cycle.
          await expect(inserting).resolves.toBeUndefined()
          await expect(deleting).resolves.toBe(true)
        })
        expect(await liveChildren(seeded.bundle.id)).toBe(0)
      })

      test("Connect click versus the token's deletion, deletion first: the click waits for the token holding nothing, then finds the link off", async () => {
        const seeded = await seedTokenBundle()
        await race(async (scope) => {
          // The deletion holds the token and has not yet asked for the link.
          const tokenLock = scope.pause(
            workspaceApiTokenRepository,
            "lockByIdForWorkspace",
          )
          const deleting = scope.started(
            workspaceApiTokenService.deleteToken({
              workspaceId: seeded.workspaceId,
              id: seeded.issuerTokenId,
            }),
          )
          const deletionPid = await tokenLock.paused

          // The click takes the issuer first: it waits here without the link.
          const clicking = scope.started(
            connectLinkBundleService.createAttempt({
              token: seeded.token,
              provider: "messenger",
            }),
          )
          await waitForBlockedBy(deletionPid)
          tokenLock.release()

          await expect(deleting).resolves.toBe(true)
          await expect(clicking).rejects.toMatchObject({ httpStatusCode: 410 })
        })
        expect(await liveChildren(seeded.bundle.id)).toBe(0)
      })

      test("Connect click paused between its issuer lock and its link lock, versus the token's deletion: both finish, never a deadlock", async () => {
        const seeded = await seedTokenBundle()
        await race(async (scope) => {
          // The click holds the token's key-share and not yet the link.
          const issuerLock = scope.pause(
            connectLinkBundleRepository,
            "lockIssuersForKeyShare",
          )
          const clicking = scope.started(
            connectLinkBundleService.createAttempt({
              token: seeded.token,
              provider: "messenger",
            }),
          )
          const clickPid = await issuerLock.paused

          const deleting = scope.started(
            workspaceApiTokenService.deleteToken({
              workspaceId: seeded.workspaceId,
              id: seeded.issuerTokenId,
            }),
          )
          // The deletion needs the token exclusively, so it must wait for the click
          // before taking the link: were it to take the link first, the click would
          // wait for it while it waits for the click's key-share (a cycle).
          await waitForBlockedBy(clickPid)
          issuerLock.release()

          await expect(clicking).resolves.toMatchObject({ kind: "created" })
          await expect(deleting).resolves.toBe(true)
        })
        expect(await liveChildren(seeded.bundle.id)).toBe(0)
      })

      test("a one-off link's session insert versus the token's deletion revoking that link: the insert waits for the deletion, then fails on the deleted token, never a deadlock", async () => {
        const { workspaceId } = await seedWorkspace()
        const issuerTokenId = await seedToken(workspaceId)
        const link = await connectLinkRepository.insert({
          workspaceId,
          provider: "messenger",
          tokenHash: `legacy-${createId()}`,
          tokenPrefix: "cbx_cl_test",
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
          issuerTokenId,
        })
        await race(async (scope) => {
          // The deletion holds the token and has revoked the link (child row locked).
          const linkRevoke = scope.pause(
            connectLinkRepository,
            "revokeByIssuerToken",
          )
          const deleting = scope.started(
            workspaceApiTokenService.deleteToken({
              workspaceId,
              id: issuerTokenId,
            }),
          )
          const deletionPid = await linkRevoke.paused

          // A session insert references both rows: it waits on the token, holding nothing.
          const insertOutcome = scope.started(
            db
              .transaction(async (tx) => {
                await tx.execute(sql`SET LOCAL lock_timeout = '10s'`)
                await tx.insert(connectSessionModel).values({
                  workspaceId,
                  provider: "messenger",
                  purpose: "connect",
                  connectLinkId: link.id,
                  actorTokenId: issuerTokenId,
                  stateNonceHash: `nonce-${createId()}`,
                  status: "pending",
                  nextAction: {
                    type: "open_url",
                    url: "https://p.example/oauth",
                  },
                  expiresAt: new Date(Date.now() + 10 * 60 * 1000),
                })
              })
              .then(
                () => "inserted",
                (err: { cause?: { code?: string } }) =>
                  err.cause?.code ?? "failed",
              ),
          )
          await waitForBlockedBy(deletionPid)
          linkRevoke.release()

          await expect(deleting).resolves.toBe(true)
          // A foreign-key violation (the token is gone), not 40P01 (deadlock).
          expect(await insertOutcome).toBe("23503")
        })
      })

      test("an attempt being revoked does not hold up a session insert that references it", async () => {
        const seeded = await seedTokenBundle()
        const attempt = await connectLinkBundleService.createAttempt({
          token: seeded.token,
          provider: "messenger",
        })
        if (attempt.kind !== "created") {
          throw new Error("a fresh click must mint a new attempt")
        }
        await race(async (scope) => {
          const revoking = deferred<void>()
          const releaseRevoke = scope.gate()
          const revoked = scope.started(
            db.transaction(async (tx) => {
              await connectLinkBundleRepository.lockById(
                { id: seeded.bundle.id, workspaceId: seeded.workspaceId },
                tx,
              )
              await connectLinkBundleRepository.revokeUnfinishedChildren(
                { workspaceId: seeded.workspaceId, bundleId: seeded.bundle.id },
                tx,
              )
              revoking.resolve()
              await releaseRevoke.promise
            }),
          )
          await revoking.promise

          // With the attempt row locked FOR UPDATE this would wait for the
          // revoke, holding the token's key-share lock; deleting the token
          // behind it is the deadlock. It must not wait at all.
          await db.transaction(async (tx) => {
            await tx.execute(sql`SET LOCAL lock_timeout = '1s'`)
            await tx.insert(connectSessionModel).values({
              workspaceId: seeded.workspaceId,
              provider: "messenger",
              purpose: "connect",
              connectLinkId: attempt.link.id,
              actorTokenId: seeded.issuerTokenId,
              stateNonceHash: `nonce-${createId()}`,
              status: "pending",
              nextAction: { type: "open_url", url: "https://p.example/oauth" },
              expiresAt: new Date(Date.now() + 10 * 60 * 1000),
            })
          })
          releaseRevoke.resolve()
          await revoked
        })
      })
    })

    describe("a failed attempt of a standing link", () => {
      test("never fills the live-attempt cap: failure after failure, a fresh attempt can always start", async () => {
        const seeded = await seedBundle()
        const rounds = CONNECT_LINK_BUNDLE_MAX_LIVE_ATTEMPTS + 2

        for (let round = 0; round < rounds; round += 1) {
          const attempt = await seedAttemptWithSession({
            ...seeded,
            provider: "messenger",
            browserNonce: `nonce-${round}`,
          })
          // What a denied or failed callback does (connections' failSession).
          await connectLinkBundleService.finishFailedAttempt({
            linkId: attempt.linkId,
            sessionId: attempt.sessionId,
          })
          await connectLinkService.releaseSession({
            id: attempt.linkId,
            sessionId: attempt.sessionId,
          })
        }

        expect(await liveChildren(seeded.bundle.id)).toBe(0)
        await expect(
          connectLinkBundleService.createAttempt({
            token: seeded.token,
            provider: "messenger",
          }),
        ).resolves.toMatchObject({ kind: "created" })
      })

      test("the browser still resolves its failed attempt (the cookie is kept), but the attempt is ended", async () => {
        const seeded = await seedBundle()
        const attempt = await seedAttemptWithSession({
          ...seeded,
          provider: "messenger",
          browserNonce: "nonce-failed",
        })

        await connectLinkBundleService.finishFailedAttempt({
          linkId: attempt.linkId,
          sessionId: attempt.sessionId,
        })

        const found = await connectLinkBundleService.findAttemptByBrowserCookie(
          `${attempt.linkId}.nonce-failed`,
        )
        expect(found?.child.revokedAt).toBeTruthy()
        expect(found?.linkToken).toBe(seeded.token)
      })

      test("a session that is no longer the bound one ends nothing", async () => {
        const seeded = await seedBundle()
        const attempt = await seedAttemptWithSession({
          ...seeded,
          provider: "messenger",
        })

        await connectLinkBundleService.finishFailedAttempt({
          linkId: attempt.linkId,
          sessionId: "1",
        })

        expect(await liveChildren(seeded.bundle.id)).toBe(1)
      })

      test("a one-off link is left retryable", async () => {
        const { workspaceId, ownerId } = await seedWorkspace()
        const { link } = await connectLinkService.create({
          workspaceId,
          provider: "messenger",
          issuerUserId: ownerId,
        })

        await connectLinkBundleService.finishFailedAttempt({
          linkId: link.id,
          sessionId: "1",
        })

        const [after] = await db
          .select({ revokedAt: connectLinkModel.revokedAt })
          .from(connectLinkModel)
          .where(eq(connectLinkModel.id, link.id))
        expect(after.revokedAt).toBeNull()
      })
    })

    describe("the address a browser cookie can read", () => {
      test("returns the link's address together with the attempt while the link is unchanged", async () => {
        const seeded = await seedBundle()
        const attempt = await seedAttemptWithSession({
          ...seeded,
          provider: "messenger",
          browserNonce: "nonce-now",
        })

        const found = await connectLinkBundleService.findAttemptByBrowserCookie(
          `${attempt.linkId}.nonce-now`,
        )

        expect(found).toMatchObject({
          status: "active",
          linkToken: seeded.token,
        })
        expect(found?.child.id).toBe(attempt.linkId)
      })

      test("a nonce saved on an attempt older than the cookie window never matches, even if a clear missed it", async () => {
        const seeded = await seedBundle()
        const attempt = await seedAttemptWithSession({
          ...seeded,
          provider: "messenger",
          browserNonce: "nonce-old",
        })
        await db.execute(
          sql`UPDATE "ConnectLink" SET "createdAt" = now() - make_interval(secs => ${CONNECT_LINK_BUNDLE_COOKIE_WINDOW_SECONDS + 60}) WHERE "id" = ${attempt.linkId}`,
        )

        await expect(
          connectLinkBundleService.findAttemptByBrowserCookie(
            `${attempt.linkId}.nonce-old`,
          ),
        ).resolves.toBeUndefined()
      })

      test("a New link in flight never gives an old cookie the new address: the old pair before it commits, nothing after", async () => {
        const seeded = await seedBundle()
        const attempt = await seedAttemptWithSession({
          ...seeded,
          provider: "messenger",
          browserNonce: "nonce-race",
        })
        const cookie = `${attempt.linkId}.nonce-race`
        await race(async (scope) => {
          const rotationWrite = scope.pause(
            connectLinkBundleRepository,
            "update",
          )
          const rotating = scope.started(
            connectLinkBundleService.rotate({
              id: seeded.bundle.id,
              workspaceId: seeded.workspaceId,
              expectedRevision: seeded.bundle.revision,
            }),
          )
          await rotationWrite.paused

          // The new token and the cleared nonce are written but not committed: one snapshot sees neither.
          const during =
            await connectLinkBundleService.findAttemptByBrowserCookie(cookie)
          rotationWrite.release()
          const rotated = await rotating
          const after =
            await connectLinkBundleService.findAttemptByBrowserCookie(cookie)

          expect(during?.linkToken).toBe(seeded.token)
          expect(JSON.stringify(during)).not.toContain(rotated.token)
          expect(after).toBeUndefined()
        })
      })
    })
  })

  describe("slots of a standing link", () => {
    const SLOT_CAP = CONNECT_LINK_BUNDLE_MAX_LIVE_ATTEMPTS
    const MINUTE_MS = 60_000

    /** A Connect click whose OAuth session was started and bound, as the hosted page does. */
    const clickWithSession = async (seeded: {
      workspaceId: string
      token: string
    }) => {
      const attempt = await connectLinkBundleService.createAttempt({
        token: seeded.token,
        provider: "messenger",
      })
      if (attempt.kind !== "created") {
        throw new Error("a fresh click must mint a new attempt")
      }
      const sessionId = await insertSession(
        seeded.workspaceId,
        attempt.link.id,
        new Date(Date.now() + 10 * MINUTE_MS),
      )
      expect(
        await connectLinkService.bindSession({
          id: attempt.link.id,
          sessionId,
        }),
      ).toBe(true)
      return { linkId: attempt.link.id, sessionId }
    }

    const insertSession = async (
      workspaceId: string,
      linkId: string,
      expiresAt: Date,
    ) => {
      const sessionId = createId()
      await db.insert(connectSessionModel).values({
        id: sessionId,
        workspaceId,
        provider: "messenger",
        purpose: "connect",
        connectLinkId: linkId,
        stateNonceHash: `nonce-${sessionId}`,
        status: "pending",
        nextAction: { type: "open_url", url: "https://provider.example/oauth" },
        expiresAt,
      })
      return sessionId
    }

    const click = (token: string) =>
      connectLinkBundleService.createAttempt({
        token,
        provider: "messenger",
      })

    const abandonSessions = (workspaceId: string) =>
      db
        .update(connectSessionModel)
        .set({ expiresAt: new Date(Date.now() - MINUTE_MS) })
        .where(eq(connectSessionModel.workspaceId, workspaceId))

    test("10 abandoned attempts then a new click succeeds, with and without the expiry sweep", async () => {
      const seeded = await seedBundle()
      for (let index = 0; index < SLOT_CAP; index += 1) {
        await clickWithSession(seeded)
      }
      await expect(click(seeded.token)).rejects.toMatchObject({
        httpStatusCode: 429,
      })

      // The visitors left: sessions are past their deadline, children still claimable, nothing swept.
      await abandonSessions(seeded.workspaceId)
      await expect(click(seeded.token)).resolves.toMatchObject({
        kind: "created",
      })

      // The sweep flips them to expired; the count does not change.
      await connectSessionRepository.expireDue({
        before: new Date(),
        statuses: ["pending", "authorized", "awaiting_selection"],
      })
      await expect(click(seeded.token)).resolves.toMatchObject({
        kind: "created",
      })
    })

    test("10 live sessions still turn the 11th click away", async () => {
      const seeded = await seedBundle()
      for (let index = 0; index < SLOT_CAP; index += 1) {
        await clickWithSession(seeded)
      }
      await expect(click(seeded.token)).rejects.toMatchObject({
        httpStatusCode: 429,
      })
    })

    test("a child with no session holds its slot for the grace period only", async () => {
      const seeded = await seedBundle()
      await Promise.all(
        Array.from({ length: SLOT_CAP }, () => click(seeded.token)),
      )
      await expect(click(seeded.token)).rejects.toMatchObject({
        httpStatusCode: 429,
      })

      await db
        .update(connectLinkModel)
        .set({
          createdAt: new Date(
            Date.now() - CONNECT_LINK_BUNDLE_UNBOUND_GRACE_MS - 1000,
          ),
        })
        .where(eq(connectLinkModel.bundleId, seeded.bundle.id))
      await expect(click(seeded.token)).resolves.toMatchObject({
        kind: "created",
      })
    })

    test("a child older than the grace cannot be bound afterwards, and a fresh one still can", async () => {
      const seeded = await seedBundle()
      const late = await click(seeded.token)
      const fresh = await click(seeded.token)
      await db
        .update(connectLinkModel)
        .set({
          createdAt: new Date(
            Date.now() - CONNECT_LINK_BUNDLE_UNBOUND_GRACE_MS - 1000,
          ),
        })
        .where(eq(connectLinkModel.id, late.link.id))

      const lateSession = await insertSession(
        seeded.workspaceId,
        late.link.id,
        new Date(Date.now() + 10 * MINUTE_MS),
      )
      const freshSession = await insertSession(
        seeded.workspaceId,
        fresh.link.id,
        new Date(Date.now() + 10 * MINUTE_MS),
      )

      expect(
        await connectLinkService.bindSession({
          id: late.link.id,
          sessionId: lateSession,
        }),
      ).toBe(false)
      expect(
        await connectLinkService.bindSession({
          id: fresh.link.id,
          sessionId: freshSession,
        }),
      ).toBe(true)
    })

    test("a bound session that ended frees the slot whatever its status", async () => {
      const seeded = await seedBundle()
      const attempts: { sessionId: string }[] = []
      for (let index = 0; index < SLOT_CAP; index += 1) {
        attempts.push(await clickWithSession(seeded))
      }
      await db
        .update(connectSessionModel)
        .set({ status: "failed", consumedAt: new Date() })
        .where(eq(connectSessionModel.id, attempts[0].sessionId))

      await expect(click(seeded.token)).resolves.toMatchObject({
        kind: "created",
      })
      await expect(click(seeded.token)).rejects.toMatchObject({
        httpStatusCode: 429,
      })
    })
  })
})
