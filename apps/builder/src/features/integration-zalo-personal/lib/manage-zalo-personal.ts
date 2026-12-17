import {
  coexistService,
  integrationZaloPersonalService,
  workspaceService,
  type ZaloPersonalAccountWithStatus,
  type ZaloPersonalProxyRetryMinutes,
  type ZaloPersonalQrSession,
  zaloPersonalQrSessionStore,
} from "@chatbotx.io/business"
import { auditService } from "@chatbotx.io/business/audit"
import {
  ChatbotXException,
  notFoundException,
} from "@chatbotx.io/business/errors"
import type { UserModel } from "@chatbotx.io/database/types"
import {
  decryptZaloProxyUrls,
  describeZaloProxy,
  encryptZaloProxyUrls,
  pickWorkingZaloProxy,
  readZaloProxyUrls,
  type ZaloPersonalAuthValue,
  type ZaloProxySummary,
  zaloActiveProxyIndex,
} from "@chatbotx.io/integration-zalo-personal"
import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { enqueueZaloPersonalQrLogin } from "@chatbotx.io/worker-config"
import { resolveConnectOwnerId } from "@/features/channel-connect/lib/resolve-connect-owner"
import { assertChannelCreatable } from "@/features/connections/lib/connect-flow"
import { integrations } from "@/integration"
import { logger } from "@/lib/log"
import { assertApiNotRateLimited } from "@/lib/rate-limit/api-rate-limit"
import type {
  ZaloPersonalAccountResource,
  ZaloPersonalHistorySyncResource,
  ZaloPersonalProxyTestOutcomeResource,
  ZaloPersonalProxyTestResource,
  ZaloPersonalQrLoginResource,
} from "../schema/resource"
import {
  runZaloProxyTest,
  type ZaloPersonalProxyTestOutcome,
} from "./zalo-proxy-tester"

type AccountRef = { workspaceId: string; id: string }

const HISTORY_CHANNEL = "zaloPersonal" as const

/**
 * Zalo's answers become typed errors the API and the UI can explain. The
 * session ones point the caller at a new QR scan.
 */
export const toZaloPersonalRequestError = (error: unknown): unknown => {
  if (!(error instanceof ChannelError)) {
    return error
  }
  switch (error.category) {
    case ChannelErrorCategory.AUTH_FAILED:
      return new ChatbotXException(
        "Zalo no longer accepts this account's login. Scan a new QR code (zaloPersonal.startQrLogin).",
        "zaloPersonalSessionExpired",
        409,
      )
    case ChannelErrorCategory.RATE_LIMITED:
      return new ChatbotXException(
        "Zalo is limiting this account. Wait a while before trying again.",
        "zaloPersonalRateLimited",
        429,
      )
    case ChannelErrorCategory.NETWORK_ERROR:
      return new ChatbotXException(
        "Could not reach Zalo. Try again shortly.",
        "zaloPersonalUnavailable",
        503,
      )
    default:
      return new ChatbotXException(
        `Zalo refused the request: ${error.message}`,
        "zaloPersonalRequestFailed",
        400,
      )
  }
}

const runZaloCall = async <T>(call: () => Promise<T>): Promise<T> => {
  try {
    return await call()
  } catch (error) {
    throw toZaloPersonalRequestError(error)
  }
}

type ProxyListItem = ZaloProxySummary & { active: boolean }

/** Host and port of each stored proxy; never a password. */
const summarizeProxies = async (
  row: Pick<
    ZaloPersonalAccountWithStatus,
    "id" | "zaloUserId" | "proxy" | "proxyActive"
  >,
): Promise<ProxyListItem[]> => {
  if (!row.proxy) {
    return []
  }
  try {
    const urls = await decryptZaloProxyUrls(
      row.zaloUserId,
      row.proxy as NonNullable<ZaloPersonalAuthValue["proxy"]>,
    )
    const active = zaloActiveProxyIndex(
      { proxyActive: row.proxyActive ?? undefined },
      urls.length,
    )
    return urls.map((url, index) => ({
      ...describeZaloProxy(url),
      active: index === active,
    }))
  } catch (error) {
    // A blob this server cannot read (another key): shown as no proxy, and
    // the listener's own decrypt failure surfaces the problem.
    logger.warn(
      { err: error, accountId: row.id },
      "Could not read a Zalo personal channel's proxy",
    )
    return []
  }
}

const toAccountResource = async (
  row: ZaloPersonalAccountWithStatus,
): Promise<ZaloPersonalAccountResource> => {
  const { proxy: _encrypted, proxyActive: _active, ...account } = row
  const proxies = await summarizeProxies(row)
  const inUse = proxies.find((item) => item.active)
  return {
    ...account,
    proxy: inUse
      ? { host: inUse.host, port: inUse.port, hasAuth: inUse.hasAuth }
      : null,
    proxies,
  }
}

/** The workspace's accounts, for the list in the UI and the public API. */
export async function listZaloPersonalAccounts(props: {
  workspaceId: string
}): Promise<ZaloPersonalAccountResource[]> {
  const rows = await integrationZaloPersonalService.listWithStatus(props)
  return await Promise.all(rows.map(toAccountResource))
}

export async function getZaloPersonalAccount(
  ref: AccountRef,
): Promise<ZaloPersonalAccountResource> {
  return await toAccountResource(
    await integrationZaloPersonalService.getWithStatus(ref),
  )
}

export const toQrLoginResource = (
  session: ZaloPersonalQrSession,
): ZaloPersonalQrLoginResource => ({
  id: session.id,
  status: session.status,
  qrImage: session.qrImage,
  qrExpiresAt: session.qrExpiresAt,
  scannedName: session.scannedName,
  inboxId: session.inboxId,
  accountId: session.integrationId,
  reconnected: session.reconnected,
  errorCode: session.errorCode,
})

/**
 * A workspace-token call acts as the workspace owner; a signed-in user goes
 * through the shared access + quota gate of every direct channel connect.
 */
const resolveActor = async (props: {
  workspaceId: string
  user: Pick<UserModel, "id" | "email"> | null
}): Promise<{ ownerId: string; actorUserId: string }> => {
  if (props.user) {
    const ownerId = await resolveConnectOwnerId({
      workspaceId: props.workspaceId,
      user: props.user,
    })
    return { ownerId, actorUserId: props.user.id }
  }
  const workspace = await workspaceService.findOrFail({
    where: { id: props.workspaceId },
  })
  return { ownerId: workspace.ownerId, actorUserId: workspace.ownerId }
}

/**
 * Starts a QR login: the worker produces the QR within a few seconds; poll
 * `getZaloPersonalQrLogin` for it. A new login replaces the workspace's
 * previous one.
 */
export async function startZaloPersonalQrLogin(props: {
  workspaceId: string
  user: Pick<UserModel, "id" | "email"> | null
  /** Re-scan of this account: the login goes through its own proxy. */
  accountId?: string | null
}): Promise<ZaloPersonalQrLoginResource> {
  const { actorUserId } = await resolveActor(props)
  await assertChannelCreatable(props.workspaceId, "zaloPersonal")
  if (props.accountId) {
    // Not found in this workspace: a 404, never another workspace's proxy.
    await integrationZaloPersonalService.findById({
      workspaceId: props.workspaceId,
      id: props.accountId,
    })
  }
  const session = await zaloPersonalQrSessionStore.create({
    workspaceId: props.workspaceId,
    userId: actorUserId,
    accountId: props.accountId ?? null,
  })
  await enqueueZaloPersonalQrLogin({
    sessionId: session.id,
    workspaceId: props.workspaceId,
  })
  return toQrLoginResource(session)
}

export async function getZaloPersonalQrLogin(props: {
  workspaceId: string
  id: string
}): Promise<ZaloPersonalQrLoginResource> {
  const session = await zaloPersonalQrSessionStore.get(props)
  if (!session) {
    throw new ChatbotXException(
      "QR login not found or expired",
      "notFound",
      404,
    )
  }
  return toQrLoginResource(session)
}

export async function cancelZaloPersonalQrLogin(props: {
  workspaceId: string
  id: string
}): Promise<ZaloPersonalQrLoginResource> {
  const session = await zaloPersonalQrSessionStore.get(props)
  if (!session) {
    throw new ChatbotXException(
      "QR login not found or expired",
      "notFound",
      404,
    )
  }
  await zaloPersonalQrSessionStore.requestCancel(session.id)
  const updated = await zaloPersonalQrSessionStore.update(session.id, {
    status: "cancelled",
  })
  return toQrLoginResource(updated ?? session)
}

const loadAuth = async (
  ref: AccountRef,
): Promise<{
  auth: ZaloPersonalAuthValue
  zaloUserId: string
  inboxId: string
}> => {
  const row = await integrationZaloPersonalService.findById(ref)
  return {
    auth: row.auth as ZaloPersonalAuthValue,
    zaloUserId: row.zaloUserId,
    inboxId: row.inboxId,
  }
}

/** The login of a connected account; a paused or stopped one is refused. */
const loadActiveAuth = async (
  ref: AccountRef,
): Promise<ZaloPersonalAuthValue> => {
  const row = await integrationZaloPersonalService.findActiveById(ref)
  return row.auth as ZaloPersonalAuthValue
}

/**
 * Picks the proxy a reconnect goes out through: the one in use when it
 * answers, else the next working one of the list, saved as the one in use
 * (the listener follows it). None working: `zaloPersonalProxyFailed`.
 */
const chooseWorkingProxy = async (
  ref: AccountRef,
  auth: ZaloPersonalAuthValue,
  resHeaders?: Headers,
): Promise<ZaloPersonalAuthValue> => {
  const urls = await readZaloProxyUrls(auth)
  if (urls.length === 0 || !auth.proxy) {
    return auth
  }
  // One test counted right before each one that runs: the walk stops at the
  // first working proxy, so the ones after it cost nothing.
  const found = await pickWorkingZaloProxy(
    urls,
    zaloActiveProxyIndex(auth, urls.length),
    async (url) => {
      await assertProxyTestsNotRateLimited(ref.workspaceId, 1, resHeaders)
      return await runZaloProxyTest(url)
    },
  )
  if (found.status === "allDead") {
    throw new ChatbotXException(
      "None of the channel's proxies works. Fix them with zaloPersonal.setProxy.",
      "zaloPersonalProxyFailed",
      400,
    )
  }
  if (found.status === "switched") {
    await integrationZaloPersonalService.switchActiveProxy({
      ...ref,
      proxy: auth.proxy,
      index: found.index,
    })
  }
  return { ...auth, proxyActive: found.index }
}

/**
 * Resumes an account that stopped (`needs_reauth`) with the login it already
 * has: finds a working proxy of its list (when it has proxies), checks the
 * login with Zalo through it, then makes the account active so the worker
 * listens again. A login Zalo refuses needs a new QR scan instead.
 */
export async function reconnectZaloPersonalAccount(
  ref: AccountRef & { resHeaders?: Headers },
) {
  const loaded = await loadAuth(ref)
  const { zaloUserId } = loaded
  const auth = await chooseWorkingProxy(ref, loaded.auth, ref.resHeaders)
  const verified = await runZaloCall(() =>
    integrations.zaloPersonal.runAction("verifySession", { auth }),
  )
  if (verified.zaloUserId !== zaloUserId) {
    throw new ChatbotXException(
      "The stored login belongs to another Zalo account. Scan a new QR code.",
      "zaloPersonalSessionExpired",
      409,
    )
  }
  await integrationZaloPersonalService.reactivate({
    workspaceId: ref.workspaceId,
    id: ref.id,
  })
  await auditService.record({
    action: "connect",
    detail: `reconnected the Zalo personal account (#${ref.id})`,
  })
  return await getZaloPersonalAccount({
    workspaceId: ref.workspaceId,
    id: ref.id,
  })
}

/**
 * Proxy tests per workspace per minute, each proxy counted: each one opens
 * sockets from the server. Room for a full list of 10 tested, then saved.
 */
const PROXY_TEST_LIMIT = 30
const PROXY_TEST_WINDOW_SECONDS = 60

const assertProxyTestsNotRateLimited = async (
  workspaceId: string,
  count: number,
  resHeaders?: Headers,
): Promise<void> => {
  for (let index = 0; index < count; index += 1) {
    await assertApiNotRateLimited({
      scope: "zalo-personal-proxy-test-rate-limit",
      key: workspaceId,
      limit: PROXY_TEST_LIMIT,
      windowSeconds: PROXY_TEST_WINDOW_SECONDS,
      resHeaders,
    })
  }
}

const toTestOutcome = (
  result: ZaloPersonalProxyTestOutcome,
): ZaloPersonalProxyTestOutcomeResource =>
  result.ok
    ? { ok: true, latencyMs: result.latencyMs, reason: null }
    : { ok: false, latencyMs: null, reason: result.reason }

const missingProxyListException = () =>
  new ChatbotXException("Give proxyUrls (or proxyUrl).", "businessError", 400)

/** `proxyUrls`, or the single `proxyUrl` as a list of one; `null` removes. */
const toProxyList = (props: {
  proxyUrls?: string[] | null
  proxyUrl?: string | null
}): string[] | null => {
  if (props.proxyUrls !== undefined) {
    return props.proxyUrls
  }
  if (props.proxyUrl === undefined) {
    throw missingProxyListException()
  }
  return props.proxyUrl === null ? null : [props.proxyUrl]
}

/**
 * Whether Zalo can be reached through each proxy, before they are saved.
 * The answer never repeats a URL. Shares one rate limit with `setProxy`.
 */
export async function testZaloPersonalProxy(props: {
  workspaceId: string
  proxyUrls?: string[]
  proxyUrl?: string
  resHeaders?: Headers
}): Promise<ZaloPersonalProxyTestResource> {
  const urls = toProxyList(props)
  if (urls === null) {
    throw missingProxyListException()
  }
  await assertProxyTestsNotRateLimited(
    props.workspaceId,
    urls.length,
    props.resHeaders,
  )
  const results = (
    await Promise.all(urls.map((url) => runZaloProxyTest(url)))
  ).map(toTestOutcome)
  const headline = results.find((item) => item.ok) ?? results[0]
  return {
    ok: headline?.ok ?? false,
    latencyMs: headline?.latencyMs ?? null,
    reason: headline?.reason ?? null,
    results,
  }
}

const proxyFailedException = (reason: string, line?: number) =>
  new ChatbotXException(
    `${line === undefined ? "The proxy" : `Proxy #${line}`} does not work (${reason}). Check it with zaloPersonal.testProxy.`,
    "zaloPersonalProxyFailed",
    400,
  )

/**
 * Tests a list before it is saved: a URL that is malformed or points inside
 * the server's network is never stored (the worker later connects to every
 * one of them); one that is merely down is kept as a spare. At least one
 * must answer. Returns the index of the first that does.
 */
const testProxyList = async (
  workspaceId: string,
  urls: string[],
  resHeaders?: Headers,
): Promise<number> => {
  await assertProxyTestsNotRateLimited(workspaceId, urls.length, resHeaders)
  const results = await Promise.all(urls.map((url) => runZaloProxyTest(url)))
  const refused = results.findIndex(
    (item) =>
      !item.ok && (item.reason === "invalidUrl" || item.reason === "blocked"),
  )
  const refusedResult = results[refused]
  if (refusedResult && !refusedResult.ok) {
    throw proxyFailedException(refusedResult.reason, refused + 1)
  }
  const working = results.findIndex((item) => item.ok)
  if (working < 0) {
    const first = results[0]
    throw proxyFailedException(
      first && !first.ok ? first.reason : "unreachable",
    )
  }
  return working
}

/**
 * Sets the channel's own proxy list (or removes it, with `null`): every Zalo
 * call of the account goes through the first working one, and the channel
 * moves to the next working one when it dies. The list is tested first,
 * then the stored login is checked with Zalo through the chosen proxy,
 * because Zalo may sign an account out when its address changes. A login
 * Zalo refuses is saved with the new proxies and the account waits for a QR
 * scan (which goes through the proxy): `zaloPersonalSessionExpired`.
 * Removing the proxies stops a running old message sync, which needs one.
 */
export async function setZaloPersonalProxy(
  props: AccountRef & {
    proxyUrls?: string[] | null
    proxyUrl?: string | null
    resHeaders?: Headers
  },
): Promise<ZaloPersonalAccountResource> {
  // The URLs hold passwords: only the encrypted blob leaves this function.
  const ref: AccountRef = { workspaceId: props.workspaceId, id: props.id }
  const urls = toProxyList(props)
  const row = await integrationZaloPersonalService.findById(ref)
  if (urls === null) {
    await integrationZaloPersonalService.setProxy({ ...ref, proxy: null })
    if (row.coexistEnabled) {
      await coexistService.disable({
        workspaceId: props.workspaceId,
        integrationId: props.id,
        channel: HISTORY_CHANNEL,
      })
    }
    await auditService.record({
      action: "update",
      detail: `removed the proxy of the Zalo personal account (#${props.id})`,
    })
    return await getZaloPersonalAccount(ref)
  }

  const proxyActive = await testProxyList(
    props.workspaceId,
    urls,
    props.resHeaders,
  )
  const proxy = await encryptZaloProxyUrls(row.zaloUserId, urls)
  const auth = { ...(row.auth as ZaloPersonalAuthValue), proxy, proxyActive }
  try {
    const verified = await integrations.zaloPersonal.runAction(
      "verifySession",
      { auth },
    )
    if (verified.zaloUserId !== row.zaloUserId) {
      throw new ChannelError(
        "The stored login belongs to another Zalo account",
        ChannelErrorCategory.AUTH_FAILED,
      )
    }
  } catch (error) {
    const mapped = toZaloPersonalRequestError(error)
    if (
      mapped instanceof ChatbotXException &&
      mapped.code === "zaloPersonalSessionExpired"
    ) {
      // Kept, so the QR re-scan goes out through the new proxy.
      await integrationZaloPersonalService.setProxy({
        ...ref,
        proxy,
        proxyActive,
      })
      await integrationZaloPersonalService.markSessionExpired(ref)
    }
    throw mapped
  }
  await integrationZaloPersonalService.setProxy({ ...ref, proxy, proxyActive })
  await auditService.record({
    action: "update",
    detail: `set the proxies of the Zalo personal account (#${props.id})`,
  })
  return await getZaloPersonalAccount(ref)
}

/**
 * How often the channel's proxies are tested again once all are dead, or
 * `null` to never retry. Takes effect from the next retry already due.
 */
export async function setZaloPersonalProxyRetry(
  props: AccountRef & {
    retryAfterMinutes: ZaloPersonalProxyRetryMinutes | null
  },
): Promise<ZaloPersonalAccountResource> {
  const ref: AccountRef = { workspaceId: props.workspaceId, id: props.id }
  await integrationZaloPersonalService.setProxyRetry({
    ...ref,
    minutes: props.retryAfterMinutes,
  })
  await auditService.record({
    action: "update",
    detail: `set the proxy retry of the Zalo personal account (#${props.id}) to ${props.retryAfterMinutes ?? "off"}`,
  })
  return await getZaloPersonalAccount(ref)
}

/** Disconnects an account and its inbox; its stored login is deleted. */
export async function disconnectZaloPersonalAccount(
  ref: AccountRef,
): Promise<void> {
  const workspace = await workspaceService.findById({ id: ref.workspaceId })
  await integrationZaloPersonalService.disconnect({
    workspaceId: ref.workspaceId,
    id: ref.id,
    ownerId: workspace.ownerId,
  })
  await auditService.record({
    action: "disconnect",
    detail: `disconnected the Zalo personal account (#${ref.id})`,
  })
}

export async function findZaloPersonalUser(
  props: AccountRef & { phoneNumber: string },
) {
  const auth = await loadActiveAuth(props)
  const user = await runZaloCall(() =>
    integrations.zaloPersonal.runAction("findUserByPhone", {
      auth,
      phoneNumber: props.phoneNumber,
    }),
  )
  return user
    ? {
        found: true,
        user: {
          userId: user.uid,
          displayName: user.displayName,
          avatar: user.avatar,
        },
      }
    : { found: false, user: null }
}

export async function sendZaloPersonalFriendRequest(
  props: AccountRef & { userId: string; message: string },
): Promise<void> {
  const auth = await loadActiveAuth(props)
  await runZaloCall(() =>
    integrations.zaloPersonal.runAction("sendFriendRequest", {
      auth,
      userId: props.userId,
      message: props.message,
    }),
  )
  logger.info(
    { workspaceId: props.workspaceId, accountId: props.id },
    "Zalo personal friend request sent",
  )
}

/** The worker's `currentStep` once the phone is sending messages. */
const RECEIVING_STEP = "phone_receiving"

const toHistoryPhase = (run: {
  status: string
  currentStep: string | null
}): NonNullable<ZaloPersonalHistorySyncResource["run"]>["phase"] => {
  if (run.status === "init") {
    return "waiting_listener"
  }
  if (run.status === "running") {
    return run.currentStep === RECEIVING_STEP ? "syncing" : "waiting_phone"
  }
  return "done"
}

/**
 * Whether old message sync is on for an account, and its newest run. Shared
 * by the public API and the builder.
 */
export async function getZaloPersonalHistorySync(
  ref: AccountRef,
): Promise<ZaloPersonalHistorySyncResource> {
  const scope = {
    workspaceId: ref.workspaceId,
    integrationId: ref.id,
    channel: HISTORY_CHANNEL,
  }
  const integration = await coexistService.findIntegrationForCoexist(scope)
  if (integration?.channel !== HISTORY_CHANNEL) {
    throw notFoundException("Zalo personal account not found")
  }
  const run = await coexistService.findLatestRun(scope)
  return {
    enabled: integration.coexistEnabled,
    aiReadsSyncedHistory: integration.coexistAiReadsSyncedHistory,
    run: run
      ? {
          id: run.id,
          status: run.status,
          phase: toHistoryPhase(run),
          startedAt: run.startedAt,
          finishedAt: run.finishedAt,
          chatsTotal: run.totalScan ?? 0,
          chatsDone: run.currentScan ?? 0,
          importedContactCount: run.importedContactCount,
          importedMessageCount: run.importedMessageCount,
          skippedCount: run.skippedCount,
          failedCount: run.failedCount,
          error: run.currentError,
        }
      : null,
  }
}

/**
 * Turns old message sync on (starting or reusing a run, which the account's
 * listener picks up within a minute) or off (stopping the live run).
 */
export async function setZaloPersonalHistorySync(
  props: AccountRef & { enabled: boolean; aiReadsSyncedHistory?: boolean },
): Promise<ZaloPersonalHistorySyncResource> {
  const scope = {
    workspaceId: props.workspaceId,
    integrationId: props.id,
    channel: HISTORY_CHANNEL,
  }
  if (props.enabled) {
    // Zalo refuses old message sync from foreign (data-centre) addresses:
    // the channel must go out through its own proxy first.
    const row = await integrationZaloPersonalService.findById(props)
    if (!(row.auth as ZaloPersonalAuthValue).proxy) {
      throw new ChatbotXException(
        "Old message sync needs the channel to use a proxy in Vietnam. Set one with zaloPersonal.setProxy first.",
        "zaloPersonalProxyRequired",
        409,
      )
    }
  }
  const result = props.enabled
    ? await coexistService.enable({
        ...scope,
        triggerSource: "manual",
        // Left out = keep the stored choice; `enable` only writes a boolean.
        aiReadsSyncedHistory: props.aiReadsSyncedHistory,
      })
    : await coexistService.disable(scope)
  if (!result.success) {
    if (result.reason === "contact_import_running") {
      throw new ChatbotXException(
        "This account's contacts are still importing and its old message sync follows by itself: wait for it.",
        "coexistContactImportRunning",
        409,
      )
    }
    throw notFoundException("Zalo personal account not found")
  }
  await auditService.record({
    action: "update",
    detail: `${props.enabled ? "started" : "stopped"} old message sync for the Zalo personal account (#${props.id})`,
  })
  return await getZaloPersonalHistorySync(props)
}
