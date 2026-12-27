import { adsAdapterOf } from "../ads-analytics/network-adapter"
import { logger } from "../logger"
import { checkRaise } from "./activation"
import { conflictingRows, deriveChange } from "./entity-bulk-derive"
import {
  BULK_UPDATE_PROCEDURE,
  type BulkPreviewRow,
  type BulkRow,
  bulkRowSchema,
  type PreviewBulkChangeInput,
  type PreviewBulkChangeOutput,
  previewBulkChangeInputSchema,
} from "./entity-bulk-schema"
import { admissionCode } from "./entity-change"
import { evaluateChange } from "./entity-change-decision"
import {
  type EntityChange,
  type EntityChangeCode,
  type EntityChangeField,
  publicFieldOf,
  requestedFieldOf,
} from "./entity-change-schema"
import { issuePreviewToken, PREVIEW_TOKEN_TTL_SECONDS } from "./preview-token"
import { getSpendGuardRails, guardSettingsOf } from "./spend-guard-rails-read"
import { admitWriteCall } from "./write-admission"
import type { AdsWriteActor } from "./write-claim"

/** Objects read at the same time: kept low, each read walks the account's list on Meta. */
const PREVIEW_READ_CONCURRENCY = 4

/** The token and the apply call bind the same parts: the network, the level and the rows exactly as they are applied. */
export const bulkInputPartsOf = (
  network: string,
  level: string,
  rows: readonly BulkRow[],
) => [network, level, rows]

/** What the token carries to the apply call besides the rows: the field each row's preview settled (a budget's kind), by row index. */
export const encodeBoundFields = (fields: readonly EntityChangeField[]) =>
  JSON.stringify(fields)

export function decodeBoundFields(
  bound: string | undefined,
  count: number,
): (EntityChangeField | undefined)[] {
  try {
    const parsed: unknown = bound === undefined ? [] : JSON.parse(bound)
    return Array.from({ length: count }, (_, index) =>
      Array.isArray(parsed) && typeof parsed[index] === "string"
        ? (parsed[index] as EntityChangeField)
        : undefined,
    )
  } catch {
    return Array.from({ length: count }, () => undefined)
  }
}

/** Runs `work` over `items` with at most `limit` at once, answers in the order of `items`. */
async function mapWithLimit<Item, Answer>(
  items: readonly Item[],
  limit: number,
  work: (item: Item, index: number) => Promise<Answer>,
): Promise<Answer[]> {
  const answers = new Array<Answer>(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next
      next += 1
      answers[index] = await work(items[index] as Item, index)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  )
  return answers
}

type PreviewedRow = {
  row: BulkPreviewRow
  /** Set when the row can be applied: what to send and the field its preview settled. */
  send: {
    change: EntityChange
    expected: string
    field: EntityChangeField
  } | null
}

const emptyRow = (id: string): BulkPreviewRow => ({
  id,
  name: null,
  field: null,
  period: null,
  adAccountId: null,
  currency: null,
  current: null,
  target: null,
  warnings: [],
  refused: null,
})

const refusedRow = (
  id: string,
  code: EntityChangeCode,
  retryAfterSeconds?: number,
): PreviewedRow => ({
  row: {
    ...emptyRow(id),
    refused: code,
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  },
  send: null,
})

/**
 * `ads.previewBulkChange`: for each id, reads the object live (nothing is
 * sent), works out its explicit change from the operation, and judges that
 * change with the same rules as `ads.previewChange` (stale, floors, spend
 * guard rails, the enforced maximum). Rows that write the same resource are
 * refused `conflictingTargets`. The answer lists every row with its value now,
 * its target and any refusal, the rows that can be applied (`applicable`) and
 * one `previewToken` bound to exactly those rows. The whole call counts as one
 * write call of the workspace. Each row is judged alone: the 24-hour ledger
 * judges the rows together when they are applied one after another.
 */
export async function previewAdsBulkChange(
  raw: PreviewBulkChangeInput & { workspaceId: string },
  actor: AdsWriteActor,
): Promise<PreviewBulkChangeOutput> {
  const { workspaceId, ...rest } = raw
  const input = previewBulkChangeInputSchema.parse(rest)
  const { network, level, operation } = input
  const none = {
    applicable: [],
    previewToken: null,
    expiresInSeconds: null,
  } satisfies Omit<PreviewBulkChangeOutput, "rows">
  const allRefused = (code: EntityChangeCode, retryAfterSeconds?: number) => ({
    ...none,
    rows: input.ids.map((id) => refusedRow(id, code, retryAfterSeconds).row),
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  })
  const admission = await admitWriteCall({ workspaceId })
  if (!admission.admitted) {
    return allRefused(admissionCode(admission), admission.retryAfterSeconds)
  }
  const reader = adsAdapterOf(network)?.readEntityLive
  if (!reader) {
    return allRefused("notSupported")
  }
  const settings = guardSettingsOf(await getSpendGuardRails(workspaceId))
  const previewed = await mapWithLimit(
    input.ids,
    PREVIEW_READ_CONCURRENCY,
    async (id): Promise<PreviewedRow> => {
      try {
        const read = await reader({ workspaceId, level, id })
        if (read.state !== "ok") {
          return refusedRow(id, read.code, read.retryAfterSeconds)
        }
        const { live } = read
        const derived = deriveChange(operation, level, live)
        const known = {
          ...emptyRow(id),
          name: live.name,
          adAccountId: live.adAccountId,
          currency: live.currency,
          period: live.budget?.period ?? null,
        }
        if (derived.kind === "refused") {
          return { row: { ...known, refused: derived.code }, send: null }
        }
        const { change } = derived
        const { decision, warnings } = await evaluateChange(
          { workspaceId, network, level, id, change, settings, checkRaise },
          live,
        )
        const field = decision.field ?? requestedFieldOf(change)
        const shown = {
          ...known,
          field: publicFieldOf(field),
          current: decision.before,
          warnings,
        }
        if (decision.kind === "refuse") {
          return {
            row: {
              ...shown,
              warnings: [],
              refused: decision.code,
              ...(decision.retryAfterSeconds === undefined
                ? {}
                : { retryAfterSeconds: decision.retryAfterSeconds }),
            },
            send: null,
          }
        }
        if (decision.kind === "noop") {
          return {
            row: { ...shown, target: decision.before },
            send: null,
          }
        }
        return {
          row: { ...shown, target: decision.target },
          send:
            decision.before === null
              ? null
              : { change, expected: decision.before, field: decision.field },
        }
      } catch (err) {
        logger.warn({ err, id }, "Ads bulk preview: a row could not be read")
        return refusedRow(id, "providerUnavailable")
      }
    },
  )
  // A row that would be sent but has nothing to compare with is not offered.
  const rows = previewed.map(({ row, send }) =>
    row.target !== null &&
    row.refused === null &&
    send === null &&
    row.current === null
      ? { ...row, refused: "inventoryUnavailable" as const }
      : row,
  )
  const sendable = previewed.flatMap(({ send }, index) =>
    send ? [{ index, id: input.ids[index] as string, ...send }] : [],
  )
  const conflicts = conflictingRows(sendable)
  const applicableRows = sendable.filter(
    (_, position) => !conflicts.has(position),
  )
  for (const position of conflicts.keys()) {
    const refusedAt = sendable[position]?.index
    if (refusedAt !== undefined && rows[refusedAt]) {
      rows[refusedAt] = {
        ...(rows[refusedAt] as BulkPreviewRow),
        refused: "conflictingTargets",
        warnings: [],
      }
    }
  }
  const applicable = bulkRowSchema.array().parse(
    applicableRows.map(({ id, change, expected }) => ({
      id,
      change,
      expected,
    })),
  )
  if (applicable.length === 0) {
    return { ...none, rows }
  }
  try {
    const previewToken = await issuePreviewToken({
      workspaceId,
      actor,
      procedure: BULK_UPDATE_PROCEDURE,
      inputParts: bulkInputPartsOf(network, level, applicable),
      bound: encodeBoundFields(applicableRows.map(({ field }) => field)),
    })
    return {
      rows,
      applicable,
      previewToken,
      expiresInSeconds: PREVIEW_TOKEN_TTL_SECONDS,
    }
  } catch (err) {
    logger.warn({ err }, "Ads bulk preview: preview token store unavailable")
    return {
      ...none,
      rows: rows.map((row) =>
        row.refused === null && row.target !== null
          ? { ...row, refused: "providerUnavailable" as const }
          : row,
      ),
    }
  }
}
