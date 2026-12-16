import { workspaceOccasionService } from "@chatbotx.io/business"
import { upcomingOccasions } from "@chatbotx.io/utils/post-occasions"
import type { z } from "zod"
import {
  type deleteOccasionFields,
  type saveOccasionFields,
  UPCOMING_OCCASION_DAYS,
} from "../schema"

type Workspace = { id: string; targetCountry: string | null; timezone: string }

/** The own dates, and every day AI may write about in the next 90 days. */
export async function listOccasionsFor(workspace: Workspace) {
  const ownDates = await workspaceOccasionService.list(workspace.id)
  return {
    ownDates,
    upcoming: upcomingOccasions({
      country: workspace.targetCountry,
      days: UPCOMING_OCCASION_DAYS,
      from: new Date(),
      ownDates,
      timezone: workspace.timezone,
    }),
  }
}

/** Adds an own date, or rewrites the one named by `id`. */
export async function saveOccasionFor(
  workspaceId: string,
  input: z.output<typeof saveOccasionFields>,
) {
  const { id, ...values } = input
  const fields = { ...values, year: values.year ?? null }
  return id
    ? await workspaceOccasionService.update({
        id,
        values: fields,
        workspaceId,
      })
    : await workspaceOccasionService.create({ values: fields, workspaceId })
}

export async function deleteOccasionFor(
  workspaceId: string,
  input: z.output<typeof deleteOccasionFields>,
) {
  await workspaceOccasionService.delete({ id: input.id, workspaceId })
  return { deleted: true } as const
}
