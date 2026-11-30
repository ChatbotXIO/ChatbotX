import type {
  ExternalAgentConnectorErrorCode,
  ExternalAgentProvider,
} from "@chatbotx.io/database/partials"
import type { ExternalAgentConnectorModel } from "@chatbotx.io/database/types"
import type {
  Connector,
  MetaBusinessAgentErrorCode,
} from "@chatbotx.io/integration-meta-business-agent"
import { joinAppUrl } from "@chatbotx.io/utils/web-url"
import { enqueueExternalAgentConnectorCleanup } from "@chatbotx.io/worker-config"
import { ChatbotXException, conflictException } from "../errors"
import {
  EXTERNAL_AGENT_CONNECTOR_CONFLICT_CODE,
  EXTERNAL_AGENT_CONNECTOR_EXISTS_CODE,
  EXTERNAL_AGENT_CONNECTOR_INVALID_TRANSITION_CODE,
} from "../external-agent-connector/errors"
import {
  externalAgentConnectorService,
  type IssuedExternalAgentConnector,
  type RotatableExternalAgentConnector,
} from "../external-agent-connector/service"
import { logger } from "../logger"
import { isSsrfUnsafeUrlLiteral } from "../net/ssrf-guard"
import { resolveWorkspaceAppUrl } from "../platform/settings"
import { webshopService } from "../webshop/service"
import {
  isMetaBusinessAgentFailure,
  isMetaBusinessAgentFailureCode,
  META_BUSINESS_AGENT_ERROR_CODES,
  metaBusinessAgentNotSetUpException,
  metaBusinessAgentStoreEmptyException,
  metaBusinessAgentUnavailableException,
} from "./errors"
import type { MetaBusinessAgentGateway } from "./gateway"
import {
  findTarget,
  invalidateOverview,
  META_BUSINESS_AGENT_LOCKS,
  type MetaBusinessAgentRequest,
  requireTarget,
  runLocked,
  runLockedWrite,
  supportsStoreConnection,
} from "./runtime"
import { type StoreConnection, toStoreConnection } from "./schema"
import {
  buildStoreApiKeyConfig,
  buildStoreConnectorInput,
  isCompatibleStoreConnector,
  STORE_CONNECTOR_NAME,
  STORE_SMOKE_TEST_TOOL_NAME,
  STORE_TOOL_DEFINITIONS,
} from "./store-tools"
import type { MetaBusinessAgentTarget } from "./target"

const PROVIDER: ExternalAgentProvider = "metaBusinessAgent"

/** The connector row moved under this request: another attempt, a revoke or a delete won. */
const CONNECTOR_CONFLICT_CODES: ReadonlySet<string> = new Set([
  EXTERNAL_AGENT_CONNECTOR_CONFLICT_CODE,
  EXTERNAL_AGENT_CONNECTOR_EXISTS_CODE,
  EXTERNAL_AGENT_CONNECTOR_INVALID_TRANSITION_CODE,
])

/** Callers see the one declared `conflict`, never the connector service's own codes. */
const asStoreConnectionConflict = async <TResult>(
  fn: () => Promise<TResult>,
): Promise<TResult> => {
  try {
    return await fn()
  } catch (error) {
    if (
      error instanceof ChatbotXException &&
      CONNECTOR_CONFLICT_CODES.has(error.code)
    ) {
      throw conflictException(
        "The store connection changed while this request was running. Try again.",
        META_BUSINESS_AGENT_ERROR_CODES.conflict,
      )
    }
    throw error
  }
}

/** A failure of one connect step that ends the attempt as `failed` with a code the UI translates. */
class StoreConnectionFailure extends Error {
  readonly errorCode: ExternalAgentConnectorErrorCode

  constructor(errorCode: ExternalAgentConnectorErrorCode) {
    super(`Store connection failed: ${errorCode}`)
    this.name = "StoreConnectionFailure"
    this.errorCode = errorCode
  }
}

/** Problems with the business account, not the connector: reported as errors, not as a failed connection. */
const ACCOUNT_LEVEL_FAILURES: ReadonlySet<MetaBusinessAgentErrorCode> = new Set(
  ["termsRequired", "noAccess", "notOnboarded"],
)

/** Meta failures that say more than the step they happened in. */
const CONNECTOR_ERROR_CODE_BY_FAILURE: Partial<
  Record<MetaBusinessAgentErrorCode, ExternalAgentConnectorErrorCode>
> = {
  alreadyExists: "nameTaken",
  rateLimited: "providerUnavailable",
  unavailable: "providerUnavailable",
  invalidResponse: "providerUnavailable",
}

/** Runs one remote step; a Meta failure ends the attempt with the step's code. */
const inStep = async <TResult>(
  stepCode: ExternalAgentConnectorErrorCode,
  fn: () => Promise<TResult>,
): Promise<TResult> => {
  try {
    return await fn()
  } catch (error) {
    if (
      !isMetaBusinessAgentFailure(error) ||
      ACCOUNT_LEVEL_FAILURES.has(error.code)
    ) {
      throw error
    }
    throw new StoreConnectionFailure(
      CONNECTOR_ERROR_CODE_BY_FAILURE[error.code] ?? stepCode,
    )
  }
}

const connectorRef = (request: MetaBusinessAgentRequest) => ({
  workspaceId: request.workspaceId,
  inboxId: request.inboxId,
  provider: PROVIDER,
})

const isRotatable = (
  connector: ExternalAgentConnectorModel,
): connector is RotatableExternalAgentConnector =>
  connector.status !== "revoking"

const enqueueCleanup = async (
  connector: ExternalAgentConnectorModel,
): Promise<void> => {
  try {
    await enqueueExternalAgentConnectorCleanup({
      connectorId: connector.id,
      attemptRevision: connector.attemptRevision,
    })
  } catch (err) {
    logger.warn(
      { err, connectorId: connector.id },
      "Could not queue the external agent connector cleanup",
    )
  }
}

/**
 * The lazy cleanup trigger, shared by the connection read and the overview
 * load (the UI reads only the overview): a row stuck `pending` or `revoking`
 * past the stale window gets its cleanup queued again. The queue dedupes by
 * connector and attempt, so a job still queued makes this a no-op; one that
 * exhausted its attempts was removed, so a fresh job is accepted.
 */
export const enqueueCleanupIfOverdue = async (
  connector: ExternalAgentConnectorModel | null,
): Promise<void> => {
  if (connector && externalAgentConnectorService.isCleanupOverdue(connector)) {
    await enqueueCleanup(connector)
  }
}

/** The app URL Meta will call must be https on a host that is not localhost or a private IP literal. */
const resolveStoreBaseUrl = async (workspaceId: string): Promise<string> => {
  const appUrl = await resolveWorkspaceAppUrl({ workspaceId })
  // No DNS lookup: a failing resolver must not become a permanent "invalid URL";
  // the smoke test proves Meta can reach the host.
  if (new URL(appUrl).protocol !== "https:" || isSsrfUnsafeUrlLiteral(appUrl)) {
    throw new StoreConnectionFailure("invalidAppUrl")
  }
  return joinAppUrl(appUrl, "")
}

const adoptExistingConnector = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
  input: { baseUrl: string; token: string },
): Promise<Connector> => {
  const { gateway } = request
  const connectors = await gateway.listConnectors(target)
  const existing = connectors.find(
    (connector) => connector.name === STORE_CONNECTOR_NAME,
  )
  if (!existing) {
    throw new StoreConnectionFailure("nameTaken")
  }
  const tools = await gateway.listConnectorTools(target, existing.id)
  if (
    !isCompatibleStoreConnector({
      connector: existing,
      tools,
      baseUrl: input.baseUrl,
    })
  ) {
    throw new StoreConnectionFailure("nameTaken")
  }
  return await gateway.upsertConnectorApiKey(
    target,
    existing.id,
    buildStoreApiKeyConfig(input.token),
  )
}

/** Creates our connector, or takes over an identical one a crashed attempt left (409). */
const createOrAdoptConnector = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
  input: { baseUrl: string; token: string },
): Promise<Connector> => {
  try {
    return await request.gateway.createConnector(
      target,
      buildStoreConnectorInput(input),
    )
  } catch (error) {
    if (!isMetaBusinessAgentFailureCode(error, "alreadyExists")) {
      throw error
    }
    return await adoptExistingConnector(request, target, input)
  }
}

/** The id of the smoke-test tool, after creating whichever tools are missing. */
const ensureTools = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
  connectorId: string,
): Promise<string> => {
  const { gateway } = request
  const toolIdByName = new Map(
    (await gateway.listConnectorTools(target, connectorId)).map((tool) => [
      tool.name,
      tool.id,
    ]),
  )
  for (const definition of STORE_TOOL_DEFINITIONS) {
    if (!toolIdByName.has(definition.name)) {
      const created = await gateway.createConnectorTool(
        target,
        connectorId,
        definition,
      )
      toolIdByName.set(created.name, created.id)
    }
  }
  const smokeToolId = toolIdByName.get(STORE_SMOKE_TEST_TOOL_NAME)
  if (!smokeToolId) {
    throw new StoreConnectionFailure("toolSetupFailed")
  }
  return smokeToolId
}

/** The connector and tool the smoke test calls. */
type SmokeTestIds = { connectorId: string; toolId: string }

const runSmokeTest = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
  ids: SmokeTestIds,
): Promise<void> => {
  const run = await request.gateway.runConnectorTool(
    target,
    ids.connectorId,
    ids.toolId,
  )
  if (run.status !== "success") {
    throw new StoreConnectionFailure("smokeTestFailed")
  }
}

/**
 * Ends the attempt as `failed` with the failure's code. A business-account
 * problem is marked the same way but rethrown so the caller reports it as the
 * error it is; an error that is not ours to classify is rethrown untouched.
 */
const failAttempt = async (
  connector: ExternalAgentConnectorModel,
  error: unknown,
): Promise<StoreConnection> => {
  if (error instanceof StoreConnectionFailure) {
    logger.warn(
      { connectorId: connector.id, errorCode: error.errorCode },
      "Store connection attempt failed",
    )
    return toStoreConnection(
      await externalAgentConnectorService.markFailed(
        connector,
        error.errorCode,
      ),
    )
  }
  if (
    isMetaBusinessAgentFailure(error) &&
    ACCOUNT_LEVEL_FAILURES.has(error.code)
  ) {
    await externalAgentConnectorService.markFailed(
      connector,
      "providerRejected",
    )
  }
  throw error
}

/**
 * The remote steps of one attempt, each its own compare-and-set stage so a
 * crash or a lock expiry resumes cleanly: create/adopt the connector → record
 * its id → tools → `active` → smoke test → verified. The token authenticates
 * only once `active`, so the smoke test (Meta calls our route with it) runs
 * after that and a failure there moves the connector `active` → `failed`.
 */
const provision = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
  issued: IssuedExternalAgentConnector,
): Promise<StoreConnection> => {
  let connector = issued.connector
  try {
    const baseUrl = await resolveStoreBaseUrl(request.workspaceId)
    const remote = await inStep("providerRejected", () =>
      createOrAdoptConnector(request, target, { baseUrl, token: issued.token }),
    )
    connector = await externalAgentConnectorService.recordExternalConnectorId(
      connector,
      remote.id,
    )
    const toolId = await inStep("toolSetupFailed", () =>
      ensureTools(request, target, remote.id),
    )
    connector = await externalAgentConnectorService.markActive(connector)
    await inStep("smokeTestFailed", () =>
      runSmokeTest(request, target, { connectorId: remote.id, toolId }),
    )
    // Verified only now: a crash between `active` and here leaves the row
    // unverified, and the next connect runs the smoke test (`confirmActive`).
    connector = await externalAgentConnectorService.markVerified(connector)
    return toStoreConnection(connector)
  } catch (error) {
    return await failAttempt(connector, error)
  }
}

/**
 * The smoke test's ids when the remote connector is still there, ACTIVE, ours
 * by the same test as an adoption (base URL, key header, every tool's full
 * definition) and with every tool; `null` otherwise. Anything less sends the
 * connect down the plan §7.5(b) path (`replaceConnector`). A transient error is
 * not "gone".
 */
const findIntactSmokeTestIds = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
  connector: ExternalAgentConnectorModel,
): Promise<SmokeTestIds | null> => {
  if (!connector.externalConnectorId) {
    return null
  }
  try {
    const remote = await request.gateway.getConnector(
      target,
      connector.externalConnectorId,
    )
    const tools = await request.gateway.listConnectorTools(target, remote.id)
    const toolIdByName = new Map(tools.map((tool) => [tool.name, tool.id]))
    const isIntact =
      remote.connection_status.status === "ACTIVE" &&
      isCompatibleStoreConnector({
        connector: remote,
        tools,
        baseUrl: await resolveStoreBaseUrl(request.workspaceId),
      }) &&
      STORE_TOOL_DEFINITIONS.every((definition) =>
        toolIdByName.has(definition.name),
      )
    const toolId = toolIdByName.get(STORE_SMOKE_TEST_TOOL_NAME)
    return isIntact && toolId ? { connectorId: remote.id, toolId } : null
  } catch (error) {
    // An unusable app URL cannot be verified against: the new attempt reports it.
    if (error instanceof StoreConnectionFailure) {
      return null
    }
    if (isMetaBusinessAgentFailureCode(error, "notFound")) {
      return null
    }
    throw error
  }
}

/** The smoke test passed after the row's activation (a crash in between leaves it unverified). */
const isSmokeTested = (connector: ExternalAgentConnectorModel): boolean =>
  connector.lastVerifiedAt !== null &&
  (connector.connectedAt === null ||
    connector.lastVerifiedAt >= connector.connectedAt)

/**
 * Deletes the provider-side connector; a 404 counts as deleted, any other failure throws.
 * With no target (the channel was disconnected) there is no credential to reach Meta
 * with, so nothing is called: the connector stays on Meta's side but, once the row is
 * gone or `revoking`, its token no longer authenticates.
 */
const deleteRemoteConnector = async (
  request: Pick<MetaBusinessAgentRequest, "gateway">,
  target: MetaBusinessAgentTarget | null,
  connector: ExternalAgentConnectorModel,
): Promise<void> => {
  if (!(target && connector.externalConnectorId)) {
    return
  }
  try {
    await request.gateway.deleteConnector(target, connector.externalConnectorId)
  } catch (error) {
    if (!isMetaBusinessAgentFailureCode(error, "notFound")) {
      throw error
    }
  }
}

/**
 * Deletes the provider-side connector, then the row. A 404 counts as deleted;
 * any other provider error keeps the row `revoking` (its token is already dead)
 * and queues the cleanup job. Returns whether the row is gone.
 */
const finishRevoke = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget | null,
  connector: ExternalAgentConnectorModel,
): Promise<boolean> => {
  try {
    await deleteRemoteConnector(request, target, connector)
  } catch (error) {
    logger.warn(
      { err: error, connectorId: connector.id },
      "Deleting the Meta connector failed; the cleanup job will retry",
    )
    await enqueueCleanup(connector)
    return false
  }
  await externalAgentConnectorService.finishRevoke(connector)
  return true
}

/**
 * An intact `active` connector: a touch of `lastVerifiedAt`, after the smoke
 * test when the previous attempt died before it passed. A failing smoke test
 * moves the connector `active` → `failed`.
 */
const confirmActive = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
  connector: ExternalAgentConnectorModel,
  smokeTestIds: SmokeTestIds,
): Promise<StoreConnection> => {
  try {
    if (!isSmokeTested(connector)) {
      await inStep("smokeTestFailed", () =>
        runSmokeTest(request, target, smokeTestIds),
      )
    }
    return toStoreConnection(
      await externalAgentConnectorService.markVerified(connector),
    )
  } catch (error) {
    return await failAttempt(connector, error)
  }
}

/**
 * A new attempt over a row whose connector is not usable as it is. The remote
 * connector our row records is ours, so it is deleted first (404 = done): left
 * in place, its create would answer 409 and the strict adoption would refuse
 * the very connector we made (an app URL change, a changed tool). A connector
 * we hold no id for is unknown and only adopted when identical.
 */
const replaceConnector = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
  row: RotatableExternalAgentConnector,
): Promise<StoreConnection> => {
  await deleteRemoteConnector(request, target, row)
  return await provision(
    request,
    target,
    await externalAgentConnectorService.rotate(row),
  )
}

/** Decides where an attempt starts from the row's state (plan 7.5 steps 1a-1d). */
const connect = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
): Promise<StoreConnection> => {
  let row = await externalAgentConnectorService.getByInbox(
    connectorRef(request),
  )
  if (row?.status === "revoking") {
    if (!(await finishRevoke(request, target, row))) {
      throw metaBusinessAgentUnavailableException()
    }
    row = null
  }
  if (!row) {
    return await provision(
      request,
      target,
      await externalAgentConnectorService.issue({
        ...connectorRef(request),
        dataScopes: ["catalog"],
      }),
    )
  }
  if (row.status === "active") {
    const smokeTestIds = await findIntactSmokeTestIds(request, target, row)
    if (smokeTestIds) {
      return await confirmActive(request, target, row, smokeTestIds)
    }
  }
  if (!isRotatable(row)) {
    throw metaBusinessAgentUnavailableException()
  }
  return await replaceConnector(request, target, row)
}

/** A store with nothing to sell gives the agent nothing to read. */
const assertStoreHasProducts = async (workspaceId: string): Promise<void> => {
  const products = await webshopService.listProducts({
    workspaceId,
    page: 1,
    perPage: 1,
  })
  if (products.data.length === 0) {
    throw metaBusinessAgentStoreEmptyException()
  }
}

const connectStore = async (
  request: MetaBusinessAgentRequest,
): Promise<StoreConnection> => {
  const target = await requireTarget(request)
  if (!supportsStoreConnection(target)) {
    throw metaBusinessAgentNotSetUpException()
  }
  await assertStoreHasProducts(request.workspaceId)
  try {
    return await runLockedWrite(
      META_BUSINESS_AGENT_LOCKS.storeConnection(request.inboxId),
      "write",
      () => asStoreConnectionConflict(() => connect(request, target)),
    )
  } finally {
    await invalidateOverview(request.inboxId)
  }
}

/** DB only: no Meta call. A row nobody is working on any more gets its cleanup queued. */
const getStoreConnection = async (
  request: MetaBusinessAgentRequest,
): Promise<StoreConnection> => {
  await requireTarget(request)
  const row = await externalAgentConnectorService.getByInbox(
    connectorRef(request),
  )
  await enqueueCleanupIfOverdue(row)
  return toStoreConnection(row)
}

/**
 * The token dies at once (`revoking`); the provider connector and the row follow.
 * Works after the channel was disconnected too (no target): the row is then
 * removed locally, so a token can always be revoked.
 */
const disconnectStore = async (
  request: MetaBusinessAgentRequest,
): Promise<void> => {
  const target = await findTarget(request)
  try {
    await runLockedWrite(
      META_BUSINESS_AGENT_LOCKS.storeConnection(request.inboxId),
      "write",
      () =>
        asStoreConnectionConflict(async () => {
          const row = await externalAgentConnectorService.getByInbox(
            connectorRef(request),
          )
          if (!row) {
            return
          }
          const revoking =
            row.status === "revoking"
              ? row
              : await externalAgentConnectorService.beginRevoke(row)
          await finishRevoke(request, target, revoking)
        }),
    )
  } finally {
    await invalidateOverview(request.inboxId)
  }
}

type CleanupStoreConnectorRequest = {
  connectorId: string
  /** The attempt the job was queued for; a newer attempt owns the row. */
  attemptRevision: number
  gateway: MetaBusinessAgentGateway
}

/**
 * What the durable cleanup job does for a row that needs it, under the same lock
 * as connect/disconnect and re-reading the row first (the job may be stale):
 * - `revoking`: delete the remote connector (404 = done), then the row;
 * - a `pending` row abandoned mid-connect: delete the remote connector and mark
 *   the attempt `failed`, so the next connect starts clean (its token never
 *   authenticated, and the next attempt rotates it);
 * - anything else, a missing row or another attempt: nothing.
 * A provider error throws so the queue retries with backoff.
 */
const cleanupStoreConnector = async (
  request: CleanupStoreConnectorRequest,
): Promise<void> => {
  const initial = await externalAgentConnectorService.getById(
    request.connectorId,
  )
  // A Meta connector always belongs to an inbox; a workspace-level row is not ours.
  if (
    !initial?.inboxId ||
    initial.attemptRevision !== request.attemptRevision
  ) {
    return
  }
  const { inboxId } = initial
  const target = await findTarget({
    workspaceId: initial.workspaceId,
    inboxId,
  })
  try {
    await runLocked(
      META_BUSINESS_AGENT_LOCKS.storeConnection(inboxId),
      async () => {
        const row = await externalAgentConnectorService.getById(initial.id)
        if (!row || row.attemptRevision !== request.attemptRevision) {
          return
        }
        if (row.status === "revoking") {
          await deleteRemoteConnector(request, target, row)
          await externalAgentConnectorService.finishRevoke(row)
        } else if (externalAgentConnectorService.isStalePending(row)) {
          await deleteRemoteConnector(request, target, row)
          await externalAgentConnectorService.markFailed(
            row,
            "providerUnavailable",
          )
        }
      },
    )
  } catch (error) {
    // Another request moved or removed the row first: nothing left to clean.
    if (
      !(
        error instanceof ChatbotXException &&
        CONNECTOR_CONFLICT_CODES.has(error.code)
      )
    ) {
      throw error
    }
    logger.info(
      { connectorId: initial.id },
      "External agent connector cleanup skipped: the row changed",
    )
  } finally {
    await invalidateOverview(inboxId)
  }
}

export const metaBusinessAgentStoreConnectionOperations = {
  cleanupStoreConnector,
  getStoreConnection,
  connectStore,
  disconnectStore,
}
