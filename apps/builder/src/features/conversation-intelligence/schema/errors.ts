import { z } from "zod"
import { possibleErrorsOnListingResource } from "@/lib/orpc/orpc-error-helper"
import { reportLayoutResource } from "./reports"
export const intelligenceErrors = {
  ...possibleErrorsOnListingResource,
  notFound: { status: 404, message: "Resource not found" },
  conversationIntelligenceForbidden: {
    status: 403,
    data: z.object({ reason: z.string() }),
  },
  conversationIntelligenceConflict: {
    status: 409,
    data: z.object({
      reason: z.string(),
      layout: reportLayoutResource
        .optional()
        .describe(
          "For reason layoutConflict: the current report layout, as getReportLayout returns it; re-apply the change on top of it",
        ),
    }),
  },
  conversationIntelligenceUnavailable: {
    status: 503,
    data: z.object({ reason: z.string() }),
  },
  conversationIntelligence: {
    status: 422,
    data: z.object({ reason: z.string() }),
    message:
      "Request refused; data.reason identifies disabled, conflict, forbidden, unavailable model/source, quota, recovery state, invalidRange, reportLimit, tooManyOccurrences or selectCommitments.",
  },
}
