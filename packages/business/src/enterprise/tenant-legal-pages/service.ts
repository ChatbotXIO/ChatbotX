import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/partials"
import {
  tenantBusinessProfileRepository,
  tenantRepository,
} from "@chatbotx.io/database/repositories"
import { ChatbotXException } from "../../errors"
import { integrationContextEnv } from "../../integration-context/keys"
import { isCloud } from "../../keys"
import { deriveUrls } from "../../platform/derive-urls"
import { isPlatformHost, tenantStorageBase } from "../../platform/settings"
import { hasLicenseFeature } from "../../user/entitlements"
import { resolveTenantAdminScope, type TenantAdminScope } from "../tenant"
import {
  buildLegalParty,
  type LegalDocument,
  type LegalDocumentSlug,
  legalDocuments,
} from "./documents"
import {
  type LegalPagesDetailField,
  type LegalPagesDetails,
  type LegalPagesDetailsInput,
  type LegalPagesRequiredField,
  legalDocumentSlugSchema,
  legalPagesDetailFields,
  legalPagesRequiredFields,
  type PreviewLegalPagesInput,
  type UpdateLegalPagesInput,
} from "./schema"

export const LEGAL_PAGES_NOT_AVAILABLE_CODE = "legalPagesNotAvailable"
export const LEGAL_PAGES_DOMAIN_REQUIRED_CODE = "legalPagesDomainRequired"
export const LEGAL_PAGES_NOT_PUBLISHED_CODE = "legalPagesNotPublished"
export const LEGAL_PAGES_INCOMPLETE_CODE = "legalPagesIncomplete"

/** The caller has no tenant that may use legal pages (self-host, no licence, suspended, root, or not an agency). */
export const legalPagesNotAvailableException = () =>
  new ChatbotXException(
    "Legal pages are not available for this account",
    LEGAL_PAGES_NOT_AVAILABLE_CODE,
    403,
  )

/** Publishing needs an active custom domain to serve the pages from. */
export const legalPagesDomainRequiredException = () =>
  new ChatbotXException(
    "Publishing legal pages needs an active custom domain",
    LEGAL_PAGES_DOMAIN_REQUIRED_CODE,
    409,
  )

/** The sign-up links point at the hosted pages, so the pages must be published. */
export const legalPagesNotPublishedException = () =>
  new ChatbotXException(
    "The legal pages must be published before they can be linked on the sign-up page",
    LEGAL_PAGES_NOT_PUBLISHED_CODE,
    409,
  )

export class LegalPagesIncompleteException extends ChatbotXException {
  readonly missingFields: LegalPagesRequiredField[]

  constructor(missingFields: LegalPagesRequiredField[]) {
    super(
      `Fill in ${missingFields.join(" and ")} before publishing the legal pages`,
      LEGAL_PAGES_INCOMPLETE_CODE,
      422,
    )
    this.missingFields = missingFields
    // The public API lists them for the caller (`data` holds text and numbers only).
    this.data = { missingFields: missingFields.join(",") }
  }
}

/** What an agency sees and edits. */
export type TenantLegalPagesState = {
  details: LegalPagesDetails
  published: boolean
  linkedOnSignUp: boolean
  /** Required details still blank; publishing is refused while any is listed. */
  missingFields: LegalPagesRequiredField[]
  /** The active custom domain the pages are served on. */
  customDomain: string | null
  /** Address of each page; null while it is not live. */
  urls: Record<LegalDocumentSlug, string | null>
}

/** The agency's own look, for the page chrome. A missing value is null, never a platform default. */
type LegalPageBrand = {
  name: string | null
  logoUrl: string | null
  faviconUrl: string | null
}

export type ServedLegalPage =
  | { kind: "notFound" }
  /** An agency domain, but a slug outside the four documents: a plain 404 in the agency's look. */
  | { kind: "unknownDocument"; brand: LegalPageBrand }
  | { kind: "notPublished"; brand: LegalPageBrand }
  | {
      kind: "live"
      brand: LegalPageBrand
      document: LegalDocument
      /** The later of the template's revision day and the last change to a detail. */
      lastUpdated: Date
    }

/** The hosted Terms and Privacy addresses a sign-in or sign-up page shows instead of the tenant's own links. */
export type LegalLinks = {
  termsOfServiceUrl: string
  policyUrl: string
}

type LegalPagesRow = NonNullable<
  Awaited<ReturnType<typeof tenantBusinessProfileRepository.findForTenant>>
>

const normalizeText = (value: string | null | undefined): string | null =>
  value?.trim() || null

const normalizeDetail = (
  field: LegalPagesDetailField,
  value: string | null | undefined,
): string | null => {
  const text = normalizeText(value)
  return field === "countryCode" ? (text?.toUpperCase() ?? null) : text
}

const detailsOf = (row: LegalPagesRow): LegalPagesDetails => ({
  legalName: row.legalName,
  registeredAddress: row.registeredAddress,
  countryCode: row.countryCode,
  registrationNumber: row.registrationNumber,
  contactEmail: row.contactEmail,
})

/** Omitted fields keep their saved value; null or blank clears. */
const mergeDetails = (
  current: LegalPagesDetails,
  patch: LegalPagesDetailsInput,
): LegalPagesDetails => {
  const merged = { ...current }
  for (const field of legalPagesDetailFields) {
    if (patch[field] !== undefined) {
      merged[field] = normalizeDetail(field, patch[field])
    }
  }
  return merged
}

/** A page names its party by the legal name, else the brand name. */
const isNamed = (
  details: LegalPagesDetails,
  brandName: string | null,
): boolean => Boolean(details.legalName || normalizeText(brandName))

const missingRequiredFields = (
  details: LegalPagesDetails,
  brandName: string | null,
): LegalPagesRequiredField[] => {
  const blank = {
    contactEmail: !details.contactEmail,
    legalName: !isNamed(details, brandName),
  } satisfies Record<LegalPagesRequiredField, boolean>
  return legalPagesRequiredFields.filter((field) => blank[field])
}

/**
 * The one rule for "served": published and still named. The branding form can
 * clear the brand name after publishing, and a page that names nobody must not
 * be served or linked until a name is saved again.
 */
const isLive = (
  publishedAt: Date | null,
  details: LegalPagesDetails,
  brandName: string | null,
): boolean => publishedAt !== null && isNamed(details, brandName)

/** Cloud with white-label branding licensed; the tenant side is `resolveEligibleTenantId` / `findAgencyRow` (never root) and `readEligibleRow` (active). */
const isDeploymentEligible = async (): Promise<boolean> =>
  isCloud() && (await hasLicenseFeature("customBranding"))

const appUrlOf = (domain: string): string =>
  deriveUrls(`https://${domain}`).appUrl

const hostedUrl = (domain: string, slug: LegalDocumentSlug): string =>
  `${appUrlOf(domain)}/legal/${slug}`

const normalizeHost = (host: string | null | undefined): string | null =>
  normalizeText(host)?.toLowerCase() ?? null

const toState = (input: {
  details: LegalPagesDetails
  brandName: string | null
  domain: string | null
  publishedAt: Date | null
  linkedAt: Date | null
}): TenantLegalPagesState => {
  const { domain } = input
  const live = isLive(input.publishedAt, input.details, input.brandName)
  const url = (slug: LegalDocumentSlug) =>
    live && domain ? hostedUrl(domain, slug) : null
  return {
    details: input.details,
    published: input.publishedAt !== null,
    linkedOnSignUp: input.linkedAt !== null,
    missingFields: missingRequiredFields(input.details, input.brandName),
    customDomain: domain,
    urls: {
      terms: url("terms"),
      privacy: url("privacy"),
      "cookie-policy": url("cookie-policy"),
      dpa: url("dpa"),
    },
  }
}

const storageBaseOf = (row: { storageUrl: string | null; domain: string }) =>
  row.storageUrl
    ? tenantStorageBase(row.storageUrl)
    : deriveUrls(
        `https://${row.domain}`,
        integrationContextEnv().NEXT_PUBLIC_STORAGE_URL,
      ).storageUrl

const brandOf = (
  row: NonNullable<
    Awaited<ReturnType<typeof tenantBusinessProfileRepository.findByActiveHost>>
  >,
): LegalPageBrand => {
  const storageBase = storageBaseOf(row)
  const assetUrl = (path: string | null) =>
    path ? new URL(path, storageBase).toString() : null
  return {
    // A tenant without a brand name shows its legal name, so the header and title are never empty.
    name: normalizeText(row.brandName) ?? normalizeText(row.legalName),
    // The page is a white sheet: the logo meant for light backgrounds first.
    logoUrl: assetUrl(row.logoDarkPath ?? row.logoLightPath),
    faviconUrl: assetUrl(row.faviconPath),
  }
}

const partyOf = (
  row: { brandName: string | null; domain: string | null },
  details: LegalPagesDetails,
  preview: boolean,
) =>
  buildLegalParty({
    appUrl: row.domain ? appUrlOf(row.domain) : null,
    brandName: row.brandName,
    details,
    preview,
  })

const lastUpdatedOf = (
  slug: LegalDocumentSlug,
  detailsChangedAt: Date | null,
) => {
  const revisedOn = new Date(legalDocuments[slug].revisedOn)
  return detailsChangedAt && detailsChangedAt > revisedOn
    ? detailsChangedAt
    : revisedOn
}

/** The host to look an agency up by; null for a blank host and for the platform host, which never needs a query. */
const agencyHostOf = (host: string | null | undefined): string | null => {
  const normalized = normalizeHost(host)
  return normalized && !isPlatformHost(normalized) ? normalized : null
}

/** The active agency tenant behind a host (uncached); the query already requires an active domain and tenant. */
const findAgencyRow = async (host: string) => {
  const row = await tenantBusinessProfileRepository.findByActiveHost(host)
  return row && row.tenantId !== ROOT_TENANT_ID ? row : null
}

/** The admin's tenant, or the 403 for anyone who may not use legal pages. */
const resolveEligibleTenantId = async (
  scope: TenantAdminScope,
): Promise<string> => {
  const tenantId = await resolveTenantAdminScope(scope)
  if (
    !tenantId ||
    tenantId === ROOT_TENANT_ID ||
    !(await isDeploymentEligible())
  ) {
    throw legalPagesNotAvailableException()
  }
  return tenantId
}

const readEligibleRow = async (
  tenantId: string,
  client: DatabaseClient,
): Promise<LegalPagesRow> => {
  const row = await tenantBusinessProfileRepository.findForTenant(
    tenantId,
    client,
  )
  if (row?.status !== "active") {
    throw legalPagesNotAvailableException()
  }
  return row
}

/**
 * Hosted Terms, Privacy, Cookie Policy and DPA for a white-label tenant, filled
 * from its business profile. The tenant of an admin operation comes only from
 * the owner (`resolveTenantAdminScope`), and pages are served only from the
 * request host through an uncached query.
 */
export const tenantLegalPagesService = {
  async get(input: {
    scope: TenantAdminScope
  }): Promise<TenantLegalPagesState> {
    const tenantId = await resolveEligibleTenantId(input.scope)
    const row = await readEligibleRow(tenantId, db)
    return toState({
      details: detailsOf(row),
      brandName: row.brandName,
      domain: row.domain,
      publishedAt: row.legalPagesPublishedAt,
      linkedAt: row.legalPagesLinkedAt,
    })
  },

  async update(input: {
    scope: TenantAdminScope
    input: UpdateLegalPagesInput
  }): Promise<TenantLegalPagesState> {
    const tenantId = await resolveEligibleTenantId(input.scope)
    const patch = input.input
    return await db.transaction(async (tx) => {
      // Writers of one tenant run one at a time, so a second editor merges
      // into the first editor's result instead of replacing it.
      if (!(await tenantRepository.lockById(tenantId, tx))) {
        throw legalPagesNotAvailableException()
      }
      const row = await readEligibleRow(tenantId, tx)
      const current = detailsOf(row)
      const details = mergeDetails(current, patch)
      const wasPublished = row.legalPagesPublishedAt !== null
      const wasLinked = row.legalPagesLinkedAt !== null
      const published = patch.published ?? wasPublished
      const linked = published && (patch.linkedOnSignUp ?? wasLinked)
      if (patch.linkedOnSignUp === true && !published) {
        throw legalPagesNotPublishedException()
      }
      if (published) {
        if (!(wasPublished || row.domain)) {
          throw legalPagesDomainRequiredException()
        }
        const missing = missingRequiredFields(details, row.brandName)
        if (missing.length > 0) {
          throw new LegalPagesIncompleteException(missing)
        }
      }

      const detailsChanged = legalPagesDetailFields.some(
        (field) => details[field] !== current[field],
      )
      const now = new Date()
      const publishedAt = published ? (row.legalPagesPublishedAt ?? now) : null
      const linkedAt = linked ? (row.legalPagesLinkedAt ?? now) : null
      if (
        detailsChanged ||
        published !== wasPublished ||
        linked !== wasLinked
      ) {
        await tenantBusinessProfileRepository.upsert(
          tenantId,
          {
            ...details,
            legalPagesPublishedAt: publishedAt,
            legalPagesLinkedAt: linkedAt,
            legalPagesUpdatedAt: detailsChanged ? now : row.legalPagesUpdatedAt,
          },
          tx,
        )
      }
      return toState({
        details,
        brandName: row.brandName,
        domain: row.domain,
        publishedAt,
        linkedAt,
      })
    })
  },

  /** One document from the saved details plus any unsaved values sent; stores nothing. Blank required values show as placeholders. */
  async preview(input: {
    scope: TenantAdminScope
    input: PreviewLegalPagesInput
  }): Promise<LegalDocument> {
    const tenantId = await resolveEligibleTenantId(input.scope)
    const row = await readEligibleRow(tenantId, db)
    const details = mergeDetails(detailsOf(row), input.input)
    return legalDocuments[input.input.document].build(
      partyOf(row, details, true),
    )
  },

  /**
   * What `/legal/<slug>` shows on `host`. Only an eligible agency domain ever
   * serves; the platform host and an unknown host are `notFound`, and a bad
   * slug on an agency domain is `unknownDocument`.
   */
  async serveByHost(input: {
    host: string | null | undefined
    slug: string
  }): Promise<ServedLegalPage> {
    const host = agencyHostOf(input.host)
    if (!(host && (await isDeploymentEligible()))) {
      return { kind: "notFound" }
    }
    const row = await findAgencyRow(host)
    if (!row) {
      return { kind: "notFound" }
    }
    const brand = brandOf(row)
    const slug = legalDocumentSlugSchema.safeParse(input.slug)
    if (!slug.success) {
      return { kind: "unknownDocument", brand }
    }
    const details = detailsOf(row)
    if (!isLive(row.legalPagesPublishedAt, details, row.brandName)) {
      return { kind: "notPublished", brand }
    }
    return {
      kind: "live",
      brand,
      document: legalDocuments[slug.data].build(partyOf(row, details, false)),
      lastUpdated: lastUpdatedOf(slug.data, row.legalPagesUpdatedAt),
    }
  },

  /**
   * The hosted Terms and Privacy addresses for the sign-in and sign-up page on
   * `host`, or null when the agency has not linked live pages there. The
   * platform host and a deployment without branding answer without a query.
   */
  async resolveHostedLinks(
    host: string | null | undefined,
  ): Promise<LegalLinks | null> {
    const agencyHost = agencyHostOf(host)
    if (!(agencyHost && (await isDeploymentEligible()))) {
      return null
    }
    const row = await findAgencyRow(agencyHost)
    if (
      !(
        row?.legalPagesLinkedAt &&
        isLive(row.legalPagesPublishedAt, detailsOf(row), row.brandName)
      )
    ) {
      return null
    }
    return {
      policyUrl: hostedUrl(row.domain, "privacy"),
      termsOfServiceUrl: hostedUrl(row.domain, "terms"),
    }
  },
}
