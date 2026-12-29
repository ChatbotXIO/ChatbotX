import { z } from "zod"

export const AI_CREDIT_RETENTION_DAYS = 400
export const AI_CREDIT_EXPORT_MAX_ROWS = 5000
export const AI_CREDIT_EXPORT_MAX_DAYS = 31
export const aiCreditWorkspaceQuery = z.object({
  search: z
    .string()
    .trim()
    .max(100)
    .optional()
    .describe("Search accessible workspace names or retained workspace IDs."),
  cursor: z
    .string()
    .regex(/^\d{1,20}$/)
    .optional()
    .describe("nextCursor from listWorkspaces; omit for the first page."),
})
export const aiCreditWorkspacePageResource = z.object({
  rows: z.array(
    z.object({ workspaceId: z.string(), workspaceName: z.string().nullable() }),
  ),
  nextCursor: z.string().nullable(),
})
export type AiCreditWorkspaceQuery = z.infer<typeof aiCreditWorkspaceQuery>
export const aiCreditUsageQuery = z.object({
  from: z.iso
    .date()
    .describe(
      "First UTC date, inclusive. At most 400 retained calendar days, including today.",
    ),
  to: z.iso
    .date()
    .describe("Last UTC date, inclusive; cannot be in the future."),
  filterWorkspaceId: z
    .string()
    .regex(/^\d+$/)
    .max(20)
    .optional()
    .describe(
      "Optional historical workspace ID from accountAiCreditUsage.listWorkspaces or getOverview.allocations. Does not change authorization scope.",
    ),
  feature: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe("Recorded feature from getOverview.features."),
  status: z
    .enum(["pending", "settled", "failed"])
    .optional()
    .describe("Final fee state, independent of business task success."),
  free: z
    .boolean()
    .optional()
    .describe(
      "Filter the recorded free grant flag; zero-priced settled calls can also exist on paid grants.",
    ),
})
export const aiCreditUsagePageQuery = aiCreditUsageQuery.extend({
  cursor: z
    .string()
    .max(1024)
    .optional()
    .describe(
      "Opaque nextCursor from listTransactions; omit for the first page.",
    ),
})
export const aiCreditUsageDetailQuery = aiCreditUsageQuery.extend({
  callId: z.string().min(1).max(256).describe("callId from listTransactions."),
})
export type AiCreditUsageQuery = z.infer<typeof aiCreditUsageQuery>
const aiCreditAmountsResource = z.object({
  limit: z.string(),
  used: z.string(),
  remaining: z.string(),
})
export const aiCreditBalanceResource = aiCreditAmountsResource
  .extend({
    monthly: aiCreditAmountsResource.describe(
      "Credit of the current usage month. Spent first and reset every month; used never exceeds limit.",
    ),
    lifetime: aiCreditAmountsResource.describe(
      "Credit that does not reset. Spent after the monthly part; remaining can be negative.",
    ),
  })
  .nullable()
export const aiCreditUsageRowResource = z.object({
  callId: z.string(),
  workspaceId: z.string(),
  workspaceName: z.string().nullable(),
  feature: z.string(),
  status: z.enum(["pending", "settled", "failed"]),
  free: z.boolean(),
  creditsCharged: z.string().nullable(),
  createdAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
})
export const aiCreditUsageTotalsResource = z.object({
  creditsCharged: z.string(),
  calls: z.number(),
  settled: z.number(),
  pending: z.number(),
  failed: z.number(),
  freeCalls: z.number(),
})
export const aiCreditUsageOverviewResource = z.object({
  total: aiCreditUsageTotalsResource,
  days: z.array(aiCreditUsageTotalsResource.extend({ day: z.iso.date() })),
  allocations: z.array(
    z.object({
      workspaceId: z.string().nullable(),
      workspaceName: z.string().nullable(),
      creditsCharged: z.string(),
      calls: z.number(),
    }),
  ),
  features: z.array(
    aiCreditUsageTotalsResource.extend({ feature: z.string() }),
  ),
  coverage: z.object({
    retentionDays: z.literal(400),
    earliestDate: z.iso.date(),
    completeSince: z.null(),
    timezone: z.literal("UTC"),
  }),
})
export const aiCreditUsagePageResource = z.object({
  rows: z.array(aiCreditUsageRowResource),
  nextCursor: z.string().nullable(),
})
export const aiCreditUsageExportResource = z.object({
  csv: z.string(),
  filename: z.string(),
  rows: z.number(),
})
export type AiCreditUsageRow = z.infer<typeof aiCreditUsageRowResource>
export type AiCreditUsageOverview = z.infer<
  typeof aiCreditUsageOverviewResource
>
