import { withCache } from "@chatbotx.io/redis"
import { externalAgentConnectorService } from "../external-agent-connector/service"
import { logger } from "../logger"
import { type Audience, toAudience } from "./audience"
import { toBehaviour } from "./behaviour"
import { isManaged } from "./connectors"
import { MAX_TEST_NUMBERS } from "./constants"
import { toWebsite } from "./knowledge-sources"
import { getNoReplySeen, type NoReplySeen } from "./no-reply-seen"
import {
  META_BUSINESS_AGENT_LOCKS,
  type MetaBusinessAgentRequest,
  overviewCacheOptions,
  peekCache,
  requireTarget,
  runLocked,
  setupSummaryCacheKey,
} from "./runtime"
import { readSettings } from "./status"
import type { MetaBusinessAgentTarget } from "./target"

type ReadySection<TData> = TData & { state: "ready" }
type UnavailableSection = { state: "unavailable" }
/** One optional part of the setup; a part whose Meta call failed is `unavailable` and the others still answer. */
export type SetupSection<TData> = ReadySection<TData> | UnavailableSection

export type SetupSummary = {
  audience: SetupSection<{ audience: Audience }>
  testNumbers: SetupSection<{ count: number; max: number }>
  behaviour: SetupSection<{
    releaseAfterHandoff: boolean
    followUp: "on" | "off"
    neverSayCount: number
  }>
  websites: SetupSection<{
    total: number
    reading: number
    /** Crawls Meta has run for over an hour (`stillReading`). */
    stillReading: number
    ready: number
    failed: number
  }>
  files: SetupSection<{ count: number }>
  connections: SetupSection<{ count: number; withProblems: number }>
  /** "No reply seen" watches of test-only mode; stored data, so it needs no Meta call. */
  noReplySeen: SetupSection<NoReplySeen>
  checkedAt: Date
}

const UNAVAILABLE: UnavailableSection = { state: "unavailable" }

type Settled<TValue> = PromiseSettledResult<TValue>

/** The value of a settled call, `null` (logged) when it failed. */
const valueOrNull = <TValue>(
  result: Settled<TValue>,
  section: string,
  inboxId: string,
): TValue | null => {
  if (result.status === "fulfilled") {
    return result.value
  }
  logger.warn(
    { err: result.reason, inboxId, section },
    "A Meta Business Agent setup summary section is unavailable",
  )
  return null
}

const ready = <TData extends object>(
  data: TData | null | undefined,
): SetupSection<TData> => (data ? { ...data, state: "ready" } : UNAVAILABLE)

const summariseBehaviour = (settings: Parameters<typeof toBehaviour>[0]) => {
  const behaviour = toBehaviour(settings)
  return {
    releaseAfterHandoff: behaviour.releaseAfterHandoff,
    followUp: behaviour.followUp.state,
    neverSayCount: behaviour.neverSayPhrases.length,
  }
}

/**
 * Meta's lists for the optional setup, read in parallel and settled one by one:
 * a failing call makes only its own section `unavailable`, so a new endpoint can
 * never break the page (the overview itself is loaded separately).
 */
const loadSetupSummary = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
): Promise<SetupSummary> => {
  const { gateway, inboxId } = request
  const [settings, allowlist, websites, files, connectors, store, noReply] =
    await Promise.allSettled([
      readSettings(request, target),
      gateway.listAllowlist(target),
      gateway.listWebsites(target),
      gateway.listFiles(target),
      gateway.listConnectors(target),
      externalAgentConnectorService.getByInbox({
        workspaceId: request.workspaceId,
        inboxId,
        provider: "metaBusinessAgent",
      }),
      getNoReplySeen(request),
    ])
  const settingsValue = valueOrNull(settings, "settings", inboxId)
  const now = new Date()
  const websiteRows = valueOrNull(websites, "websites", inboxId)?.map(
    (website) => toWebsite(website, now),
  )
  const storeRow = valueOrNull(store, "store", inboxId) ?? null
  const customConnectors = valueOrNull(
    connectors,
    "connectors",
    inboxId,
  )?.filter((connector) => !isManaged(storeRow, connector))
  const behaviour = settingsValue ? summariseBehaviour(settingsValue) : null
  const allowlistValue = valueOrNull(allowlist, "allowlist", inboxId)
  const filesValue = valueOrNull(files, "files", inboxId)
  return {
    audience: ready(settingsValue && { audience: toAudience(settingsValue) }),
    testNumbers: ready(
      allowlistValue && { count: allowlistValue.length, max: MAX_TEST_NUMBERS },
    ),
    behaviour: ready(behaviour),
    websites: ready(
      websiteRows && {
        total: websiteRows.length,
        reading: websiteRows.filter((site) => site.status === "reading").length,
        stillReading: websiteRows.filter(
          (site) => site.status === "stillReading",
        ).length,
        ready: websiteRows.filter((site) => site.status === "ready").length,
        failed: websiteRows.filter((site) => site.status === "failed").length,
      },
    ),
    files: ready(filesValue && { count: filesValue.length }),
    connections: ready(
      customConnectors && {
        count: customConnectors.length,
        withProblems: customConnectors.filter(
          (connector) => connector.connection_status.status !== "ACTIVE",
        ).length,
      },
    ),
    noReplySeen: ready(valueOrNull(noReply, "noReplySeen", inboxId)),
    checkedAt: now,
  }
}

/**
 * The optional-setup summary, cached for 30 s under the number's tag (a write
 * drops it). It loads under the overview-load lock, the one `invalidateOverview`
 * takes, so a load that read Meta before a write cannot store its stale answer
 * after the invalidation.
 */
const getSetupSummary = async (
  request: MetaBusinessAgentRequest,
): Promise<SetupSummary> => {
  const target = await requireTarget(request)
  const options = overviewCacheOptions(request.inboxId)
  const key = setupSummaryCacheKey(request.inboxId)
  const cached = await peekCache<SetupSummary>(key, options)
  if (cached) {
    return cached
  }
  return await runLocked(
    META_BUSINESS_AGENT_LOCKS.overviewLoad(request.inboxId),
    () => withCache(key, () => loadSetupSummary(request, target), options),
  )
}

export const metaBusinessAgentSetupSummaryOperations = { getSetupSummary }
