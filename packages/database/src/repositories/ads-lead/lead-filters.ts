import { sql } from "../../client"
import type { AdsLeadStatus } from "../../partials/ads-lead"

export type AdsLeadListFilters = {
  status?: readonly AdsLeadStatus[]
  state?: readonly string[]
  network?: string
  source?: "form" | "conversation"
  formId?: string
  contactId?: string
  isTest?: boolean
  submittedFrom?: Date
  submittedTo?: Date
}

const csv = (values: readonly string[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )

export const filterConditions = (filters: AdsLeadListFilters) => {
  const conditions = [sql`TRUE`]
  if (filters.status?.length) {
    conditions.push(sql`lead."status" IN (${csv(filters.status)})`)
  }
  if (filters.state?.length) {
    conditions.push(sql`lead."state" IN (${csv(filters.state)})`)
  }
  if (filters.network) {
    conditions.push(sql`lead."network" = ${filters.network}`)
  }
  if (filters.source) {
    conditions.push(sql`lead."source" = ${filters.source}`)
  }
  if (filters.formId) {
    conditions.push(sql`lead."formId" = ${filters.formId}`)
  }
  if (filters.contactId) {
    conditions.push(sql`lead."contactId" = ${filters.contactId}::bigint`)
  }
  // Test leads are left out unless asked for.
  conditions.push(sql`lead."isTest" = ${filters.isTest ?? false}`)
  if (filters.submittedFrom) {
    conditions.push(sql`lead."submittedAt" >= ${filters.submittedFrom}`)
  }
  if (filters.submittedTo) {
    conditions.push(sql`lead."submittedAt" < ${filters.submittedTo}`)
  }
  return sql.join(conditions, sql` AND `)
}
