import type { IntegrationType } from "@chatbotx.io/database/partials"
import { toCamelCase } from "remeda"

/**
 * The registered OAuth `redirect_uri` path per provider — matches the
 * existing per-provider `case` branches in
 * `apps/builder/src/app/integrations/[...integration]/callback.ts` exactly.
 * Most `IntegrationType` keys are already the callback slug (`messenger`,
 * `instagram`, `tiktok`, `zalo`); the others have a different path already
 * registered with the provider (changing either would need a new
 * `redirect_uri` allow-listed with each provider, so this map — not a generic
 * `camelCase -> kebab-case` transform — is the source of truth).
 * `leadConnector` uses the neutral `crm`: its marketplace refuses a redirect
 * URL that contains the name of its product.
 */
export const OAUTH_CALLBACK_SLUG: Partial<Record<IntegrationType, string>> = {
  instagramFacebook: "instagram-facebook",
  googleAds: "google-ads",
  googleCalendar: "google-calendar",
  googleSheets: "google-sheets",
  leadConnector: "crm",
}

const INTEGRATION_TYPE_BY_SLUG = new Map(
  Object.entries(OAUTH_CALLBACK_SLUG).map(([type, slug]) => [
    slug,
    type as IntegrationType,
  ]),
)

/**
 * The integration an `/integrations/{slug}/...` path names. The result is not
 * validated: an unknown slug gives a type no handler knows.
 */
export const integrationTypeFromSlug = (slug: string): IntegrationType =>
  INTEGRATION_TYPE_BY_SLUG.get(slug) ?? (toCamelCase(slug) as IntegrationType)
