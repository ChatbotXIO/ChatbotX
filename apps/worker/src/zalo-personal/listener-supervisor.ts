import type {
  ZaloPersonalListenerError,
  ZaloPersonalListenTarget,
  ZaloPersonalProxyRetryTarget,
} from "@chatbotx.io/business"
import type {
  ZaloPersonalMessagePayload,
  ZaloUploadDone,
} from "@chatbotx.io/integration-zalo-personal"
import type {
  ZaloListenerEndReason,
  ZaloListenerHandle,
  ZaloListenerHandlers,
} from "@chatbotx.io/integration-zalo-personal/runtime"

/**
 * Keeps one live Zalo socket per connected personal account, across every
 * worker replica. Each account is held by exactly one process through a Redis
 * lease: two sockets on one account make Zalo close one of them, which would
 * look like the user opening Zalo Web. Every sweep:
 *
 * 1. reads the accounts whose connection is active;
 * 2. drops what it holds that is gone, disconnected, or whose session was
 *    replaced by a new QR scan (it restarts those with the new session);
 * 3. renews its leases, dropping any it lost;
 * 4. claims free accounts up to its capacity and opens their sockets.
 *
 * A socket that ends because the user opened Zalo Web elsewhere, or a login
 * Zalo refuses, takes the account out of the active set (`needs_reauth`), so
 * no replica keeps retrying and kicking the user out. A socket that merely
 * dropped is retried with a growing pause. An account with its own proxies
 * gets the one in use tested at every {@link PROXY_CHECK_AFTER_FAILURES}th
 * failure in a row; a dead one makes it move to the next working proxy of
 * its list. When none works it leaves the active set too
 * (`proxy_unreachable`); its proxies are tested again every
 * `proxyRetryMinutes` (when set) and it resumes on the first that answers.
 */

export const LEASE_TTL_SECONDS = 60
/** Retry pauses after a dropped socket or a failed start, then the last one repeats. */
export const RESTART_BACKOFF_MS = [5000, 30_000, 120_000, 300_000] as const
/**
 * Every this many consecutive failures (failed starts, dropped sockets) the
 * account's proxy is tested. One failure can be a blip of the proxy or of
 * Zalo; three in a row, a minute or more apart, is worth a look.
 */
export const PROXY_CHECK_AFTER_FAILURES = 3

/** Accounts whose dead proxies one process tests again at the same time. */
export const PROXY_RETRY_CONCURRENCY = 10

export type SupervisorDeps = {
  owner: string
  capacity: number
  listTargets: () => Promise<ZaloPersonalListenTarget[]>
  lease: {
    claim: (key: string, owner: string, ttlSeconds: number) => Promise<boolean>
    renew: (key: string, owner: string, ttlSeconds: number) => Promise<boolean>
    release: (key: string, owner: string) => Promise<boolean>
    ownerOf: (key: string) => Promise<string | null>
  }
  startListener: (
    auth: ZaloPersonalListenTarget["auth"],
    handlers: ZaloListenerHandlers,
  ) => Promise<ZaloListenerHandle>
  /** True when the error means the stored session is dead (a QR scan is due). */
  isSessionError: (error: unknown) => boolean
  /**
   * Tests the account's proxy in use and, when it is dead, the next ones of
   * its list, and moves the account to the first that works (`switched`).
   * `null` when it has none. Optional so a test can leave it out.
   */
  failoverProxy?: (
    target: ZaloPersonalListenTarget,
  ) => Promise<ProxyFailoverStatus | null>
  /**
   * Retrying the proxies of accounts stopped with `proxy_unreachable`.
   * Optional so a deployment or a test can leave it out.
   */
  proxyRetry?: {
    listTargets: () => Promise<ZaloPersonalProxyRetryTarget[]>
    /**
     * Takes the account's retry slot for `ttlSeconds` (Redis `SET NX EX`):
     * false while another process holds it or the time is not up yet.
     */
    claim: (key: string, owner: string, ttlSeconds: number) => Promise<boolean>
    /**
     * Tests the account's proxies; on a working one, moves it there and
     * makes the account active again. True when it resumed.
     */
    resume: (target: ZaloPersonalProxyRetryTarget) => Promise<boolean>
  }
  enqueueMessage: (
    target: ZaloPersonalListenTarget,
    payload: ZaloPersonalMessagePayload,
  ) => Promise<void>
  /** Stores a `file_done` event for the send waiting on that upload. */
  recordUploadDone: (
    target: ZaloPersonalListenTarget,
    upload: ZaloUploadDone,
  ) => Promise<void>
  /**
   * Old message sync (`history-sync.ts`). Optional so a deployment or a test
   * can leave it out. `listHistoryRuns` names the claimable runs of accounts
   * this process holds; `syncHistory` drives one to its end.
   */
  history?: {
    listRuns: (
      integrationIds: string[],
    ) => Promise<{ id: string; integrationId: string }[]>
    sync: (input: {
      runId: string
      target: ZaloPersonalListenTarget
      handle: ZaloListenerHandle
      isHeld: () => boolean
    }) => Promise<void>
  }
  markListening: (target: ZaloPersonalListenTarget) => Promise<void>
  markStopped: (
    target: ZaloPersonalListenTarget,
    error: ZaloPersonalListenerError,
  ) => Promise<void>
  log: {
    info: (data: Record<string, unknown>, message: string) => void
    warn: (data: Record<string, unknown>, message: string) => void
    error: (data: Record<string, unknown>, message: string) => void
  }
  now?: () => number
}

type Held = {
  target: ZaloPersonalListenTarget
  fingerprint: string
  /** Set once the socket is open; `null` while it is starting. */
  handle: ZaloListenerHandle | null
  /** Bumped on every stop, so a late start or end of an old socket is ignored. */
  generation: number
  /** The socket reported `connected` (requests can go out on it). */
  connected: boolean
}

export type ProxyFailoverStatus = "ok" | "switched" | "allDead"

export const listenerLeaseKey = (integrationId: string): string =>
  `zalo-personal:listener:${integrationId}`

/**
 * Held for `proxyRetryMinutes` after an account's proxies were found dead
 * (or tested again): the next retry waits until it expires, and only the
 * process that takes it then runs the retry.
 */
export const proxyRetryKey = (integrationId: string): string =>
  `zalo-personal:proxy-retry:${integrationId}`

type StoredBlob = { iv?: unknown; tag?: unknown } | undefined

const blobFingerprint = (blob: StoredBlob): string =>
  blob ? `${String(blob.iv ?? "")}:${String(blob.tag ?? "")}` : "none"

/**
 * Changes whenever the stored session or proxy does (a new QR scan or a new
 * proxy list re-encrypts it, or the account moved to another proxy of its
 * list): the socket is reopened with the new one.
 */
const authFingerprint = (auth: ZaloPersonalListenTarget["auth"]): string => {
  const { session, proxy, proxyActive } = auth as {
    session?: StoredBlob
    proxy?: StoredBlob
    proxyActive?: unknown
  }
  return `${blobFingerprint(session)}|${blobFingerprint(proxy)}|${String(proxyActive ?? 0)}`
}

const hasProxy = (auth: ZaloPersonalListenTarget["auth"]): boolean =>
  Boolean((auth as { proxy?: unknown }).proxy)

export class ZaloPersonalListenerSupervisor {
  private readonly held = new Map<string, Held>()
  private readonly failures = new Map<
    string,
    { count: number; retryAt: number }
  >()
  private generation = 0
  private sweeping: Promise<void> | null = null
  private stopped = false
  /** Accounts whose old message sync runs in this process right now. */
  private readonly syncingHistory = new Set<string>()
  /** A proxy retry listing in flight, so two never overlap. */
  private listingProxyRetries = false
  /** Accounts whose proxies this process is testing again right now. */
  private readonly retryingProxyIds = new Set<string>()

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

  private async runSweep(): Promise<void> {
    let targets: ZaloPersonalListenTarget[]
    try {
      targets = await this.deps.listTargets()
    } catch (error) {
      this.deps.log.error(
        { err: error },
        "Listing Zalo personal accounts failed",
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
        continue
      }
      const renewed = await this.safely(() =>
        this.deps.lease.renew(
          listenerLeaseKey(id),
          this.deps.owner,
          LEASE_TTL_SECONDS,
        ),
      )
      if (!renewed) {
        await this.drop(id, "lease lost", { releaseLease: false })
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
      const claimed = await this.safely(() =>
        this.deps.lease.claim(
          listenerLeaseKey(target.id),
          this.deps.owner,
          LEASE_TTL_SECONDS,
        ),
      )
      if (claimed) {
        this.start(target)
      }
    }

    await this.driveHistory()
    this.retryDeadProxies()
  }

  /**
   * Tests again the proxies of accounts stopped because all were dead, each
   * once per its `proxyRetryMinutes` (the Redis slot) across all replicas.
   * Runs beside the sweep, never inside it: testing a list of proxies can
   * take a while and must not hold up the sockets. Accounts are retried side
   * by side, up to {@link PROXY_RETRY_CONCURRENCY} at once, so one account
   * with many slow proxies never makes the others wait; one still being
   * retried is skipped and picked up by a later sweep if its turn comes.
   */
  private retryDeadProxies(): void {
    const retry = this.deps.proxyRetry
    if (!retry || this.stopped || this.listingProxyRetries) {
      return
    }
    this.listingProxyRetries = true
    this.startProxyRetries(retry)
      .catch((error: unknown) => {
        this.deps.log.warn(
          { err: error },
          "Retrying Zalo personal proxies failed",
        )
      })
      .finally(() => {
        this.listingProxyRetries = false
      })
  }

  private async startProxyRetries(
    retry: NonNullable<SupervisorDeps["proxyRetry"]>,
  ): Promise<void> {
    const targets = await retry.listTargets()
    for (const target of targets) {
      if (
        this.stopped ||
        this.retryingProxyIds.size >= PROXY_RETRY_CONCURRENCY
      ) {
        return
      }
      if (this.retryingProxyIds.has(target.id)) {
        continue
      }
      const claimed = await this.safely(() =>
        retry.claim(
          proxyRetryKey(target.id),
          this.deps.owner,
          target.proxyRetryMinutes * 60,
        ),
      )
      if (!claimed) {
        continue
      }
      this.retryingProxyIds.add(target.id)
      this.retryProxiesOf(retry, target).finally(() => {
        this.retryingProxyIds.delete(target.id)
      })
    }
  }

  private async retryProxiesOf(
    retry: NonNullable<SupervisorDeps["proxyRetry"]>,
    target: ZaloPersonalProxyRetryTarget,
  ): Promise<void> {
    try {
      const resumed = await retry.resume(target)
      this.deps.log.info(
        {
          integrationId: target.id,
          workspaceId: target.workspaceId,
          resumed,
        },
        resumed
          ? "Zalo personal proxy works again; the account resumes"
          : "Zalo personal account not resumed; retrying later if still due",
      )
    } catch (error) {
      this.deps.log.warn(
        { err: error, integrationId: target.id },
        "Retrying a Zalo personal account's proxies failed",
      )
    }
  }

  /** The first retry of a stopped account waits a whole interval. */
  private async scheduleProxyRetry(
    target: ZaloPersonalListenTarget,
  ): Promise<void> {
    const retry = this.deps.proxyRetry
    const minutes = target.proxyRetryMinutes
    if (!(retry && minutes)) {
      return
    }
    await this.safely(() =>
      retry.claim(proxyRetryKey(target.id), this.deps.owner, minutes * 60),
    )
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
        // Zalo refuses the phone transfer from the server's own address: a
        // run of an account without a proxy waits until one is set.
        hasProxy(held.target.auth) &&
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
        "Listing Zalo personal history runs failed",
      )
      return
    }
    for (const held of ready) {
      const run = runs.find((item) => item.integrationId === held.target.id)
      if (run && held.handle) {
        this.syncHistory(held, run.id, held.handle)
      }
    }
  }

  private syncHistory(
    held: Held,
    runId: string,
    handle: ZaloListenerHandle,
  ): void {
    const { target, generation } = held
    this.syncingHistory.add(target.id)
    this.deps.history
      ?.sync({
        runId,
        target,
        handle,
        isHeld: () =>
          !this.stopped && this.held.get(target.id)?.generation === generation,
      })
      .catch((error: unknown) => {
        this.deps.log.error(
          { err: error, integrationId: target.id, runId },
          "Zalo personal history sync failed",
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
      this.deps.log.warn({ err: error }, "Zalo personal lease call failed")
      return false
    }
  }

  private start(target: ZaloPersonalListenTarget): void {
    this.generation += 1
    const generation = this.generation
    const held: Held = {
      target,
      fingerprint: authFingerprint(target.auth),
      handle: null,
      generation,
      connected: false,
    }
    this.held.set(target.id, held)
    const isCurrent = () => this.held.get(target.id)?.generation === generation

    this.deps
      .startListener(target.auth, {
        onMessage: (payload) => {
          this.deps.enqueueMessage(target, payload).catch((error: unknown) => {
            this.deps.log.error(
              { err: error, integrationId: target.id, msgId: payload.msgId },
              "Queueing a Zalo personal message failed",
            )
          })
        },
        onUploadDone: (upload) => {
          this.deps.recordUploadDone(target, upload).catch((error: unknown) => {
            this.deps.log.error(
              { err: error, integrationId: target.id, fileId: upload.fileId },
              "Recording a Zalo personal file upload failed",
            )
          })
        },
        onConnected: () => {
          if (!isCurrent()) {
            return
          }
          held.connected = true
          this.failures.delete(target.id)
          this.deps.markListening(target).catch((error: unknown) => {
            this.deps.log.warn(
              { err: error, integrationId: target.id },
              "Recording a Zalo personal connection failed",
            )
          })
        },
        onEnd: (reason, code) => {
          if (isCurrent()) {
            this.onEnd(target, reason, code).catch((error: unknown) => {
              this.deps.log.error(
                { err: error, integrationId: target.id },
                "Handling a closed Zalo personal socket failed",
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
            "Zalo personal listener started",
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
          await this.markStoppedSafely(target, "session_expired")
          return
        }
        this.deps.log.warn(
          { err: error, integrationId: target.id },
          "Zalo personal listener could not start; retrying later",
        )
        await this.afterFailure(target)
      })
  }

  private async onEnd(
    target: ZaloPersonalListenTarget,
    reason: ZaloListenerEndReason,
    code: number,
  ): Promise<void> {
    if (reason === "closed") {
      await this.drop(target.id, `socket closed (${code})`)
      await this.afterFailure(target)
      return
    }
    // "replaced": either the user opened Zalo Web, or another replica took
    // this account after our lease lapsed. Only the first is the user's to fix.
    const owner = await this.deps.lease
      .ownerOf(listenerLeaseKey(target.id))
      .catch(() => null)
    const stillOurs = owner === this.deps.owner
    await this.drop(target.id, `session replaced (${code})`, {
      releaseLease: stillOurs,
    })
    if (stillOurs) {
      await this.markStoppedSafely(target, "session_replaced")
    }
  }

  private async markStoppedSafely(
    target: ZaloPersonalListenTarget,
    error: ZaloPersonalListenerError,
  ): Promise<void> {
    try {
      await this.deps.markStopped(target, error)
    } catch (markError) {
      this.deps.log.error(
        { err: markError, integrationId: target.id },
        "Marking a Zalo personal account for reconnection failed",
      )
      // Not marked: keep this replica off it for a while rather than kicking
      // the user's session again on the next sweep.
      this.backOff(target.id)
    }
  }

  /**
   * Backs off; at every {@link PROXY_CHECK_AFTER_FAILURES}th failure in a row
   * of an account with proxies, tests them: a dead one in use moves the
   * account to the next working one (retried at once), and none working
   * stops it (`proxy_unreachable`) until a retry or the user finds one.
   */
  private async afterFailure(target: ZaloPersonalListenTarget): Promise<void> {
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
        "Testing a Zalo personal proxy failed",
      )
      return
    }
    if (status === "switched") {
      this.deps.log.info(
        { integrationId: target.id, workspaceId: target.workspaceId },
        "Zalo personal proxy is not working; moved to the next one",
      )
      // The next sweep reads the new proxy and starts the socket at once.
      this.failures.delete(target.id)
      return
    }
    if (status === "allDead") {
      this.deps.log.warn(
        { integrationId: target.id, workspaceId: target.workspaceId },
        "No Zalo personal proxy of the account works; it waits for one",
      )
      await this.markStoppedSafely(target, "proxy_unreachable")
      await this.scheduleProxyRetry(target)
    }
  }

  /** Records one more failure in a row; returns how many there are now. */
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
      "Zalo personal listener stopped",
    )
  }

  /** Closes every socket and hands the leases back (worker shutdown). */
  async stop(): Promise<void> {
    this.stopped = true
    await this.sweeping?.catch(() => undefined)
    await Promise.all(
      [...this.held.keys()].map((id) => this.drop(id, "shutdown")),
    )
  }
}
