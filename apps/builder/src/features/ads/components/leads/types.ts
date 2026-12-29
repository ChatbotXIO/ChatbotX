import type {
  leadDetailSchema,
  leadSummarySchema,
} from "@chatbotx.io/business/ads-lead/schema"
import type { z } from "zod"

export type AdsLeadSummary = z.infer<typeof leadSummarySchema>
export type AdsLeadDetail = z.infer<typeof leadDetailSchema>

/** One lead form of a Page, as the forms tab lists it. */
export type AdsLeadFormSummary = {
  id: string
  name: string
  status: string | null
  createdAt: string | null
  leadsCount: number | null
}
