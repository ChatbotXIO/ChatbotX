import {
  coexistService,
  integrationTiktokPersonalService,
  type TiktokPersonalAccountWithStatus,
  type TiktokPersonalQrSession,
  type TiktokPersonalVerifyCommand,
  type TiktokPersonalVerifyMethodKind,
  type TiktokPersonalVerifyState,
  tiktokPersonalQrSessionStore,
  workspaceService,
} from "@chatbotx.io/business"
import { auditService } from "@chatbotx.io/business/audit"
import {
  ChatbotXException,
  notFoundException,
} from "@chatbotx.io/business/errors"
import type { UserModel } from "@chatbotx.io/database/types"
import {
  decryptTiktokProxyUrls,
  describeTiktokProxy,
  encryptTiktokProxyUrls,
  encryptTiktokVerifyValue,
  pickWorkingTiktokProxy,
  readTiktokProxyUrls,
  type TiktokEncryptedProxies,
  type TiktokPersonalAuthValue,
  tiktokActiveProxyIndex,
  tiktokProxyLabel,
} from "@chatbotx.io/integration-tiktok-personal"
import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { enqueueTiktokPersonalQrLogin } from "@chatbotx.io/worker-config"
import type { z } from "zod"
import { resolveConnectOwnerId } from "@/features/channel-connect/lib/resolve-connect-owner"
import { assertChannelCreatable } from "@/features/connections/lib/connect-flow"
import { integrations } from "@/integration"
import { logger } from "@/lib/log"
import { assertApiNotRateLimited } from "@/lib/rate-limit/api-rate-limit"
import type { tiktokPersonalVerifyQrLoginActions } from "../schema/request"
import type {
  TiktokPersonalAccountResource,
  TiktokPersonalHistorySyncResource,
  TiktokPersonalProxyTestOutcomeResource,
  TiktokPersonalProxyTestResource,
  TiktokPersonalQrLoginResource,
} from "../schema/resource"
import {
  runTiktokProxyTest,
  type TiktokPersonalProxyTestOutcome,
} from "./tiktok-proxy-tester"

type AccountRef = { workspaceId: string; id: string }

/**
 * TikTok's answers become typed errors the API and the UI can explain. The
 * session one points the caller at a new QR scan.
 */
export const toTiktokPersonalRequestError = (error: unknown): unknown => {
  if (!(error instanceof ChannelError)) {
    return error
  }
  switch (error.category) {
    case ChannelErrorCategory.AUTH_FAILED:
      return new ChatbotXException(
        "TikTok no longer accepts this account's login. Scan a new QR code (tiktokPersonal.startQrLogin).",
        "tiktokPersonalSessionExpired",
        409,
      )
    case ChannelErrorCategory.NETWORK_ERROR:
      return new ChatbotXException(
        "Could not reach TikTok. Try again shortly.",
        "tiktokPersonalUnavailable",
        503,
      )
    default:
      return new ChatbotXException(
        `TikTok refused the request: ${error.message}`,
        "tiktokPersonalRequestFailed",
        400,
      )
  }
}

const runTiktokCall = async <T>(call: () => Promise<T>): Promise<T> => {
  try {
    return await call()
  } catch (error) {
    throw toTiktokPersonalRequestError(error)
  }
}

type ProxyListItem = TiktokPersonalAccountResource["proxies"][number]

/** Host and port of each stored proxy; never a password. */
const summarizeProxies = async (
  row: Pick<
    TiktokPersonalAccountWithStatus,
    "id" | "tiktokUserId" | "proxy" | "proxyActive"
  >,
): Promise<ProxyListItem[]> => {
  if (!row.proxy) {
    return []
  }
  try {
    const urls = await decryptTiktokProxyUrls(
      { tiktokUserId: row.tiktokUserId },
      row.proxy as TiktokEncryptedProxies,
    )
    const active = tiktokActiveProxyIndex(
      { proxyActive: row.proxyActive ?? undefined },
      urls.length,
    )
    return urls.map((url, index) => ({
      ...describeTiktokProxy(url),
      active: index === active,
    }))
  } catch (error) {
    // A blob this server cannot read (another key): shown as no proxy, and
    // the listener's own decrypt failure surfaces the problem.
    logger.warn(
      { err: error, accountId: row.id },
      "Could not read a TikTok personal channel's proxy",
    )
    return []
  }
}

const toAccountResource = async (
  row: TiktokPersonalAccountWithStatus,
): Promise<TiktokPersonalAccountResource> => {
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
export async function listTiktokPersonalAccounts(props: {
  workspaceId: string
}): Promise<TiktokPersonalAccountResource[]> {
  const rows = await integrationTiktokPersonalService.listWithStatus(props)
  return await Promise.all(rows.map(toAccountResource))
}

export async function getTiktokPersonalAccount(
  ref: AccountRef,
): Promise<TiktokPersonalAccountResource> {
  return await toAccountResource(
    await integrationTiktokPersonalService.getWithStatus(ref),
  )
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
      scope: "tiktok-personal-proxy-test-rate-limit",
      key: workspaceId,
      limit: PROXY_TEST_LIMIT,
      windowSeconds: PROXY_TEST_WINDOW_SECONDS,
      resHeaders,
    })
  }
}

const toTestOutcome = (
  result: TiktokPersonalProxyTestOutcome,
): TiktokPersonalProxyTestOutcomeResource =>
  result.ok
    ? { ok: true, latencyMs: result.latencyMs, reason: null }
    : { ok: false, latencyMs: null, reason: result.reason }

/**
 * Whether TikTok can be reached through each proxy, before they are used.
 * The answer never repeats a URL. Shares one rate limit with the calls that
 * save or use a list.
 */
export async function testTiktokPersonalProxy(props: {
  workspaceId: string
  proxyUrls: string[]
  resHeaders?: Headers
}): Promise<TiktokPersonalProxyTestResource> {
  await assertProxyTestsNotRateLimited(
    props.workspaceId,
    props.proxyUrls.length,
    props.resHeaders,
  )
  const results = (
    await Promise.all(props.proxyUrls.map((url) => runTiktokProxyTest(url)))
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
    `${line === undefined ? "The proxy" : `Proxy #${line}`} does not work (${reason}). Check it with tiktokPersonal.testProxy.`,
    "tiktokPersonalProxyFailed",
    400,
  )

/**
 * Tests a list before it is used: a URL that is malformed or points inside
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
  const results = await Promise.all(urls.map((url) => runTiktokProxyTest(url)))
  // Each proxy as host:port with its result: the builder and the worker
  // test from their own network, so one may pass what the other refuses.
  const tested = results.map((result, index) => ({
    index,
    proxy: tiktokProxyLabel(urls[index] ?? ""),
    ...result,
  }))
  const refused = results.findIndex(
    (item) =>
      !item.ok && (item.reason === "invalidUrl" || item.reason === "blocked"),
  )
  const refusedResult = results[refused]
  if (refusedResult && !refusedResult.ok) {
    logger.warn(
      { workspaceId, proxies: tested },
      "TikTok personal proxy list refused: a URL is invalid or not public",
    )
    throw proxyFailedException(refusedResult.reason, refused + 1)
  }
  const working = results.findIndex((item) => item.ok)
  logger.info(
    { workspaceId, proxies: tested, working: working < 0 ? null : working },
    "TikTok personal proxy list tested from the builder",
  )
  if (working < 0) {
    const first = results[0]
    throw proxyFailedException(
      first && !first.ok ? first.reason : "unreachable",
    )
  }
  return working
}

/**
 * Outside production a login may go out through the server's own address,
 * for testing from a developer's machine (a home network TikTok already
 * knows, so it does not ask to verify the owner). Production always needs
 * proxies.
 */
const allowsDirectTiktokLogin = (): boolean =>
  process.env.NODE_ENV !== "production"

const proxyRequiredException = () =>
  new ChatbotXException(
    "A TikTok personal account connects through proxies in the owner's country: give proxyUrls (test them with tiktokPersonal.testProxy).",
    "tiktokPersonalProxyRequired",
    400,
  )

export const toQrLoginResource = (
  session: TiktokPersonalQrSession,
): TiktokPersonalQrLoginResource => ({
  id: session.id,
  status: session.status,
  qrImage: session.qrImage,
  qrExpiresAt: session.qrExpiresAt,
  inboxId: session.inboxId,
  accountId: session.integrationId,
  reconnected: session.reconnected,
  errorCode: session.errorCode,
  verify: session.status === "verify" ? session.verify : null,
})

/**
 * A workspace-token call acts as the workspace owner; a signed-in user goes
 * through the shared access + quota gate of every direct channel connect.
 */
const resolveActorUserId = async (props: {
  workspaceId: string
  user: Pick<UserModel, "id" | "email"> | null
}): Promise<string> => {
  if (props.user) {
    await resolveConnectOwnerId({
      workspaceId: props.workspaceId,
      user: props.user,
    })
    return props.user.id
  }
  const workspace = await workspaceService.findOrFail({
    where: { id: props.workspaceId },
  })
  return workspace.ownerId
}

/**
 * Starts a QR login: the worker opens TikTok's QR page behind the first
 * working proxy and publishes the QR within seconds; poll
 * `getTiktokPersonalQrLogin` for it. A new login replaces the workspace's
 * previous one. Proxies are required: a login from the server's own
 * (foreign) address is held by TikTok for review and never completes. A
 * re-scan (`accountId`) may leave them out to use the account's own.
 */
export async function startTiktokPersonalQrLogin(props: {
  workspaceId: string
  user: Pick<UserModel, "id" | "email"> | null
  proxyUrls?: string[]
  accountId?: string | null
  resHeaders?: Headers
}): Promise<TiktokPersonalQrLoginResource> {
  const actorUserId = await resolveActorUserId(props)
  await assertChannelCreatable(props.workspaceId, "tiktokPersonal")
  // Not found in this workspace: a 404, never another workspace's proxies.
  const rescanned = props.accountId
    ? await integrationTiktokPersonalService.findById({
        workspaceId: props.workspaceId,
        id: props.accountId,
      })
    : null
  const proxyUrls = props.proxyUrls
  if (proxyUrls?.length) {
    await testProxyList(props.workspaceId, proxyUrls, props.resHeaders)
  } else if (
    !(
      (rescanned && (rescanned.auth as TiktokPersonalAuthValue).proxy) ||
      allowsDirectTiktokLogin()
    )
  ) {
    throw proxyRequiredException()
  }
  // The URLs hold passwords: only the blob encrypted for this login is kept.
  let stage: "create" | "enqueue" = "create"
  let session: TiktokPersonalQrSession
  try {
    session = await tiktokPersonalQrSessionStore.create({
      workspaceId: props.workspaceId,
      userId: actorUserId,
      ...(proxyUrls?.length
        ? {
            encryptProxy: (loginId: string) =>
              encryptTiktokProxyUrls({ qrLoginId: loginId }, proxyUrls),
          }
        : { rescanAccountId: rescanned?.id ?? null }),
    })
    stage = "enqueue"
    await enqueueTiktokPersonalQrLogin({
      sessionId: session.id,
      workspaceId: props.workspaceId,
    })
  } catch (error) {
    logger.error(
      { err: error, workspaceId: props.workspaceId, stage },
      "Could not start a TikTok personal QR login",
    )
    throw error
  }
  logger.info(
    {
      qrLoginId: session.id,
      workspaceId: props.workspaceId,
      proxyCount: proxyUrls?.length ?? 0,
      rescanAccountId: rescanned?.id ?? null,
      viaAccountProxies: !proxyUrls?.length && Boolean(rescanned),
    },
    "TikTok personal QR login queued",
  )
  return toQrLoginResource(session)
}

const qrLoginNotFound = () =>
  new ChatbotXException("QR login not found or expired", "notFound", 404)

export async function getTiktokPersonalQrLogin(props: {
  workspaceId: string
  id: string
}): Promise<TiktokPersonalQrLoginResource> {
  const session = await tiktokPersonalQrSessionStore.get(props)
  if (!session) {
    throw qrLoginNotFound()
  }
  return toQrLoginResource(session)
}

export async function cancelTiktokPersonalQrLogin(props: {
  workspaceId: string
  id: string
}): Promise<TiktokPersonalQrLoginResource> {
  const session = await tiktokPersonalQrSessionStore.get(props)
  if (!session) {
    throw qrLoginNotFound()
  }
  await tiktokPersonalQrSessionStore.requestCancel(session.id)
  const updated = await tiktokPersonalQrSessionStore.update(session.id, {
    status: "cancelled",
  })
  return toQrLoginResource(updated ?? session)
}

type TiktokPersonalVerifyAction = z.infer<
  typeof tiktokPersonalVerifyQrLoginActions
>

const verifyUnavailable = () =>
  new ChatbotXException(
    "The QR login is not waiting for this verification step",
    "tiktokPersonalQrVerifyUnavailable",
    409,
  )

/** Steps that need a method opened, and what that method must be. */
const needsStep = (
  verify: TiktokPersonalVerifyState,
  kinds: ReadonlySet<TiktokPersonalVerifyMethodKind>,
): boolean => verify.step !== null && kinds.has(verify.step.kind)

const CODE_KINDS: ReadonlySet<TiktokPersonalVerifyMethodKind> = new Set([
  "email",
  "sms",
])
const INPUT_KINDS: ReadonlySet<TiktokPersonalVerifyMethodKind> = new Set([
  "email",
  "sms",
  "password",
  "totp",
  "pin",
])
const ANY_KIND: ReadonlySet<TiktokPersonalVerifyMethodKind> = new Set([
  ...INPUT_KINDS,
  "other",
])

/** Whether the login's check can take this step now. */
const canTakeVerifyStep = (
  verify: TiktokPersonalVerifyState,
  input: { action: TiktokPersonalVerifyAction; method?: number },
): boolean => {
  if (verify.pending || verify.step?.accepted) {
    return false
  }
  switch (input.action) {
    case "choose":
      return verify.methods.some(
        (method) => method.index === input.method && method.kind !== "other",
      )
    case "submit":
      return needsStep(verify, INPUT_KINDS)
    case "resend":
      return needsStep(verify, CODE_KINDS)
    case "back":
      return needsStep(verify, ANY_KIND)
    default:
      return false
  }
}

/** The command the worker carries out; a submitted value goes encrypted. */
async function toVerifyCommand(
  sessionId: string,
  props: {
    action: TiktokPersonalVerifyAction
    method?: number
    value?: string
  },
): Promise<TiktokPersonalVerifyCommand> {
  if (props.action === "choose") {
    return { action: "choose", method: props.method ?? 0 }
  }
  if (props.action === "submit") {
    return {
      action: "submit",
      value: await encryptTiktokVerifyValue(sessionId, props.value ?? ""),
    }
  }
  return { action: props.action }
}

/**
 * One step of TikTok's identity check after the scan (`status: "verify"`):
 * open a method, submit the code or password, ask for a new code, or go
 * back. The worker driving the login carries it out; poll the login for
 * the outcome. The value is encrypted for the login and read once by the
 * worker: never stored with the login, logged or returned.
 */
export async function verifyTiktokPersonalQrLogin(props: {
  workspaceId: string
  id: string
  action: TiktokPersonalVerifyAction
  method?: number
  value?: string
}): Promise<TiktokPersonalQrLoginResource> {
  const session = await tiktokPersonalQrSessionStore.get(props)
  if (!session) {
    throw qrLoginNotFound()
  }
  if (
    !(
      session.status === "verify" &&
      session.verify &&
      canTakeVerifyStep(session.verify, props)
    )
  ) {
    throw verifyUnavailable()
  }
  const command = await toVerifyCommand(session.id, props)
  const updated = await tiktokPersonalQrSessionStore.sendVerifyCommand(
    session.id,
    command,
  )
  return toQrLoginResource(updated ?? session)
}

/**
 * Picks the proxy a reconnect goes out through: the one in use when it
 * answers, else the next working one of the list, saved as the one in use
 * (the listener follows it). None working: `tiktokPersonalProxyFailed`.
 */
const chooseWorkingProxy = async (
  ref: AccountRef,
  auth: TiktokPersonalAuthValue,
  resHeaders?: Headers,
): Promise<TiktokPersonalAuthValue> => {
  const urls = await readTiktokProxyUrls(auth)
  if (urls.length === 0 || !auth.proxy) {
    return auth
  }
  // One test counted right before each one that runs: the walk stops at the
  // first working proxy, so the ones after it cost nothing.
  const found = await pickWorkingTiktokProxy(
    urls,
    tiktokActiveProxyIndex(auth, urls.length),
    async (url) => {
      await assertProxyTestsNotRateLimited(ref.workspaceId, 1, resHeaders)
      return await runTiktokProxyTest(url)
    },
  )
  if (found.status === "allDead") {
    throw new ChatbotXException(
      "None of the channel's proxies works. Fix them with tiktokPersonal.setProxy.",
      "tiktokPersonalProxyFailed",
      400,
    )
  }
  if (found.status === "switched") {
    await integrationTiktokPersonalService.switchActiveProxy({
      ...ref,
      proxy: auth.proxy,
      index: found.index,
    })
  }
  return { ...auth, proxyActive: found.index }
}

/**
 * Resumes a stopped account with the login it already has: finds a working
 * proxy of its list, checks the login with TikTok through it, then makes the
 * account active again. A login TikTok refuses needs a new QR scan instead.
 */
export async function reconnectTiktokPersonalAccount(
  ref: AccountRef & { resHeaders?: Headers },
): Promise<TiktokPersonalAccountResource> {
  const accountRef: AccountRef = { workspaceId: ref.workspaceId, id: ref.id }
  const row = await integrationTiktokPersonalService.findById(accountRef)
  const auth = await chooseWorkingProxy(
    accountRef,
    row.auth as TiktokPersonalAuthValue,
    ref.resHeaders,
  )
  const verified = await runTiktokCall(() =>
    integrations.tiktokPersonal.runAction("verifySession", { auth }),
  )
  if (verified.tiktokUserId !== row.tiktokUserId) {
    throw new ChatbotXException(
      "The stored login belongs to another TikTok account. Scan a new QR code.",
      "tiktokPersonalSessionExpired",
      409,
    )
  }
  await integrationTiktokPersonalService.reactivate(accountRef)
  await auditService.record({
    action: "connect",
    detail: `reconnected the TikTok personal account (#${ref.id})`,
  })
  return await getTiktokPersonalAccount(accountRef)
}

/**
 * Sets the channel's own proxy list: every TikTok call of the account goes
 * through the first working one, and the channel moves to the next working
 * one when it dies. The list is tested first, then the stored login is
 * checked with TikTok through the chosen proxy, because TikTok may sign an
 * account out when its address changes. A login TikTok refuses is saved
 * with the new proxies and the account waits for a QR scan (which goes
 * through them): `tiktokPersonalSessionExpired`.
 */
export async function setTiktokPersonalProxy(
  props: AccountRef & { proxyUrls: string[]; resHeaders?: Headers },
): Promise<TiktokPersonalAccountResource> {
  // The URLs hold passwords: only the encrypted blob leaves this function.
  const ref: AccountRef = { workspaceId: props.workspaceId, id: props.id }
  const row = await integrationTiktokPersonalService.findById(ref)
  const proxyActive = await testProxyList(
    props.workspaceId,
    props.proxyUrls,
    props.resHeaders,
  )
  const proxy = await encryptTiktokProxyUrls(
    { tiktokUserId: row.tiktokUserId },
    props.proxyUrls,
  )
  const auth: TiktokPersonalAuthValue = {
    ...(row.auth as TiktokPersonalAuthValue),
    proxy,
    proxyActive,
  }
  try {
    const verified = await integrations.tiktokPersonal.runAction(
      "verifySession",
      { auth },
    )
    if (verified.tiktokUserId !== row.tiktokUserId) {
      throw new ChannelError(
        "The stored login belongs to another TikTok account",
        ChannelErrorCategory.AUTH_FAILED,
      )
    }
  } catch (error) {
    const mapped = toTiktokPersonalRequestError(error)
    if (
      mapped instanceof ChatbotXException &&
      mapped.code === "tiktokPersonalSessionExpired"
    ) {
      // Kept, so the QR re-scan goes out through the new proxies.
      await integrationTiktokPersonalService.setProxy({
        ...ref,
        proxy,
        proxyActive,
      })
      await integrationTiktokPersonalService.markSessionExpired(ref)
    }
    throw mapped
  }
  await integrationTiktokPersonalService.setProxy({
    ...ref,
    proxy,
    proxyActive,
  })
  await auditService.record({
    action: "update",
    detail: `set the proxies of the TikTok personal account (#${props.id})`,
  })
  return await getTiktokPersonalAccount(ref)
}

export async function disconnectTiktokPersonalAccount(
  ref: AccountRef,
): Promise<void> {
  const workspace = await workspaceService.findById({ id: ref.workspaceId })
  await integrationTiktokPersonalService.disconnect({
    workspaceId: ref.workspaceId,
    id: ref.id,
    ownerId: workspace.ownerId,
  })
  await auditService.record({
    action: "disconnect",
    detail: `disconnected the TikTok personal account (#${ref.id})`,
  })
}

const HISTORY_CHANNEL = "tiktokPersonal" as const

/** The worker's `currentStep` once it imports each chat's messages. */
const RECEIVING_STEP = "receiving_messages"

const toHistoryPhase = (run: {
  status: string
  currentStep: string | null
}): NonNullable<TiktokPersonalHistorySyncResource["run"]>["phase"] => {
  if (run.status === "init") {
    return "waiting_listener"
  }
  if (run.status === "running") {
    return run.currentStep === RECEIVING_STEP ? "syncing" : "listing"
  }
  return "done"
}

/**
 * Whether old message sync is on for an account, and its newest run. Shared
 * by the public API and the builder.
 */
export async function getTiktokPersonalHistorySync(
  ref: AccountRef,
): Promise<TiktokPersonalHistorySyncResource> {
  const scope = {
    workspaceId: ref.workspaceId,
    integrationId: ref.id,
    channel: HISTORY_CHANNEL,
  }
  const integration = await coexistService.findIntegrationForCoexist(scope)
  if (integration?.channel !== HISTORY_CHANNEL) {
    throw notFoundException("TikTok personal account not found")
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
export async function setTiktokPersonalHistorySync(
  props: AccountRef & { enabled: boolean; aiReadsSyncedHistory?: boolean },
): Promise<TiktokPersonalHistorySyncResource> {
  const scope = {
    workspaceId: props.workspaceId,
    integrationId: props.id,
    channel: HISTORY_CHANNEL,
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
    throw notFoundException("TikTok personal account not found")
  }
  await auditService.record({
    action: "update",
    detail: `${props.enabled ? "started" : "stopped"} old message sync for the TikTok personal account (#${props.id})`,
  })
  return await getTiktokPersonalHistorySync(props)
}
