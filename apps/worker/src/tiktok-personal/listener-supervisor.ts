import type {
  TiktokPersonalListenerError,
  TiktokPersonalListenTarget,
} from "@chatbotx.io/business"
import type { TiktokPersonalMessagePayload } from "@chatbotx.io/integration-tiktok-personal"
import type {
  TiktokListenerEndReason,
  TiktokListenerHandle,
  TiktokListenerHandlers,
} from "@chatbotx.io/integration-tiktok-personal/runtime"

/**
 * Keeps one live TikTok socket per connected personal account, across every
 * worker replica. Each account is held by exactly one process through a Redis
 * lease: two sockets would queue every message twice (the job id dedupes the
 * same message, but not the double login traffic TikTok sees). Every sweep:
 *
 * 1. renews its leases, dropping any it lost;
 * 2. reads the accounts whose connection is active;
 * 3. drops what it holds that is gone, disconnected, or whose session was
 *    replaced by a new QR scan (it restarts those with the new session);
 * 4. claims free accounts up to its capacity and opens their sockets.
 *
 * Leases are also renewed on their own timer (`renewLeases`), so a slow or
 * failing account read never lets one lapse while its socket keeps running:
 * a socket whose lease could not be renewed before it runs out is closed,
 * since another replica may claim the account as soon as it does.
 *
 * A login TikTok refuses, or a session found dead while listening, takes the
 * account out of the active set (`needs_reauth`). A failed start is retried
 * with a growing pause; a dropped socket is reconnected by the library.
 * An account with proxies gets them tested at every
 * {@link PROXY_CHECK_AFTER_FAILURES}th failure in a row: a dead one in use
 * moves it to the next working proxy of its list, and none working records
 * `proxy_unreachable` while the account stays active and keeps retrying, so
 * it resumes by itself once a proxy answers again.
 */

export const LEASE_TTL_SECONDS = 60
/**
 * A socket is closed this long before its lease runs out when no renewal
 * landed, so it is gone before another replica can claim the account.
 */
export const LEASE_SAFETY_MS = 15_000
/**
 * Failed starts in a row before the account's proxies are tested. One
 * failure can be a blip of the proxy or of TikTok; three in a row are worth
 * a proxy test.
 */
export const PROXY_CHECK_AFTER_FAILURES = 3

export type ProxyFailoverStatus = "ok" | "switched" | "allDead"

/** Retry pauses after a failed start, then the last one repeats. */
export const RESTART_BACKOFF_MS = [5000, 30_000, 120_000, 300_000] as const

export type SupervisorDeps = {
  owner: string
  capacity: number
  listTargets: () => Promise<TiktokPersonalListenTarget[]>
  lease: {
    claim: (key: string, owner: string, ttlSeconds: number) => Promise<boolean>
    renew: (key: string, owner: string, ttlSeconds: number) => Promise<boolean>
    release: (key: string, owner: string) => Promise<boolean>
  }
  startListener: (
    auth: TiktokPersonalListenTarget["auth"],
    handlers: TiktokListenerHandlers,
  ) => Promise<TiktokListenerHandle>
  /** True when the error means the stored session is dead (a QR scan is due). */
  isSessionError: (error: unknown) => boolean
  enqueueMessage: (
    target: TiktokPersonalListenTarget,
    payload: TiktokPersonalMessagePayload,
  ) => Promise<void>
  markListening: (target: TiktokPersonalListenTarget) => Promise<void>
  markStopped: (
    target: TiktokPersonalListenTarget,
    error: TiktokPersonalListenerError,
  ) => Promise<void>
  /**
   * Tests the account's proxy in use and, when it is dead, the next ones of
   * its list, moving the account to the first that answers. `null`: nothing
   * to do (no proxies, or the list changed while it was tested).
   */
  failoverProxy?: (
    target: TiktokPersonalListenTarget,
  ) => Promise<ProxyFailoverStatus | null>
  /** None of the account's proxies answers (it stays active). */
  markProxyUnreachable?: (target: TiktokPersonalListenTarget) => Promise<void>
  /**
   * Old message sync (`history-sync.ts`). Optional so a deployment or a test
   * can leave it out. `listRuns` names the claimable runs of accounts this
   * process holds; `sync` drives one to its end.
   */
  history?: {
    listRuns: (
      integrationIds: string[],
    ) => Promise<{ id: string; integrationId: string }[]>
    sync: (input: {
      runId: string
      target: TiktokPersonalListenTarget
      isHeld: () => boolean
    }) => Promise<void>
  }
  log: {
    info: (data: Record<string, unknown>, message: string) => void
    warn: (data: Record<string, unknown>, message: string) => void
    error: (data: Record<string, unknown>, message: string) => void
  }
  now?: () => number
}

type Held = {
  target: TiktokPersonalListenTarget
  fingerprint: string
  /** Set once the socket is open; `null` while it is starting. */
  handle: TiktokListenerHandle | null
  /** The socket reported itself connected (the session works). */
  connected: boolean
  /** Bumped on every stop, so a late start or end of an old socket is ignored. */
  generation: number
  /** When the Redis lease runs out unless renewed (local clock). */
  leaseExpiresAt: number
}

export const listenerLeaseKey = (integrationId: string): string =>
  `tiktok-personal:listener:${integrationId}`

type StoredBlob = { iv?: unknown; tag?: unknown } | undefined

const blobFingerprint = (blob: StoredBlob): string =>
  blob ? `${String(blob.iv ?? "")}:${String(blob.tag ?? "")}` : "none"

/**
 * Changes whenever the stored session or proxy does (a new QR scan or a new
 * proxy list re-encrypts it, or the account moved to another proxy of its
 * list): the socket is reopened with the new one.
 */
const authFingerprint = (auth: TiktokPersonalListenTarget["auth"]): string => {
  const { session, proxy, proxyActive } = auth as {
    session?: StoredBlob
    proxy?: StoredBlob
    proxyActive?: unknown
  }
  return `${blobFingerprint(session)}|${blobFingerprint(proxy)}|${String(proxyActive ?? 0)}`
}

export class TiktokPersonalListenerSupervisor {
  private readonly held = new Map<string, Held>()
  /** Accounts whose old message sync runs in this process. */
  private readonly syncingHistory = new Set<string>()
  /** Accounts whose proxies are being tested after a broken socket. */
  private readonly testingProxies = new Set<string>()
  private readonly failures = new Map<
    string,
    { count: number; retryAt: number }
  >()
  private generation = 0
  private sweeping: Promise<void> | null = null
  private renewing: Promise<void> | null = null
  private stopped = false

  private readonly deps: SupervisorDeps

  constructor(deps: SupervisorDeps) {
    this.deps = deps
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  /** Accounts this process holds right now (for logs and tests). */
  heldIds(): string[] {
    return [...this.held.keys()]
  }

  /** Runs one sweep; overlapping calls share the sweep in flight. */
  sweep(): Promise<void> {
    if (this.stopped) {
      return Promise.resolve()
    }
    this.sweeping ??= this.runSweep().finally(() => {
      this.sweeping = null
    })
    return this.sweeping
  }

  /**
   * Renews every lease this process holds and closes the sockets whose lease
   * is lost or about to run out. Safe to call on its own timer: overlapping
   * calls share the renewal in flight, but a lease nearing its end is dropped
   * at once even while an earlier renewal hangs.
   */
  renewLeases(): Promise<void> {
    if (this.stopped) {
      return Promise.resolve()
    }
    this.dropLapsingLeases()
    this.renewing ??= this.runRenew().finally(() => {
      this.renewing = null
    })
    return this.renewing
  }

  private dropLapsingLeases(): void {
    const deadline = this.now() + LEASE_SAFETY_MS
    for (const [id, held] of this.held) {
      if (held.leaseExpiresAt <= deadline) {
        this.drop(id, "lease not renewed in time", {
          releaseLease: false,
        }).catch(() => undefined)
      }
    }
  }

  private async runRenew(): Promise<void> {
    for (const [id, held] of [...this.held]) {
      const startedAt = this.now()
      const renewed = await this.safely(() =>
        this.deps.lease.renew(
          listenerLeaseKey(id),
          this.deps.owner,
          LEASE_TTL_SECONDS,
        ),
      )
      if (this.held.get(id) !== held) {
        continue
      }
      if (renewed) {
        held.leaseExpiresAt = startedAt + LEASE_TTL_SECONDS * 1000
        continue
      }
      await this.drop(id, "lease lost", { releaseLease: false })
    }
  }

  private async runSweep(): Promise<void> {
    await this.renewLeases()
    let targets: TiktokPersonalListenTarget[]
    try {
      targets = await this.deps.listTargets()
    } catch (error) {
      this.deps.log.error(
        { err: error },
        "Listing TikTok personal accounts failed",
      )
      return
    }
    const byId = new Map(targets.map((target) => [target.id, target]))

    for (const [id, held] of this.held) {
      const target = byId.get(id)
      if (!target) {
        await this.drop(id, "account no longer active")
        continue
      }
      if (authFingerprint(target.auth) !== held.fingerprint) {
        // A new QR scan or proxy: restart now with the new one.
        await this.drop(id, "session or proxy changed")
        this.failures.delete(id)
      }
    }

    for (const target of targets) {
      if (this.stopped || this.held.size >= this.deps.capacity) {
        break
      }
      if (this.held.has(target.id)) {
        continue
      }
      const failure = this.failures.get(target.id)
      if (failure && failure.retryAt > this.now()) {
        continue
      }
      const claimedAt = this.now()
      const claimed = await this.safely(() =>
        this.deps.lease.claim(
          listenerLeaseKey(target.id),
          this.deps.owner,
          LEASE_TTL_SECONDS,
        ),
      )
      if (claimed) {
        this.start(target, claimedAt)
      }
    }
    await this.driveHistory()
  }

  /** Starts the old message sync of every held, connected account that has one due. */
  private async driveHistory(): Promise<void> {
    const history = this.deps.history
    if (!history || this.stopped) {
      return
    }
    const ready = [...this.held.values()].filter(
      (held) =>
        held.handle &&
        held.connected &&
        !this.syncingHistory.has(held.target.id),
    )
    if (ready.length === 0) {
      return
    }
    let runs: { id: string; integrationId: string }[]
    try {
      runs = await history.listRuns(ready.map((held) => held.target.id))
    } catch (error) {
      this.deps.log.warn(
        { err: error },
        "Listing TikTok personal history runs failed",
      )
      return
    }
    for (const held of ready) {
      const run = runs.find((item) => item.integrationId === held.target.id)
      if (run) {
        this.syncHistory(held, run.id)
      }
    }
  }

  private syncHistory(held: Held, runId: string): void {
    const { target, generation } = held
    this.syncingHistory.add(target.id)
    this.deps.history
      ?.sync({
        runId,
        target,
        isHeld: () =>
          !this.stopped && this.held.get(target.id)?.generation === generation,
      })
      .catch((error: unknown) => {
        this.deps.log.error(
          { err: error, integrationId: target.id, runId },
          "TikTok personal history sync failed",
        )
      })
      .finally(() => {
        this.syncingHistory.delete(target.id)
      })
  }

  private async safely(call: () => Promise<boolean>): Promise<boolean> {
    try {
      return await call()
    } catch (error) {
      this.deps.log.warn({ err: error }, "TikTok personal lease call failed")
      return false
    }
  }

  private start(target: TiktokPersonalListenTarget, claimedAt: number): void {
    this.generation += 1
    const generation = this.generation
    const held: Held = {
      target,
      fingerprint: authFingerprint(target.auth),
      handle: null,
      connected: false,
      generation,
      leaseExpiresAt: claimedAt + LEASE_TTL_SECONDS * 1000,
    }
    this.held.set(target.id, held)
    const isCurrent = () => this.held.get(target.id)?.generation === generation

    this.deps
      .startListener(target.auth, {
        // Resolves whether the message was queued: a message request read
        // by polling is tried again on the next poll when it was not.
        onMessage: (payload) =>
          this.deps.enqueueMessage(target, payload).then(
            () => true,
            (error: unknown) => {
              this.deps.log.error(
                {
                  err: error,
                  integrationId: target.id,
                  serverMessageId: payload.serverMessageId,
                },
                "Queueing a TikTok personal message failed",
              )
              return false
            },
          ),
        onConnected: () => {
          if (!isCurrent()) {
            return
          }
          held.connected = true
          this.deps.log.info(
            {
              integrationId: target.id,
              workspaceId: target.workspaceId,
              failuresBefore: this.failures.get(target.id)?.count ?? 0,
            },
            "TikTok personal listener socket connected",
          )
          this.failures.delete(target.id)
          this.deps.markListening(target).catch((error: unknown) => {
            this.deps.log.warn(
              { err: error, integrationId: target.id },
              "Recording a TikTok personal connection failed",
            )
          })
        },
        onConnectionFailure: (code) => {
          if (
            !isCurrent() ||
            this.stopped ||
            this.testingProxies.has(target.id)
          ) {
            return
          }
          this.deps.log.warn(
            {
              integrationId: target.id,
              workspaceId: target.workspaceId,
              code,
              everConnected: held.connected,
            },
            "TikTok personal listener socket could not connect",
          )
          this.testingProxies.add(target.id)
          this.afterFailure(target)
            .catch((error: unknown) => {
              this.deps.log.error(
                { err: error, integrationId: target.id, code },
                "Handling a broken TikTok personal socket failed",
              )
            })
            .finally(() => {
              this.testingProxies.delete(target.id)
            })
        },
        onEnd: (reason, code) => {
          if (isCurrent()) {
            this.onEnd(target, reason, code).catch((error: unknown) => {
              this.deps.log.error(
                { err: error, integrationId: target.id },
                "Handling a closed TikTok personal socket failed",
              )
            })
          }
        },
      })
      .then((handle) => {
        if (isCurrent() && !this.stopped) {
          held.handle = handle
          this.deps.log.info(
            { integrationId: target.id, workspaceId: target.workspaceId },
            "TikTok personal listener started",
          )
          return
        }
        // Dropped (or shut down) while it was starting.
        handle.stop()
      })
      .catch(async (error: unknown) => {
        if (!isCurrent()) {
          return
        }
        await this.drop(target.id, "start failed")
        if (this.deps.isSessionError(error)) {
          this.deps.log.warn(
            {
              err: error,
              integrationId: target.id,
              workspaceId: target.workspaceId,
            },
            "TikTok refused the personal account's session at listener start",
          )
          await this.markStoppedSafely(target, "session_expired")
          return
        }
        this.deps.log.warn(
          { err: error, integrationId: target.id },
          "TikTok personal listener could not start; retrying later",
        )
        await this.afterFailure(target)
      })
  }

  private async onEnd(
    target: TiktokPersonalListenTarget,
    reason: TiktokListenerEndReason,
    code: number,
  ): Promise<void> {
    await this.drop(target.id, `listener ended: ${reason} (${code})`)
    if (reason === "expired") {
      await this.markStoppedSafely(target, "session_expired")
      return
    }
    await this.afterFailure(target)
  }

  /**
   * Backs off; at every {@link PROXY_CHECK_AFTER_FAILURES}th failure in a row
   * of an account with proxies, tests them: a dead one in use moves the
   * account to the next working one (retried at once), and none working
   * records `proxy_unreachable` while the backoff keeps retrying.
   */
  private async afterFailure(
    target: TiktokPersonalListenTarget,
  ): Promise<void> {
    const count = this.backOff(target.id)
    if (count % PROXY_CHECK_AFTER_FAILURES !== 0 || !this.deps.failoverProxy) {
      return
    }
    let status: ProxyFailoverStatus | null
    try {
      status = await this.deps.failoverProxy(target)
    } catch (error) {
      this.deps.log.warn(
        { err: error, integrationId: target.id },
        "Testing a TikTok personal proxy failed",
      )
      return
    }
    if (status === "switched") {
      this.deps.log.info(
        { integrationId: target.id, workspaceId: target.workspaceId },
        "TikTok personal proxy is not working; moved to the next one",
      )
      // The next sweep reads the new proxy and starts the socket at once.
      this.failures.delete(target.id)
      return
    }
    if (status === "allDead") {
      this.deps.log.warn(
        { integrationId: target.id, workspaceId: target.workspaceId },
        "No TikTok personal proxy of the account works; retrying later",
      )
      await this.deps.markProxyUnreachable?.(target).catch((error: unknown) => {
        this.deps.log.warn(
          { err: error, integrationId: target.id },
          "Recording a dead TikTok personal proxy failed",
        )
      })
    }
  }

  private async markStoppedSafely(
    target: TiktokPersonalListenTarget,
    error: TiktokPersonalListenerError,
  ): Promise<void> {
    try {
      await this.deps.markStopped(target, error)
    } catch (markError) {
      this.deps.log.error(
        { err: markError, integrationId: target.id },
        "Marking a TikTok personal account for reconnection failed",
      )
      // Not marked: keep this replica off it for a while rather than logging
      // in with a dead session on every sweep.
      this.backOff(target.id)
    }
  }

  /** Records one more failure in a row and sets the pause before the next try. */
  private backOff(id: string): number {
    const count = (this.failures.get(id)?.count ?? 0) + 1
    const pause =
      RESTART_BACKOFF_MS[Math.min(count, RESTART_BACKOFF_MS.length) - 1]
    this.failures.set(id, { count, retryAt: this.now() + pause })
    return count
  }

  private async drop(
    id: string,
    why: string,
    options: { releaseLease?: boolean } = {},
  ): Promise<void> {
    const held = this.held.get(id)
    if (!held) {
      return
    }
    this.held.delete(id)
    held.handle?.stop()
    if (options.releaseLease ?? true) {
      await this.safely(() =>
        this.deps.lease.release(listenerLeaseKey(id), this.deps.owner),
      )
    }
    this.deps.log.info(
      { integrationId: id, why },
      "TikTok personal listener stopped",
    )
  }

  /** Closes every socket and hands the leases back (worker shutdown). */
  async stop(): Promise<void> {
    this.stopped = true
    await this.sweeping?.catch(() => undefined)
    await this.renewing?.catch(() => undefined)
    await Promise.all(
      [...this.held.keys()].map((id) => this.drop(id, "shutdown")),
    )
  }
}
