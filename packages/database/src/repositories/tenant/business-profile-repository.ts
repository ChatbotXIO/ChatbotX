import { and, type DatabaseClient, db, eq } from "../../client"
import {
  customDomainModel,
  tenantBusinessProfileModel,
  tenantModel,
} from "../../schema"

/** Everything a save writes; the service passes the merged, validated result. */
export type TenantBusinessProfileValues = Omit<
  typeof tenantBusinessProfileModel.$inferInsert,
  "tenantId" | "createdAt" | "updatedAt"
>

/** What the legal pages read about a tenant. A function, so tests that mock the schema can still import this file. */
const legalPagesSelection = () => ({
  tenantId: tenantModel.id,
  status: tenantModel.status,
  brandName: tenantModel.brandName,
  logoLightPath: tenantModel.logoLightPath,
  logoDarkPath: tenantModel.logoDarkPath,
  faviconPath: tenantModel.faviconPath,
  storageUrl: tenantModel.storageUrl,
  domain: customDomainModel.domain,
  legalName: tenantBusinessProfileModel.legalName,
  registeredAddress: tenantBusinessProfileModel.registeredAddress,
  countryCode: tenantBusinessProfileModel.countryCode,
  registrationNumber: tenantBusinessProfileModel.registrationNumber,
  contactEmail: tenantBusinessProfileModel.contactEmail,
  legalPagesPublishedAt: tenantBusinessProfileModel.legalPagesPublishedAt,
  legalPagesLinkedAt: tenantBusinessProfileModel.legalPagesLinkedAt,
  legalPagesUpdatedAt: tenantBusinessProfileModel.legalPagesUpdatedAt,
})

export const tenantBusinessProfileRepository = {
  /** Insert or update by primary key, so two first saves never collide; the service locks the tenant row first so writes merge. */
  async upsert(
    tenantId: string,
    values: TenantBusinessProfileValues,
    client: DatabaseClient = db,
  ) {
    const [row] = await client
      .insert(tenantBusinessProfileModel)
      .values({ tenantId, ...values })
      .onConflictDoUpdate({
        target: tenantBusinessProfileModel.tenantId,
        set: values,
      })
      .returning()
    return row
  },

  /**
   * The profile behind a request host, read fresh (cached host lookups can name
   * a previous owner of a reassigned domain). Null unless the domain and the
   * tenant are both active; profile fields are null when never saved.
   */
  async findByActiveHost(host: string, client: DatabaseClient = db) {
    const [row] = await client
      .select(legalPagesSelection())
      .from(customDomainModel)
      .innerJoin(tenantModel, eq(tenantModel.id, customDomainModel.tenantId))
      .leftJoin(
        tenantBusinessProfileModel,
        eq(tenantBusinessProfileModel.tenantId, tenantModel.id),
      )
      .where(
        and(
          eq(customDomainModel.domain, host),
          eq(customDomainModel.status, "active"),
          eq(tenantModel.status, "active"),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /** One tenant's profile, status and active domain (null when none), read fresh; a suspended tenant is returned so the admin side can refuse it. */
  async findForTenant(tenantId: string, client: DatabaseClient = db) {
    const [row] = await client
      .select(legalPagesSelection())
      .from(tenantModel)
      .leftJoin(
        customDomainModel,
        and(
          eq(customDomainModel.tenantId, tenantModel.id),
          eq(customDomainModel.status, "active"),
        ),
      )
      .leftJoin(
        tenantBusinessProfileModel,
        eq(tenantBusinessProfileModel.tenantId, tenantModel.id),
      )
      .where(eq(tenantModel.id, tenantId))
      .limit(1)
    return row ?? null
  },
}
