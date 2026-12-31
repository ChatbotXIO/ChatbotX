# White-label legal pages

An agency (reseller) fills in its company details once and gets four ready pages on its own custom domain: `/legal/terms`, `/legal/privacy`, `/legal/cookie-policy` and `/legal/dpa`.

The pages are templates, not legal advice: the agency is the party they name and must review them with its own counsel. They never name the platform; a missing brand name falls back to the legal name, a missing logo or favicon to nothing.

All rules live in `tenantLegalPagesService` (`packages/business/src/enterprise/tenant-legal-pages/`); the public API, the Branding card and the hosted pages call it. The tenant always comes from the signed-in owner (`resolveTenantAdminScope`), never from the host or the input. Cloud edition, `customBranding` licence, active agency tenant; anyone else gets 403 `legalPagesNotAvailable`.

## Details and publishing

`TenantBusinessProfile` (one row per tenant) holds `legalName`, `registeredAddress`, `countryCode`, `registrationNumber`, `contactEmail` and the timestamps `legalPagesPublishedAt`, `legalPagesLinkedAt`, `legalPagesUpdatedAt`. The field lists live in `schema.ts` and are shared by the service, the form and the API.

- Publishing needs an active custom domain (409 `legalPagesDomainRequired`), a contact email and a legal or brand name (422 `legalPagesIncomplete`, `data.missingFields`). Unpublishing always works and removes the sign-up links.
- `linkedOnSignUp` needs the pages published (409 `legalPagesNotPublished`). `resolveHostedLinks` then gives the sign-in and sign-up pages the hosted Terms and Privacy addresses; otherwise `AcceptTermsAndPolicy` falls back to the agency's own URLs when not blank, then the platform defaults. It runs one lookup per auth page on agency hosts only.
- A write locks the tenant row, merges the fields sent and validates the result, so two editors changing different fields both keep their edits.
- Pages are served from one uncached query by request host, so a domain change, an unpublish or a suspension shows on the next request.

## Public API

Account token (`cbx_acc_`) with the `legal_pages` scope; no existing token gains it. Operations act on the token owner's tenant.

| Operation | Request | Result |
| --- | --- | --- |
| `whiteLabelLegalPages.get` | `GET /v1/white-label/legal-pages` | details, `published`, `linkedOnSignUp`, `missingFields`, `customDomain`, `urls` |
| `whiteLabelLegalPages.update` | `PATCH /v1/white-label/legal-pages` | the same as `get` |
| `whiteLabelLegalPages.preview` | `POST /v1/white-label/legal-pages/preview` | `{ document, markdown }`; stores nothing |

- Omitted keeps, `null` or blank clears a detail; `published` and `linkedOnSignUp` take `true` or `false`.
- Preview renders the saved details plus values sent in the body; a blank name or contact email shows as a bracketed placeholder, `[Your domain]` stands in until a domain is active, and blank optional details are left out.
- Read-only tokens can `get` and `preview` (`READ_ONLY_TOKEN_ALLOWED_POST_PATHS`) but not `update`. `preview` is exempt from idempotency replay (`IDEMPOTENCY_EXEMPT_PATHS`). Answers are `no-store`.
- The prefix `/v1/white-label` is in `ACCOUNT_API_TOKEN_PATH_PREFIXES`; the operations are hidden MCP tools. CLI: `chatbotx white-label legal-pages get | update | preview`.

## Branding card

`/manage/branding` shows the card below the branding form (`enterprise/features/legal-pages/components/legal-pages-settings.tsx`); it is left out when the service answers 403. Save asks for the counsel box when turning publishing on and for confirmation when turning it off. The hosted-pages box shows while the pages are live, with "Use these links on the signup page" and undo.

Preview and download opens a dialog with the four documents filled from the values on screen. Word and Print build their file from the article rendered in the dialog (`lib/legal-document-html.ts`), so React's escaping is the only escaping: a company name stays text. Word saves `<page>.doc` (UTF-8 with a byte-order mark); Print uses a hidden frame.

## Public page

`/legal/<page>` shows the logo, the four tabs, Copy text, Print, the title, "Last updated" (UTC, ISO) and the text. An unpublished page answers 404 with "Not published".
