import { type DatabaseClient, sql } from "../../client"

/**
 * Raw SQL for the FK-less, `workspaceId`-hash-partitioned
 * `AdvertisingAttributionFact` table. Every statement carries `workspaceId`
 * first so it prunes to one partition.
 */
export const advertisingAttributionFactRepository = {
  async deleteByContactIds(
    input: { contactIds: string[]; workspaceId: string },
    tx: DatabaseClient,
  ): Promise<number> {
    const contactIds = Array.from(new Set(input.contactIds))
    if (contactIds.length === 0) {
      return 0
    }

    const result = await tx.execute<Record<string, unknown>>(sql`
      DELETE FROM "AdvertisingAttributionFact"
      WHERE "workspaceId" = ${input.workspaceId}::bigint
        AND "contactId" = ANY(ARRAY[${sql.join(
          contactIds.map((id) => sql`${id}`),
          sql`, `,
        )}]::bigint[])
    `)

    return result.rowCount ?? 0
  },
}
