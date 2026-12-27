import { adsDismissedAdviceRepository } from "@chatbotx.io/database/repositories/ads-dismissed-advice"
import type { z } from "zod"
import { adsLevels } from "../ads-analytics/ad-performance-report-schema"
import {
  type DismissAdviceInput,
  dismissAdviceInputSchema,
  type dismissAdviceOutputSchema,
  type ListDismissedAdviceOutput,
  type RestoreAdviceInput,
  restoreAdviceInputSchema,
  type restoreAdviceOutputSchema,
} from "./dismissed-advice-schema"

type WorkspaceInput<T> = T & { workspaceId: string }

const keyOf = (input: WorkspaceInput<DismissAdviceInput>) => ({
  workspaceId: input.workspaceId,
  network: input.network,
  level: input.level,
  objectKey: input.id,
  adviceKey: input.adviceKey,
})

/**
 * `ads.dismissAdvice`: hides one network advice item of one object for the
 * workspace. Our own record, nothing is sent to the network; hiding it again
 * changes nothing. `dismissed` is false only while the workspace is being
 * deleted (it takes no new rows).
 */
export async function dismissAdsAdvice(
  raw: WorkspaceInput<DismissAdviceInput>,
  actor: { userId: string | null },
): Promise<z.infer<typeof dismissAdviceOutputSchema>> {
  const { workspaceId, ...rest } = raw
  const input = { ...dismissAdviceInputSchema.parse(rest), workspaceId }
  return {
    dismissed: await adsDismissedAdviceRepository.dismiss({
      ...keyOf(input),
      dismissedByUserId: actor.userId,
    }),
  }
}

/** `ads.restoreAdvice`: shows a hidden advice item again. Restoring one that is not hidden changes nothing. */
export async function restoreAdsAdvice(
  raw: WorkspaceInput<RestoreAdviceInput>,
): Promise<z.infer<typeof restoreAdviceOutputSchema>> {
  const { workspaceId, ...rest } = raw
  const input = { ...restoreAdviceInputSchema.parse(rest), workspaceId }
  await adsDismissedAdviceRepository.restore(keyOf(input))
  return { restored: true }
}

/** `ads.listDismissedAdvice`: every advice item the workspace hid. */
export async function listDismissedAdvice(
  workspaceId: string,
): Promise<ListDismissedAdviceOutput> {
  const rows = await adsDismissedAdviceRepository.list({ workspaceId })
  return {
    dismissed: rows.map((row) => ({
      network: row.network,
      level: adsLevels.parse(row.level),
      id: row.objectKey,
      adviceKey: row.adviceKey,
      dismissedAt: row.createdAt.toISOString(),
    })),
  }
}
