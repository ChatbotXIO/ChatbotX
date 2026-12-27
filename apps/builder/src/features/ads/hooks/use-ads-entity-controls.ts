"use client"

import type {
  AttributedAdsRow,
  ReadyAdsAttributedAds,
} from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import {
  type EntityRecommendation,
  type EntityStatusResult,
  MAX_ENTITY_IDS,
} from "@chatbotx.io/business/ads-entity-management/schema"
import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { entityIdOf, rowSupports, switchStateOf } from "../lib/ads-entity-rows"
import { levelNounKey } from "../lib/ads-level-noun"
import { useAdsStageChange } from "./use-ads-stage-change"

type TargetStatus = "active" | "paused"

/** A row's last answer, when it came (epoch ms), and until when the network wants it left alone. */
export type AdsEntityRowResult = EntityStatusResult & {
  answeredAt: number
  waitUntil: number | null
}

const ADVICE_STALE_MS = 5 * 60 * 1000
const TICK_MS = 1000

/** Rows grouped by network, at most 50 ids per group (the API's bound). */
function chunksOf(
  rows: readonly AttributedAdsRow[],
  level: ReadyAdsAttributedAds["level"],
): { network: ContactActivityAdProvider; ids: string[] }[] {
  const byNetwork = new Map<ContactActivityAdProvider, string[]>()
  for (const row of rows) {
    const id = entityIdOf(row, level)
    if (row.network && id) {
      byNetwork.set(row.network, [...(byNetwork.get(row.network) ?? []), id])
    }
  }
  return [...byNetwork].flatMap(([network, ids]) =>
    Array.from({ length: Math.ceil(ids.length / MAX_ENTITY_IDS) }, (_, i) => ({
      network,
      ids: ids.slice(i * MAX_ENTITY_IDS, (i + 1) * MAX_ENTITY_IDS),
    })),
  )
}

/** One hidden advice item of one object, as a lookup key (ids of different networks can be equal). */
const dismissedKeyOf = (
  network: string,
  level: string,
  id: string,
  adviceKey: string,
) => `${network}:${level}:${id}:${adviceKey}`

/** Seconds left until `until`, or 0. */
const secondsLeft = (until: number | null, now: number): number =>
  until === null ? 0 : Math.max(0, Math.ceil((until - now) / 1000))

/**
 * The status switches, the selection of up to 50 rows, the confirmation
 * before turning on (off never asks), each row's last result with its 30 s
 * countdown, and the network's advice of the rows on the page. Switches exist
 * only for a member allowed to change ads (`canManage`) on a row whose network
 * this API can change at this level; advice shows only where the network sent
 * some. Results patch the rows at once; the report is then read again.
 */
export function useAdsEntityControls(input: {
  workspaceId: string
  report: ReadyAdsAttributedAds | null
  canManage: boolean
}) {
  const { workspaceId, report, canManage } = input
  const t = useTranslations()
  const queryClient = useQueryClient()
  const level = report?.level ?? "ad"
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [results, setResults] = useState<
    ReadonlyMap<string, AdsEntityRowResult>
  >(new Map())
  const [confirming, setConfirming] = useState<AttributedAdsRow[] | null>(null)
  const [now, setNow] = useState(() => Date.now())

  // The selection and the answers belong to one level's rows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on a level change only
  useEffect(() => {
    setSelected(new Set())
    setResults(new Map())
  }, [level])

  const waiting = [...results.values()].some(
    (result) => secondsLeft(result.waitUntil, now) > 0,
  )
  useEffect(() => {
    if (!waiting) {
      return
    }
    const timer = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(timer)
  }, [waiting])

  const canSwitch = (row: AttributedAdsRow): boolean =>
    canManage &&
    report !== null &&
    rowSupports(report, row, "updateEntityStatus") &&
    switchStateOf(row.networkData?.configuredStatus ?? null) !== null

  const mutation = useMutation(
    orpc.adsAPI.updateEntityStatus.mutationOptions({
      onError: () => toast.error(t("ads.entity.status.failed")),
    }),
  )

  const { stageCode } = useAdsStageChange()
  /** The refused answer with the code staging ended with: `approvalRequired` when the change is now waiting for approval, else why it is not. */
  const stagedAnswer = async (
    request: Parameters<typeof mutation.mutateAsync>[0],
    refused: Awaited<ReturnType<typeof mutation.mutateAsync>>,
  ) => {
    const {
      workspaceId: stagedWorkspaceId,
      confirmSpend: _confirm,
      ...input
    } = request
    const staged = await stageCode(stagedWorkspaceId, {
      operation: "updateEntityStatus",
      input,
    })
    // Turning on needs no preview token, so staging never answers `previewRequired` for it.
    const code = staged === "previewRequired" ? "providerUnavailable" : staged
    return {
      results: refused.results.map((result) => ({ ...result, code })),
    }
  }

  const send = async (rows: AttributedAdsRow[], status: TargetStatus) => {
    const keyOf = new Map(
      rows.map((row) => [`${row.network}:${entityIdOf(row, level)}`, row.key]),
    )
    try {
      for (const chunk of chunksOf(rows, level)) {
        const request = {
          workspaceId,
          network: chunk.network,
          level,
          ids: chunk.ids,
          status,
          // Turning on is asked first (the confirmation dialog): that is the person's confirmation of the spend warning.
          ...(status === "active" ? { confirmSpend: true } : {}),
        }
        const refused = await mutation.mutateAsync(request)
        // Turning on that the workspace requires approval for is refused whole: it is sent for approval with the same input.
        const answer = refused.results.some(
          (result) => result.code === "approvalRequired",
        )
          ? await stagedAnswer(request, refused)
          : refused
        const at = Date.now()
        setNow(at)
        setResults((current) => {
          const next = new Map(current)
          for (const result of answer.results) {
            const key = keyOf.get(`${chunk.network}:${result.id}`)
            if (key) {
              next.set(key, {
                ...result,
                answeredAt: at,
                waitUntil:
                  result.retryAfterSeconds === undefined
                    ? null
                    : at + result.retryAfterSeconds * 1000,
              })
            }
          }
          return next
        })
      }
      setSelected(new Set())
    } finally {
      // The report shows the networks' statuses as they are now (TanStack invariant 21).
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: orpc.adsAPI.getAttributedAds.key(),
        }),
        // The change history lists this switch too.
        queryClient.invalidateQueries({
          queryKey: orpc.adsAPI.listChanges.key(),
        }),
      ])
    }
  }

  /** Off goes at once; on asks first (it may start spending). */
  const requestStatus = (rows: AttributedAdsRow[], status: TargetStatus) => {
    const targets = rows.filter(canSwitch)
    if (targets.length === 0) {
      return
    }
    if (status === "active") {
      setConfirming(targets)
      return
    }
    send(targets, status).catch(() => undefined)
  }

  const adviceRows = useMemo(
    () =>
      report
        ? report.rows.filter((row) =>
            rowSupports(report, row, "getEntityRecommendations"),
          )
        : [],
    [report],
  )
  const adviceChunks = chunksOf(adviceRows, level)
  const adviceQueries = useQueries({
    queries: adviceChunks.map((chunk) =>
      orpc.adsAPI.getEntityRecommendations.queryOptions({
        input: { workspaceId, network: chunk.network, level, ids: chunk.ids },
        staleTime: ADVICE_STALE_MS,
      }),
    ),
  })
  // Ids of different networks can be equal: advice is kept by the network of the query that answered.
  const advice = new Map<string, EntityRecommendation[]>()
  for (const [index, query] of adviceQueries.entries()) {
    const network = adviceChunks[index]?.network
    for (const result of query.data?.results ?? []) {
      advice.set(`${network}:${result.id}`, result.recommendations)
    }
  }

  // Advice the workspace hid (our own hide, nothing is sent to the network).
  const dismissedQuery = useQuery(
    orpc.adsAPI.listDismissedAdvice.queryOptions({
      input: { workspaceId },
      enabled: adviceRows.length > 0,
    }),
  )
  const dismissedKeys = new Set(
    dismissedQuery.data?.dismissed.map((entry) =>
      dismissedKeyOf(entry.network, entry.level, entry.id, entry.adviceKey),
    ),
  )
  const refreshDismissed = () =>
    queryClient.invalidateQueries({
      queryKey: orpc.adsAPI.listDismissedAdvice.key(),
    })
  const hideMutation = useMutation(
    orpc.adsAPI.dismissAdvice.mutationOptions({
      onSettled: refreshDismissed,
      onError: () => toast.error(t("ads.entity.advice.hideFailed")),
    }),
  )
  const restoreMutation = useMutation(
    orpc.adsAPI.restoreAdvice.mutationOptions({
      onSettled: refreshDismissed,
      onError: () => toast.error(t("ads.entity.advice.hideFailed")),
    }),
  )
  const isHidden = (row: AttributedAdsRow, item: EntityRecommendation) => {
    const id = entityIdOf(row, level)
    return (
      row.network !== null &&
      id !== null &&
      item.type !== null &&
      dismissedKeys.has(dismissedKeyOf(row.network, level, id, item.type))
    )
  }
  const adviceTarget = (row: AttributedAdsRow, adviceKey: string) => {
    const id = entityIdOf(row, level)
    return row.network && id
      ? { workspaceId, network: row.network, level, id, adviceKey }
      : null
  }

  // When each network's statuses in the report were read (epoch ms).
  const networkReadAt = new Map(
    report?.networkCoverage.flatMap((entry) =>
      entry.dataAsOf ? [[entry.network, Date.parse(entry.dataAsOf)]] : [],
    ) ?? [],
  )
  /** The row's answer, while no report read after it has come in. */
  const answerNewerThanReport = (row: AttributedAdsRow) => {
    const answer = results.get(row.key)
    const readAt = row.network ? networkReadAt.get(row.network) : undefined
    return answer && (readAt === undefined || readAt <= answer.answeredAt)
      ? answer
      : undefined
  }

  const rowsByKey = new Map(report?.rows.map((row) => [row.key, row]) ?? [])
  const selectedRows = [...selected].flatMap((key) => {
    const row = rowsByKey.get(key)
    return row ? [row] : []
  })

  return {
    workspaceId,
    level,
    canSwitch,
    isPending: mutation.isPending,
    /** The switch as the network last showed it: the row's answer until a report read after it arrives, then the report's. */
    isOn: (row: AttributedAdsRow): boolean => {
      const answer = answerNewerThanReport(row)?.configuredStatus
      return (
        switchStateOf(answer ?? row.networkData?.configuredStatus ?? null) ??
        false
      )
    },
    resultOf: (row: AttributedAdsRow) => results.get(row.key),
    secondsToWait: (row: AttributedAdsRow): number =>
      secondsLeft(results.get(row.key)?.waitUntil ?? null, now),
    /** The advice the workspace has not hidden. */
    adviceOf: (row: AttributedAdsRow): EntityRecommendation[] => {
      const id = entityIdOf(row, level)
      const all = id === null ? [] : (advice.get(`${row.network}:${id}`) ?? [])
      return all.filter((item) => !isHidden(row, item))
    },
    /** The advice the workspace hid, kept to be shown again. */
    hiddenAdviceOf: (row: AttributedAdsRow): EntityRecommendation[] => {
      const id = entityIdOf(row, level)
      const all = id === null ? [] : (advice.get(`${row.network}:${id}`) ?? [])
      return all.filter((item) => isHidden(row, item))
    },
    /** Hiding and showing advice again is for a member allowed to change ads. */
    canHideAdvice: canManage,
    hideAdvice: (row: AttributedAdsRow, adviceKey: string) => {
      const target = adviceTarget(row, adviceKey)
      if (target) {
        hideMutation.mutate(target)
      }
    },
    restoreAdvice: (row: AttributedAdsRow, adviceKey: string) => {
      const target = adviceTarget(row, adviceKey)
      if (target) {
        restoreMutation.mutate(target)
      }
    },
    isSelected: (row: AttributedAdsRow) => selected.has(row.key),
    /** False when 50 rows are chosen already: no 51st. */
    canSelectMore: selected.size < MAX_ENTITY_IDS,
    toggleSelected: (row: AttributedAdsRow) =>
      setSelected((current) => {
        const next = new Set(current)
        if (next.has(row.key)) {
          next.delete(row.key)
        } else if (next.size < MAX_ENTITY_IDS && canSwitch(row)) {
          next.add(row.key)
        }
        return next
      }),
    /** Selects (or unselects) the rows that can switch; at most 50 are chosen, the first ones. */
    setRowsSelected: (rows: readonly AttributedAdsRow[], on: boolean) =>
      setSelected((current) => {
        const next = new Set(current)
        for (const row of rows.filter(canSwitch)) {
          if (!on) {
            next.delete(row.key)
          } else if (next.size < MAX_ENTITY_IDS) {
            next.add(row.key)
          }
        }
        return next
      }),
    clearSelection: () => setSelected(new Set()),
    selectedRows,
    requestStatus,
    confirming,
    /** The word for the rows being confirmed (one level; Google's ad sets are ad groups). */
    confirmNounKey: levelNounKey(
      level,
      confirming?.every((row) => row.network === "google") ? "google" : null,
    ),
    confirmTurnOn: async () => {
      const rows = confirming
      setConfirming(null)
      if (rows) {
        await send(rows, "active").catch(() => undefined)
      }
    },
    cancelTurnOn: () => setConfirming(null),
  }
}

export type AdsEntityControls = ReturnType<typeof useAdsEntityControls>
