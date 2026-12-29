import { db } from "@chatbotx.io/database/client"
import {
  adsLeadRecoveryRepository,
  adsLeadRolloutRepository,
} from "@chatbotx.io/database/repositories/ads-lead"
import { createId } from "@chatbotx.io/utils"
import { facebookLeadAdsLeadService } from "../facebook-lead-ads-automation/service"
import { messengerIntegrationService } from "../integration-messenger/service"
import { logger } from "../logger"
import { webhookRouteService } from "../webhook-route/service"
import { isAdsLeadsDisabled } from "./env"
import { adsLeadException } from "./errors"
import { bringReceiptForward } from "./ingress"
import { buildLeadRoute, leadReceiptScopeMismatch } from "./receipt-scope"

/** The network's own lead retention: recovery of a form that was never covered starts this far back. */
const FIRST_LOOKBACK_DAYS = 90
/** Re-read at the start of every window: a lead is visible to the network a little after its time. */
const OVERLAP_MINUTES = 15
const FIRST_WINDOW_HOURS = 24
const MIN_WINDOW_SECONDS = 60
const COOLDOWN_SECONDS = 60
const MS_PER_MINUTE = 60_000
const MS_PER_SECOND = 1000
const MS_PER_HOUR = 3_600_000
const MS_PER_DAY = 86_400_000

/** What recovery needs from a network's forms; the app that owns the Graph client supplies it. */
export type LeadFormReader = {
  listFormIds(after?: string): Promise<{ formIds: string[]; after?: string }>
  listLeadIds(input: {
    formId: string
    from: Date
    to: Date
    after?: string
  }): Promise<{ leadIds: string[]; after?: string }>
}

export type RecoveryTotals = {
  pagesChecked: number
  formsChecked: number
  leadsFound: number
  receiptsStored: number
  complete: boolean
}

const emptyTotals = (): RecoveryTotals => ({
  pagesChecked: 0,
  formsChecked: 0,
  leadsFound: 0,
  receiptsStored: 0,
  complete: true,
})

/** A plain category of a failure, never its message (it may carry personal data). */
const failureCategory = (error: unknown): string => {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined
  return typeof code === "string" || typeof code === "number"
    ? `graph:${code}`
    : "unexpected"
}

type Page = {
  workspaceId: string
  integrationId: string
  pageId: string
  auth: unknown
  reader: LeadFormReader
}

/** Every form id of the Page, archived ones included, by cursor and without a cap. */
const listAllFormIds = async (reader: LeadFormReader): Promise<string[]> => {
  const formIds: string[] = []
  let after: string | undefined
  do {
    const page = await reader.listFormIds(after)
    formIds.push(...page.formIds)
    after = page.after
  } while (after)
  return formIds
}

/** Stops the whole run: the engine went off (admission refused) or the time is up. */
class StopRecovery extends Error {}

/**
 * Reads one window of a form and stores a receipt for every lead in it. Returns false when the
 * time ran out before the window was complete. Throws StopRecovery when a receipt was refused
 * by admission (the engine is not on), so the watermark never passes a lead that was not stored.
 */
const readWindow = async (input: {
  page: Page
  formId: string
  scope: Parameters<typeof buildLeadRoute>[0]["receiptScope"]
  from: Date
  to: Date
  deadline: number
  now: () => number
  totals: RecoveryTotals
  renew: () => Promise<boolean>
}): Promise<boolean> => {
  let after: string | undefined
  do {
    if (input.now() >= input.deadline) {
      return false
    }
    if (!(await input.renew())) {
      throw new StopRecovery()
    }
    const found = await input.page.reader.listLeadIds({
      formId: input.formId,
      from: input.from,
      to: input.to,
      after,
    })
    for (const leadgenId of found.leadIds) {
      input.totals.leadsFound++
      const { stored, receiptId } =
        await facebookLeadAdsLeadService.acceptReceipt({
          workspaceId: input.page.workspaceId,
          leadgenId,
          formId: input.formId,
          route: buildLeadRoute({
            integrationType: "messenger",
            integrationIdentifier: input.page.pageId,
            formId: input.formId,
            receiptScope: input.scope,
          }),
          state: "received",
          onlyInReceiptsMode: true,
          recovered: true,
        })
      if (!stored) {
        throw new StopRecovery()
      }
      if (receiptId) {
        input.totals.receiptsStored++
        await bringReceiptForward(receiptId, input.page.workspaceId)
      }
    }
    after = found.after
  } while (after)
  return true
}

/**
 * Catches up one Page under its CURRENT binding: every form (archived included) is read window by
 * window from its coverage watermark, a normal receipt is stored for each lead (which also
 * supersedes a quarantined row of the same lead), and the watermark moves only after every lead
 * of a window was stored. A window that cannot finish in time is halved for the next run.
 */
export const recoverPage = async (
  page: Page,
  options: { deadline: number; now?: () => number },
): Promise<RecoveryTotals> => {
  const now = options.now ?? Date.now
  const totals = emptyTotals()
  const key = {
    workspaceId: page.workspaceId,
    network: "meta",
    pageId: page.pageId,
  }
  await adsLeadRecoveryRepository.touchPage(key)
  const binding = await webhookRouteService.resolveBinding({
    workspaceId: page.workspaceId,
    integrationId: page.integrationId,
    auth: page.auth,
  })
  if (!binding || binding.pageAppId === null) {
    // Nothing proves which app the Page belongs to: never guessed.
    await adsLeadRecoveryRepository.recordPageFailure({
      ...key,
      failure: binding ? "unverifiable" : "disconnected",
    })
    return totals
  }
  const scope = {
    workspaceId: binding.workspaceId,
    integrationId: binding.integrationId,
    ownerUserId: binding.workspaceOwnerId,
    appId: binding.pageAppId,
    routeFamily: "recovery",
    stampedAt: new Date(now()).toISOString(),
  }
  if (leadReceiptScopeMismatch(scope, binding)) {
    await adsLeadRecoveryRepository.recordPageFailure({
      ...key,
      failure: "unverifiable",
    })
    return totals
  }
  totals.pagesChecked++
  try {
    await adsLeadRecoveryRepository.ensureForms({
      ...key,
      formIds: await listAllFormIds(page.reader),
    })
  } catch (error) {
    await adsLeadRecoveryRepository.recordPageFailure({
      ...key,
      failure: failureCategory(error),
    })
    totals.complete = false
    return totals
  }
  for (const formId of await adsLeadRecoveryRepository.listForms(key)) {
    if (now() >= options.deadline) {
      totals.complete = false
      break
    }
    const token = createId()
    const claimed = await adsLeadRecoveryRepository.claimForm({
      ...key,
      formId,
      token,
    })
    if (!claimed) {
      continue
    }
    totals.formsChecked++
    const formKey = { ...key, formId, token }
    let failure: string | undefined
    try {
      let watermark =
        claimed.watermark ?? new Date(now() - FIRST_LOOKBACK_DAYS * MS_PER_DAY)
      let windowEnd = claimed.windowEnd
      while (now() - watermark.getTime() > MIN_WINDOW_SECONDS * MS_PER_SECOND) {
        const end =
          windowEnd ??
          new Date(
            Math.min(
              now(),
              watermark.getTime() + FIRST_WINDOW_HOURS * MS_PER_HOUR,
            ),
          )
        const isFinished = await readWindow({
          page,
          formId,
          scope,
          from: new Date(watermark.getTime() - OVERLAP_MINUTES * MS_PER_MINUTE),
          to: end,
          deadline: options.deadline,
          now,
          totals,
          renew: () => adsLeadRecoveryRepository.renewLease(formKey),
        })
        if (!isFinished) {
          totals.complete = false
          const half = Math.max(
            MIN_WINDOW_SECONDS * MS_PER_SECOND,
            Math.floor((end.getTime() - watermark.getTime()) / 2),
          )
          await adsLeadRecoveryRepository.shrinkWindow({
            ...formKey,
            windowEnd: new Date(watermark.getTime() + half),
          })
          break
        }
        if (
          !(await adsLeadRecoveryRepository.commitWindow({
            ...formKey,
            windowEnd: end,
          }))
        ) {
          throw new StopRecovery()
        }
        watermark = end
        windowEnd = null
      }
    } catch (error) {
      if (!(error instanceof StopRecovery)) {
        failure = failureCategory(error)
        // The category only: a provider message may carry personal data.
        logger.warn({ failure, formId }, "ads lead recovery of a form failed")
      }
      totals.complete = false
    }
    await adsLeadRecoveryRepository.release({ ...formKey, failure })
  }
  return totals
}

/** Recovery of a workspace's Messenger Pages (one, or every one), for the procedure; the cooldown spaces repeats. */
export const recoverWorkspace = async (input: {
  workspaceId: string
  integrationId?: string
  createReader: (page: { pageId: string; auth: unknown }) => LeadFormReader
  budgetMilliseconds: number
}): Promise<RecoveryTotals> => {
  if (isAdsLeadsDisabled()) {
    throw adsLeadException("disabled")
  }
  const rollout = await db.transaction((tx) =>
    adsLeadRolloutRepository.readForShare(tx),
  )
  if (rollout?.mode !== "receipts") {
    throw adsLeadException("receiptsNotEnabled")
  }
  const integrations = (
    await messengerIntegrationService.findByWorkspaceId(input.workspaceId)
  ).filter((row) => !input.integrationId || row.id === input.integrationId)
  const deadline = Date.now() + input.budgetMilliseconds
  const totals = emptyTotals()
  for (const row of integrations) {
    const isStarted = await adsLeadRecoveryRepository.startPageCooldown({
      workspaceId: input.workspaceId,
      network: "meta",
      pageId: row.pageId,
      seconds: COOLDOWN_SECONDS,
    })
    if (!isStarted) {
      if (input.integrationId) {
        throw adsLeadException("recoveryCoolingDown")
      }
      continue
    }
    const pageTotals = await recoverPage(
      {
        workspaceId: input.workspaceId,
        integrationId: row.id,
        pageId: row.pageId,
        auth: row.auth,
        reader: input.createReader({ pageId: row.pageId, auth: row.auth }),
      },
      { deadline },
    )
    totals.pagesChecked += pageTotals.pagesChecked
    totals.formsChecked += pageTotals.formsChecked
    totals.leadsFound += pageTotals.leadsFound
    totals.receiptsStored += pageTotals.receiptsStored
    totals.complete &&= pageTotals.complete
  }
  return totals
}

/** The scheduled catch-up: the least covered known Pages first, within the time budget. */
export const runAdsLeadRecovery = async (input: {
  createReader: (page: { pageId: string; auth: unknown }) => LeadFormReader
  isWorkspaceBlocked: (workspaceId: string) => Promise<boolean>
  budgetMilliseconds: number
  pageLimit?: number
}): Promise<RecoveryTotals> => {
  const totals = emptyTotals()
  if (isAdsLeadsDisabled()) {
    return totals
  }
  const rollout = await db.transaction((tx) =>
    adsLeadRolloutRepository.readForShare(tx),
  )
  if (rollout?.mode !== "receipts") {
    return totals
  }
  const deadline = Date.now() + input.budgetMilliseconds
  const candidates = await adsLeadRecoveryRepository.listCandidatePages(
    input.pageLimit ?? 50,
  )
  for (const candidate of candidates) {
    if (Date.now() >= deadline) {
      totals.complete = false
      break
    }
    if (await input.isWorkspaceBlocked(candidate.workspaceId)) {
      continue
    }
    const row = (
      await messengerIntegrationService.findByWorkspaceId(candidate.workspaceId)
    ).find((integration) => integration.pageId === candidate.pageId)
    if (!row) {
      continue
    }
    const pageTotals = await recoverPage(
      {
        workspaceId: candidate.workspaceId,
        integrationId: row.id,
        pageId: row.pageId,
        auth: row.auth,
        reader: input.createReader({ pageId: row.pageId, auth: row.auth }),
      },
      { deadline },
    )
    totals.pagesChecked += pageTotals.pagesChecked
    totals.formsChecked += pageTotals.formsChecked
    totals.leadsFound += pageTotals.leadsFound
    totals.receiptsStored += pageTotals.receiptsStored
    totals.complete &&= pageTotals.complete
  }
  return totals
}
