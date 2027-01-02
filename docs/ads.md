# Ads (Beta)

The **Ads** section (`/space/<workspaceId>/ads/*`, main sidebar item "Ads" with a Beta badge) is the one
home for everything ads: Meta ad statistics next to the conversations ads bring in, the Click-to-Message
Ads tool, Lead Ads automations, conversion tracking and the ad connections. It replaces the old
Analytics → Ads / Google Ads sections and the standalone Click to Message Ads and Lead Ads pages; the
old URLs redirect (see "Routes and redirects").

This document describes the code as implemented. Conversion attribution, CAPI delivery and Auto send
rules are in `docs/ads-conversion-tracking.md`; Google Ads conversions are in
`docs/google-ads-conversion-tracking.md`; the Conversions section is in `docs/conversions.md`;
white-label hiding is in `docs/tenancy.md` ("Feature-visibility policy").

## The model

| Concept | Where | Notes |
|---------|-------|-------|
| Ad network | `network` (`meta` on the ad reports; `google` on the campaign report) | Carried on every reporting operation (default `meta`; the campaign report requires it). Never branch shared code on a network or channel. |
| Ad account | `adAccountId` (Meta: `act_<digits>`, validated by the input schema) | Opaque to callers: take it from `ads.listReportingAdAccounts`. One account per report, or omitted for every account of one currency (see "All ad accounts"). |
| Conversation channel | `conversationChannel` (`messenger` \| `instagram` \| `whatsapp`) | Only filters **our** conversation counts, never what Meta returns. |
| Reporting source | A credential that can read ad data: the workspace's Ads-wide connection (`IntegrationFacebookAds`) or one channel's Click-to-Message connection (`MessagingAdsConnection`) | Reports read through **every** source the workspace has; accounts are de-duplicated and one account can be reachable through several tokens. |
| Report snapshot | Redis, `ad-performance-snapshot-store.ts` | The complete ad list with insights for one (account, range, channel) key; search, filter, sort and paging run on it. |
| Business | `packages/business/src/ads-analytics/` (`service.ts`, `reporting-sources.ts`, `ad-performance-report*.ts`, `daily-performance-report.ts`, `reporting-connections.ts`, `throttle-gate.ts`), `packages/business/src/swr-cache.ts`, `packages/business/src/ads-connect/` | `adsAnalyticsService.getAdPerformanceReport`, `getDailyPerformanceReport`, `getCampaignPerformanceReport` (`campaign-performance-report*.ts`, `google-read-quota.ts`), `getAdConversationsReport` (`ad-conversations-report.ts`), `listReportingAdAccounts`, `listConnectionStatuses`, `listMessagingAdsIntegrations`. |
| Meta client | `integrations/facebook-ads` (`@chatbotx.io/integration-facebook-ads`) | Graph version `DEFAULT_API_VERSION = "v27.0"`, code-owned (see "Meta Graph version"). |
| Builder | `apps/builder/src/features/ads/*`, routes under `app/space/[workspaceId]/ads/(section)/` | Server pages + TanStack Query views. |

## Pages, permissions and white-label

Member permission **`ads`** (`packages/database/src/partials/workspace.ts`). The stored key is the
value: a member row without it reads as **false** (the schema default, like `triggers` / `webhooks` /
`conversions`), whatever `analytics` holds; there is no read-time default from `analytics`. Workspace
super admins hold every permission; a platform support session is a synthetic super admin
(`docs/support-access.md`). An Ads-only member lands on `/ads` after sign-in
(`WORKSPACE_LANDING_SEGMENTS`, `ads` last).

Two rules, each in one place:

- **Manage = `ads`** (`superAdmin` always holds it): every Ads action, i.e. Click-to-Message create /
  retry / publish / pause / delete and creative upload, Retarget, the WhatsApp broadcast shortcut,
  the conversation CSV export, and connect / reconnect / disconnect of the Ads-wide Meta connection,
  Click-to-Message and Google Ads. Server side this is `adsActionClient` (actions), `workspacePermissionMiddleware("ads")`
  (private procedures) or `assertWorkspacePermission(workspaceId, "ads")` (ad media upload, the shared
  connection routes); the OAuth callback re-checks it for the session's actor
  (`packages/business/src/ads-connect/service.ts`). Pages receive it once as `canManage`
  (`requireAdsPage`) and pass it down.
- **View = `ads` or `analytics`** (`hasAdsReadAccess`, `packages/business/src/workspace-member/permissions.ts`):
  Overview, Ads, Conversions, Connections and their read procedures (`features/ads/api/reporting.ts`,
  `getReferralStats`, `getCapiDeliverySummary`). Page guard `requireAdsPage`, oRPC gate `workspaceAdsReadMiddleware`. A view-only member (analytics without `ads`) sees the
  reports with no action controls; the "connect" states show "ask an admin" copy instead of buttons.

Every page, action, private procedure and query checks its own rule on the server; the menu only
mirrors it (`features/ads/lib/ads-menu.ts` is the one rule set the menu, `requireAdsPage` and the
Tools cards share).

| Page | Route | Visible when | Actions and their rule |
|------|-------|--------------|------------------------|
| Overview | `/ads/overview` | view and `ads.meta` visible | Retarget dialog: manage |
| Ads | `/ads/ad-performance` | view and `ads.meta` visible | Download CSV of the report and Print (`ads.exportReport`): view; conversations CSV export, per-row Retarget and WhatsApp broadcast: manage |
| Time | `/ads/time` | view and at least one ad network visible | Download CSV and Print (`ads.exportReport`): view; reads `ads.getTimeReport`'s builder twin (see "Time report and settings") |
| Click-to-Message Ads | `/ads/click-to-message` (list), `/ads/click-to-message?channel=&integration=` (one account) | manage (`ads`) and `ads.meta` visible | create, retry, publish, pause, delete, connect, disconnect: manage; the Facebook connect link of an Instagram login account: super admin |
| Leads | `/ads/leads`, `/ads/leads/create`, `/ads/leads/[id]` | every member, when `ads.meta` is visible | create, edit, delete: membership only |
| Conversions | `/ads/conversions` | view and `ads.google` visible | the Google Ads statistics: view. The page has no Meta card: Conversions has its own section (`docs/conversions.md`) |
| Connections | `/ads/connections`, `/ads/connections/google-ads` | view and at least one of `ads.meta` / `ads.google` visible (the page lists those two); the Google Ads management page is manage-only and stays reachable when `ads.google` is hidden | connect, reconnect, disconnect Ads-wide / Manage Google: manage |
| Campaigns (a tab of Ads) | `/ads/campaigns` | view and at least one ad network visible (the Time rule); not in the sidebar | none: read-only (see "Campaigns tab") |
| Creatives | `/ads/creatives` | view and `ads.meta` visible | none: read-only (see "Creatives (per-creative results)") |
| Audiences, Automation rules ("Soon") | `/ads/audiences`, `/ads/automation-rules` | view and `ads.meta` visible | none: one shared page that says what is coming |

**Lead Ads are membership-only again**, exactly as before the Ads section: no `ads` / `flows` guard on
the routes, actions, queries and private procedures of `facebook-lead-ad-automation`, nor on the
Facebook Ads private reads `listAdAccounts` / `listCustomAudiences` behind the flow editor's custom
audience step (`getAdInsights` too, exactly as on main). The Leads menu item shows for every member
(when `ads.meta` is visible), so the Ads main item shows whenever any Ads page is visible, and a member
with no Ads permission still reaches Ads → Leads. The Tools card follows the same rule. Click-to-Message
is a manage page (`ads`). Public API token scopes (`ads`,
`adsAdmin`) are unchanged.

`/ads` has no page: it redirects to the first page the member may see (a `404` when there is none).
The `(section)/layout.tsx` 404s every Ads page when no Ads page is visible, and each page calls
`requireAdsPage(workspaceId, "<page>")`.

**Navigation.** Ads is a normal main sidebar item. Under `/ads/*` the page gets the shared section menu
(`features/section-menus`, the same one as Automation): a title strip over a column that collapses to an icon rail from
`xl` up (cookie `ads_panel_state`), always the rail from `lg` to `xl`, and one scrollable row below `lg`. The item highlighted there, and whether the menu
shows at all, is `buildAdsMenu(..).activeItemFor(pathname)`: the item's own page, the Leads sub-pages
(`/leads/create`, `/leads/[id]`) and, for a tab, its parent; any other path (`/ads/connections/google-ads`) has
no section menu. While the workspace is scheduled for deletion the items are disabled with the reason in a
tooltip. Menu groups: Overview, Ads, Time, Click-to-Message Ads, Leads; **Resources**: Creatives,
Audiences (soon); **Tracking**: Conversions, Tracking links, Automation rules (soon); **Settings**: Connections.
A "Soon" item
carries a badge, follows the Overview rule (members who can read Ads, hidden with `ads.meta`), is never the first
page `/ads` opens and, like any item, disappears with its group when hidden. The two open one dynamic
page, `ads/(section)/[slug]` (a slug not in `features/ads/lib/ads-soon-pages.ts` is a 404, the guard is
`requireAdsPage`): a full-width card that says it is coming and what the feature will do, no dates. That map is the
one place for their label, description and icon; the menu reads it.

**Campaigns tab.** "Campaigns" is a tab of the Ads page, not a menu item: `AdsPageTabs` (two links, Ads and
Campaigns) sits under the title of `/ads/ad-performance` and `/ads/campaigns`; the Campaigns page is
`ADS_TAB_PAGES` in `ads-menu.ts` (same read rule as Time) and is guarded by `requireAdsPage(.., "campaigns")`
through `buildAdsMenu(..).pageUrls` (a tab is allowed there without being listed). It reads **only our own copy**
of the ad inventory (`AdvertisingAccount/Campaign/AdSet/Ad`, no network call, no numbers: spend and results are
the Ads tab's): `ads.listCampaignTree` (`GET /v1/ads/campaign-tree`, scope `ads`, a read-only token works; the
builder twin `/workspaces/{workspaceId}/ads/campaign-tree`, `workspaceAdsReadMiddleware`) calls
`adsCampaignTreeService.list` (`packages/business/src/ads-campaign-tree`) with the repository
`advertisingTreeRepository` (`packages/database/.../advertising-inventory/tree-repository.ts`).
- One level per call (`campaign`, `adSet`, `ad`), filtered (`q` name or exact network id, `network`, `adAccountId`,
  `status`, `presence`), sorted and paged on the server (`page`, `perPage` up to 100, `total`); an opened row asks
  again with `parentId` = our id of the campaign or ad set (the page opens children 50 at a time, "Show more").
- Scope: every query filters `workspaceId`; networks the tenant hides (`isAdsNetworkHidden`) are never read; Meta and
  TikTok accounts outside the workspace's current account choice (`ads.getSettings` `adAccounts`) are left out of
  rows, counts and the account filter (the stored lifecycle lags a change until the next discovery); a deleted or
  tombstoned account is never listed. A child filter by `parentId` resolves the parent's account first, so a parent
  of another workspace lists nothing.
- Presence: `listed`; `unlisted` ("no longer listed": `tombstonedAt`, the network no longer lists it, it may be
  archived or deleted there) and `deleted` (only the network's own word: tombstoning keeps `status = deleted`).
  The default is "all but deleted"; asking for status `deleted` is not emptied by the default presence.
- The account carries its own `status` (disabled, closed, with issues...): a campaign of an account that cannot deliver
  is not running whatever its own status says; the page offers "Why not running?" for such rows.
- Budget kind is daily, total (`lifetime`), `shared` (Google, with how many campaigns use it) or `none`; spend cap,
  schedule (in the account's time zone), bid and review are what the last sync read; `null` is "none or not
  synced" (some networks and levels never store a schedule or a cap), so an empty cell is a dash that says "none
  set, or not reported", never a made-up 0 and never a sync warning. An ad has no budget, schedule or bid of its own.

**Why is it not running.** A row that is not active (or whose schedule has not started or has ended, or whose
account we lost) has a "Why not running?" entry that opens the reasons: `ads.explainNotRunning`
(`GET /v1/ads/campaign-tree/explain`, scope `ads`, a read-only token works; the builder twin
`/workspaces/{workspaceId}/ads/campaign-tree/explain`) calls `adsNotRunningService.explain`
(`packages/business/src/ads-not-running`). It reads only our copy (the object, the campaign and ad set above it, the
account and the account's inventory sync state) and makes no network call. The answer is `verdict`
(`notDelivering` when a reason is `blocking`, else `noReasonFound`, which does not prove it is running), the
ordered `reasons` and `evaluatedAt` / `lastSyncedAt`. Codes are ours; no network word reaches the screen.
- Order: gone or archived, the object's own switch and the switches above it, review, the account, schedule, budget,
  notes (learning, limited by budget), the state of our copy. A removal an ancestor shows is the ancestor's.
- Only documented words become reasons. Own switch: `configuredStatus` PAUSED (Meta, Google) or DISABLE (TikTok).
  A switch above: the parent row's own switch, or `pausedAbove` when only the object's word says so (Meta
  `CAMPAIGN_PAUSED`/`ADSET_PAUSED`, Google `CAMPAIGN_PAUSED`/`AD_GROUP_PAUSED`, TikTok `*_CAMPAIGN_DISABLE`/
  `*_ADGROUP_DISABLE`); a paused object with neither is `noStoredDetail`, never blamed on a parent.
- Budget used up: TikTok only (`*_BUDGET_EXCEED`, an ad's word is its ad group's; `*_CAMPAIGN_EXCEED` is the
  campaign's; `*_BALANCE_EXCEED` is `balanceTooLow` on the account). Meta and Google store no such signal (spend is
  not in the inventory), so no reason is shown rather than a guess; Google `BUDGET_CONSTRAINED` is the note
  `budgetLimited`.
- Learning phase: Google only (`LEARNING` / `BIDDING_STRATEGY_LEARNING`). Meta has `learning_stage_info` on the ad
  set and TikTok shows a learning stage, but the sync does not store either, so there is no label.
- Schedule: stored start and end dates of the object and its ancestors against the request time (`evaluatedAt`);
  Google falls back to `CAMPAIGN_PENDING` / `ENDED` on campaigns only (an ad group or ad is `PENDING` while its ads
  are in review, which is not a schedule).
- Review: Meta `inReview` blocks; Google `inReview` is a warning (the approval verdict is stored, not the
  review-process word, and an ad under appeal may still serve); TikTok blocks only on the first review
  (`*_STATUS_AUDIT`), a re-audit of a change delivers and is a warning. `NOT_ELIGIBLE` (Google) and TikTok
  `*_PARTIAL_AUDIT_NO_DELIVERY` block whatever else the status says; `LIMITED`, `MISCONFIGURED` and other issue
  words are a `hasIssues` warning.
- Not in this change (draft attention-alerts PR): reasons from open account alerts and the alert's own state; they
  would be added to the same list once those tables are in.
- Honest about the copy: a one-line notice when an account's last sync failed, is late or was cut, and "we are
  copying your ads" (never "no campaigns") while no listed account has been read yet; rows show `lastSyncedAt`.
- Not built here (later PRs): on/off switch and bulk bar, edits, "why not running", insights columns.

**Saved views (Campaigns tab).** `AdsSavedView` (workspace-scoped) keeps a name and the tab's state: `config` =
`level`, `network`, `adAccountId`, `status` (the tab's choice, see `statusFilterOfChoice` for what it asks the list for),
`q`, `sort`, `direction`, `columns` (none stored = every column; the name column is always shown). Paging and open rows are
not part of a view. Public `ads.listSavedViews` / `ads.saveView` / `ads.deleteSavedView` (`/v1/ads/saved-views`, scope
`ads`; writes need a full token) and builder twins call `adsSavedViewService` (`packages/business/src/ads-saved-view`).
- Visibility is derived from `ownerUserId`: NULL = shared (every member who reads Ads sees it), set = personal (only that
  member). Who may do what: a personal view is its owner's only (anyone who may read Ads, `ads` or `analytics`, keeps
  their own, like the report columns); a shared view is created, changed, moved and deleted by members with the `ads`
  key (`superAdmin` included) or a full API token, any of them, not only the author. A token is no member, so it keeps
  shared views only (personal: 422). Another member's personal view is "not found", never "forbidden". A member removed
  from the workspace keeps their personal views (keyed to the user, invisible, back on re-invitation); deleting the
  user or the workspace deletes them.
- Names are trimmed, 1 to 80 characters, unique whatever the case per list (the shared list, and each member's own);
  the unique index decides concurrent creates (409 `savedViewNameTaken`). No fixed cap on the number of views: the list
  is paged (`perPage` up to 100) and the table is drained in bounded batches on workspace purge (`HEAVY_WORKSPACE_TABLES`).
- A change only writes the parts given (a rename never rewrites the config) in the scope the caller read (a view moved or
  deleted in between updates nothing); `expectedUpdatedAt` refuses a change over a newer one (409 `savedViewChanged`).
- Old views still open: each part of a stored config is read on its own; a part that no longer parses (a status or sort
  key we dropped) falls back to its default and is named in `ignored` (the UI says so); known columns are kept. A filter on
  an ad account or network that is not listed any more is kept and applies (it lists nothing), with a notice, because
  dropping it would widen the view to unrelated accounts. Applying a view sets the whole URL state (what it leaves out is
  cleared) on page 1.
- Templates: not copied. A view points at ad accounts and members of one workspace; it is not a tool a seller builds to
  share (AGENTS.md invariant 27: excluded, no adapter entry, no Tools card).

**White-label.** `Tenant.hiddenFeatures` (`ads`, `ads.meta`, `ads.google`), resolved by
`tenantService.resolveHiddenFeatures({ tenantId })` and `lib/workspace/resolve-hidden-features.ts`:

| Hidden | Effect |
|--------|--------|
| `ads` | Main item and every `/ads/*` page 404, except the Google Ads connection page (`/ads/connections/google-ads`), so an existing connection stays manageable; `listConnectionStatuses` is empty |
| `ads.meta` | Overview, Ads, Click-to-Message Ads, Leads, the "Soon" pages (Campaigns stays while another network is visible), their Tools cards (Lead Ads, Click to Message Ads) and the Meta items `adsWide` and `clickToMessage` of `listConnectionStatuses` are hidden |
| `ads.google` | The Conversions page (Google Ads statistics) and `googleAds` in `listConnectionStatuses` are hidden |

It is a UI gate, not authorization, and never stops sync, CAPI or conversions of an already-connected
account. `listConnectionStatuses` resolves the policy itself, so the public API omits hidden kinds too.
The same policy is shown in the admin "Hidden Features" card of `/admin/platform-channels` and
`/manage/platform-channels`.

## Routes and redirects

New pages live in the route group `app/space/[workspaceId]/ads/(section)/`. Legacy compatibility pages
stay outside it so they keep their own rules (`buildRedirectSearch` with `only` / `rename` / `set`,
`features/ads/lib/overview-redirect.ts`).

| Old URL | New URL | Query handling |
|---------|---------|----------------|
| `/ads` | first visible Ads page | none |
| `/dashboard/ads`, `/ads/analytics`, `/ads/connect-accounts` | `/ads/overview` | keeps `from`, `to`; `adAccount` becomes `adAccountId` (absent = all accounts); `channel` / `channels` / `account` / `channelAccount` / `inboxIds` become the Overview's `channel` and `inboxIds` (mapping below); no channel, or the old `all`, is **All channels** (not WhatsApp) |
| `/dashboard/ads/[channel]` | `/ads/overview?channel=<segment>` | same mapping; the segment is the pinned channel; a segment that is not an ads-eligible channel is a 404 |
| `/dashboard/ads/google` | `/ads/conversions` | keeps `from`, `to`, `tz`, `channel`, `action`; the Analytics shared `channels` becomes `channel` when it names exactly one Google channel |
| `/dashboard/ads/conversion-events`, `/ads/conversion-events` | `/conversions/sources` | all params dropped (`docs/conversions.md`) |
| `/messaging-ads`, `/messaging-ads/[channel]` | `/ads/click-to-message?channel=<segment>` | other params (`integration`, `connect_error`, ...) kept; with no `integration` the target is the list filtered to the channel |
| `/fb-lead-ads`, `/fb-lead-ads/create`, `/fb-lead-ads/[id]` | `/ads/leads`, `/ads/leads/create`, `/ads/leads/[id]` | kept |
| `/dashboard/ads/export`, `/ads/analytics/export` (CSV route handlers) | unchanged | none |

Old per-inbox params map to the Overview's `channel` and `inboxIds` (one business call,
`adsAnalyticsService.listInboxIdsOfIntegrations`, a workspace-scoped read over `findInboxIds`):

| Old param | Becomes | Notes |
|-----------|---------|-------|
| pinned channel: path segment, else `channel`, else a `channels` naming exactly one ads-eligible channel | `channel` | always stands; absent, `all`, unknown, several or non-ads channels = no `channel` (All channels, the old default) |
| `inboxIds` | `inboxIds` | kept as is (the view drops unusable ids and says how many); when present nothing below is used |
| `channelAccount` (an integration id of the pinned channel) | `inboxIds=<its inbox>` | without a pinned channel it is dropped (no lookup) |
| `account` (a WhatsApp integration id) | `channel=whatsapp` + `inboxIds=<its inbox>` | only when WhatsApp is pinned or nothing is; never overrides another pinned channel |
| `adAccount` | `adAccountId` | absent = all accounts |

The old precedence is kept, never merged, and the param is chosen before any lookup: `inboxIds`, else
`channelAccount` (an unresolved one means no inbox, never a fallback to `account`), else `account`. Access
is checked as `/ads` does (`resolveAdsPageOrFirst`) before any lookup: a non-member, or a workspace with
no visible Ads page, gets the same 404; a member who cannot see the Overview (e.g. hidden `ads.meta`) is
sent to the first Ads page they can see, with no filters and no lookup. An integration
id that is malformed, not in the workspace, on another channel or whose inbox is gone is dropped: the
redirect never errors and never lands on an old route.

The Analytics section now lists only Contacts, Conversations, Posts and Conversions; the pages moved
into the route group `dashboard/(analytics)/` so `dashboard/ads/*` redirects escape the Analytics layout.

## Overview

`/ads/overview`. Filter row: date presets (default **Last 30 days**, up to 366 days; Lifetime and the long presets are
shown), **Ad account**, **Channel** (filters our counts), **Inbox**, "Last updated".
The Ad account select defaults to **All ad accounts · {currency}** (no `adAccountId` in the URL): one item per
currency of the workspace's accounts, then each account. A workspace with one account shows only it and
requests it explicitly, so it looks and behaves as before. With several currencies and none in the URL the
request carries no `currency` and the select shows the `currency` the server chose. **Inbox** is a
multi-select of the chosen channel's connected inboxes (options loaded server-side by the page through
`inboxService.listAnalyticsFilterOptions`, ads-eligible channels only); it is disabled until a channel is
chosen and cleared when the channel changes. Inboxes in the URL without a channel give their channel;
unknown, disconnected or other-channel ids are dropped (never widened to "all") with a notice. When
every inbox in the URL is dropped nothing is requested: the page shows "These inboxes are not
available" with a button that clears the inbox filter. An inbox filter that matches no ad shows "No ads
with conversations in these inboxes" (never "no ads yet"), and on the Ads page the table's no-match
row (its Clear filters also clears the inboxes) with the unattributed row. With one ad account and an
incomplete account list the Overview keeps asking for All ad accounts, so the incomplete-list notice
shows.
All state is in the URL (`from`, `to`, `adAccountId`, `currency`, `channel`, `inboxIds` (comma list), nuqs parsers in
`schema/ads-overview-search-params.ts`); a missing or reversed range falls back to Last 30
days, a future end is clamped to today, and a range over 366 days keeps its end and starts 365 days
earlier (`resolveAdsRange` returns `clamped: true`; the filter row then shows "Showing the latest 366 days"). Refresh re-applies the current range.

- **Facebook data** cards: Spend, Impressions, Reach, Clicks (all), CTR (all), CPC (all), CPM,
  Messaging conversations started. They come from account-level insights, so a table search never
  changes them. Reach is never summed across ads; it shows "-" with a caption when the report sums
  several ad accounts or is narrowed to inboxes (`totals.reach` null). Amounts use the report's `currency`.
  A report over several accounts lists the accounts left out of the sums (`adAccounts[].included: false`
  with a reason per case) and warns when `accountsComplete` is false (a source that only needs a
  reconnect does not set it: the `someSourcesNeedReconnect` warning and the source's `health` say so).
- **Conversation data** cards: Conversations from ads (including those whose ad is unknown), Cost
  per conversation and, only when there are some, **Conversations from other ads**: conversations of ads
  that are not in the report's ad accounts (`otherAds.conversations`). That card is not part of the
  first two and has no spend, so it never changes the cost per conversation.
- **Chart** "Performance over time" (`getDailyPerformanceReport`) with a link to the Ads page (the
  link keeps the scope). With an inbox filter a caption says spend is the whole ad account's. Each point
  also has `leads`, `purchases` and `otherConversations`; they are lines on the conversations axis
  ("Conversations from other ads" for the last), each drawn only when some day of the range has a count, so a
  healthy page makes no extra request. When the daily read fails or is not ready, its notice stays and the
  conversations-only chart of `adsAPI.getAdConversationsReport` shows under it (requested only then).
- **Conversion delivery** card (`/v1/ads/capi-delivery`) and **Contacts by ad** card
  (`/v1/ads/referral-stats`), unchanged data, now inside the Overview. With an inbox filter the delivery
  card counts by the chosen inboxes' integrations (carried by the page's options, independent of the
  report); the referral card counts the whole channel, so it is hidden whenever the URL selects inboxes (usable or
  not). Both read days in the page's
  timezone (also the CSV `tz`), never the browser's: the report's own (the server-resolved one: the
  account's, the summed accounts' shared one, else the workspace's), and before there is a report (or when
  it is blocked) the chosen account's, the one every account shares, else the workspace's
  (`resolveScopeTimezone`, with `requireAdsPage` passing the workspace's). Only the accounts of the currency in
  use count: the chosen currency, else the default one (most accounts, a tie alphabetically first:
  `defaultCurrencyOf`, one pure function the server and the page share). They wait only while the page loads.
- Action **Retarget** (manage, `ads`) opens the existing dialog. It requires a **Channel** when the
  filter is All channels. It follows the Inbox filter (see "Actions and the Inbox filter"). Its range is sent as
  instants in the page's timezone (start of the first day to the last millisecond of the last), so the last day counts in full.
  It needs the workspace-wide Meta connection (a `workspace` source with health `connected`; the dialog and its
  sync read only that connection's ad accounts, never a channel's own), not a ready report: it is also offered
  when the report is blocked, the account list has at least one account and that connection is connected. A
  ready report decides from its own `sources`.
- **Conversations without Facebook data.** When the report is blocked by a state that only means Facebook
  data cannot be read (not connected, reconnect required, ad account not found, too large, unavailable,
  failed, no ads yet), the panel stays and a note says the counts below are from all ads in the inboxes
  (they are not narrowed to the ad account). Under it: a **Conversation data** card with Conversations
  from ads and the "Performance over time" chart with conversations (and leads and purchases when any
  day has some; no spend bars, no left axis). Leads or purchases without conversations still show it.
  They read `adsAPI.getAdConversationsReport` (`/workspaces/{workspaceId}/ads/reports/conversations`, the private
  twin of `/v1/ads/reports/conversations`: our own data, no Meta call), with the Channel and Inbox filters. No
  section shows when there are no conversations, and none for `rangeTooOld` (the panel asks for a later start date), "no
  ads match the filters" (the report was fine) or an unusable inbox selection (`hasConversationsFallback`).

Only a connection problem shows as a state panel (below); data that is degraded but usable shows as a
warning above the cards.

## Ads (per-ad statistics)

`/ads/ad-performance` is one report page over `ads.getAttributedAds` (see "Per-ad and per-campaign report"), for every network. A level switch picks **Campaigns**, **Ad sets** (Google: ad groups) or **Ads**; the filter row, search, sortable headers (`aria-sort`, missing values last), page size 25 / 50 / 100 and the page are in the URL.

- **Filters.** Status (`status`, default `allButDeleted`, the five choices, On, Off and Deleted with their `statusCounts`, e.g. "Off (108)"), **Ad account** (`account` → `adAccountId`) and the existing network, channel, inbox, campaign and ad set filters. Status is kept when the date changes, resets the page when changed, and is part of Clear filters, Back and reload; a malformed value falls back to the default. The ad account picker lists the workspace's selected Meta accounts (`ads.listReportingAdAccounts`), shows whenever there is at least one or a selection exists (one account still differs from "all": all also has other networks and fact-only rows), is disabled while the list loads, on error or incomplete, and is disabled and cleared with a non-Meta network; clearing is always possible ("Clear ad account"), a saved id no longer listed shows as its id, and changing the account clears the campaign and ad set drill filters. An empty result while other statuses have rows says so and offers **Show all**. The inbox filter of a Messenger inbox is its Page (see "Narrowed by `channel` or `inboxIds`"). The print summary lists the account and the status.
- **Counted from.** When a range starts before the counting start, the page says from when each family is counted (conversations and phone numbers, orders) and which range is not counted at all; it makes no claim about the network's numbers, whose own warnings stay.
- **Creative.** `creative` in the URL is `creativeId` of `ads.getAttributedAds` (ad level, Meta only): the page then lists only the ads that use that creative and shows "Creative: <name>" with **Remove** (the name is read from the rows, else the id). It is what the Creatives page's "n ads" link opens (`level=ad`, `account`, `creative`, `status=all`, the same dates, channel and inboxes). Another level, a non-Meta network or another ad account drops it. Each ad row carries `creativeId` and `creativeName` (the creative Meta lists on the ad now; null when Meta did not return it, on other networks and on campaign and ad set rows).

- **Two column groups.** Our own numbers (white columns: conversations, phones, new/closed/unknown orders, close rate, revenue) and the network's own delivery (blue columns: spend, impressions, reach, clicks, CPC, CTR, CPM). The totals row keeps the same two groups.
- **No network data shows "-".** A row the network has no numbers for (a network not connected, an ad the network does not list) shows "-" in the blue columns, never 0; a column a network does not have at that level (Google reach below campaigns or over 92 days, Google budget remaining) is "-" with the reason on hover.
- **Google.** Campaigns open their ad groups, ad groups their ads; a Performance Max campaign has nothing under it and says so. Google's own columns Conversions, Conversion value and All conversions are in the columns drawer. A shared budget says how many campaigns use it. A number of a family that is not counted at all in the range (counting starts after it) is also "-"; a range that starts before the counting start shows the part counted from it, with a notice.
- **Clicks, CTR and CPC totals** show only when the report covers one network; across networks the totals row leaves them "-". Spend and the other sums are added per currency, never across currencies.
- **Whole-day notice.** The range is widened to whole days of the workspace timezone; the page says so when it changed the range.
- **Info tip** next to the headers explains the difference between our numbers and the network's.
- **Unknown rows.** `Ad unknown` and `Campaign unknown` are ordinary rows (conversations whose ad or campaign could not be read), pageable and sortable like the others.
- **Campaign of a row.** The network's current campaign of the ad when it lists it, otherwise the campaign the click stored when the contact clicked.
- **Row menu** for members who manage contacts: **See contacts who clicked this ad** opens the contacts list filtered by the exact `adClick` selector (see `docs/contact-activity.md`, "Clicked ad"). It counts contacts with a click inside the range, which can differ from the row's outcome counts: an outcome's click can be up to 7 days before the range.
- **Not on this page any more:** the older procedures' own status filter (`ads.getAdPerformanceReport`; this page filters by `status` of `ads.getAttributedAds`), the "Not attributed to an ad" footer, "Other ads with conversations" and `snapshotId`. They belong to the older Meta-only procedures (`ads.getAdPerformanceReport` and the conversation fallback), which stay in the public API for callers; the page no longer reads them.

In a report over several ad accounts each row's Ads Manager link uses its own `adAccountId`.

The header has **Export conversations** and, when the channel filter has a channel action, **Send WhatsApp
broadcast** (members who manage and can open Broadcasts): the same link as the row action without an ad, so
it reaches every WhatsApp ad contact of the range. Both follow the Inbox selection (one link, or a dropdown
with one item per selected inbox).

Row menu for members who manage (`ads`): **Retarget**, and **Send WhatsApp broadcast** when the page's channel filter is
WhatsApp (`CHANNEL_ROW_ACTIONS` is keyed on the filter); every row also links to Ads Manager. The action
**Export conversations** (`ads.analytics.export.conversations`, route handler, `ads`) follows the Inbox filter too.
It reads days in the page's timezone (the report's own, else the one `resolveScopeTimezone` gives) and is shown
when the report is ready or Facebook data cannot be read (the same states as the Overview's conversation
section), so a workspace with no Meta connection can still export.

When Facebook data cannot be read (same states as the Overview), the panel stays and, below it, a simple table
lists the ads that have conversations (`adsAPI.getAdConversationsReport`, at most 500): ad ID and
conversations, most first (50 rows, Load more adds 50), with **Not attributed to an ad** last and without a row menu. The row menu has the
same WhatsApp broadcast rule as above and Retarget when the workspace-wide Meta connection works. Nothing shows when
there are no conversations.

#### Actions and the Inbox filter

Retarget, the WhatsApp broadcast row action and Export conversations never act on anything broader than the
Inbox selection (`selectedInboxes` of `useAdsReportScope`: none keeps the channel, one is used as is, several ask which), and use
only the existing single-integration fields (no worker, job or contact-filter change):

| Inboxes selected | Retarget | WhatsApp broadcast | Export conversations |
|------------------|----------|--------------------|----------------------|
| none | whole channel (unchanged) | one item, no integration | one link, channel-wide |
| one | its integration id (`integration<Channel>Id`) | one item with `integrationWhatsappId` | one link with `integration<Channel>Id` |
| several | required **Inbox** select limited to the selection; submit stays disabled until one is picked | submenu, one item per selected inbox | dropdown, one item (one file) per selected inbox |

An open Retarget dialog is closed whenever the channel, the selected inboxes or the selection's validity
change (`useRetargetDialogState`), is not rendered for an unusable selection, and refuses to submit when
the selected inboxes are not of its channel.

Permissions are unchanged (`canManage` for Retarget and CSV; the broadcast also needs `canBroadcast`). The
server side does not reject a foreign integration id, it scopes it: the contact and export queries filter
by `workspaceId` and by the integration, so an id outside the workspace matches nothing.

### How the report is built

`adsAnalyticsService.getAdPerformanceReport` (`ad-performance-report.ts`):

1. **Reporting sources** (`reporting-sources.ts`). Every credential of the workspace is enumerated (the
   Ads-wide connection and every channel's Click-to-Message connection, with its Page / Instagram /
   WhatsApp label, in one joined query), invalid rows included but never called. A source whose stored
   `auth.expiresAt` is past counts as `reconnectRequired` without a Graph call. Each healthy source's
   ad accounts are listed (concurrency 5) and merged into `adAccountId -> candidate sources`.
2. **Read order for an account**: the healthy Ads-wide connection first, then channel connections by
   channel then connection id. Failover is narrow: a `tokenInvalid` answer conditionally invalidates
   that source and tries the next; "account not accessible" / missing permission marks the (source,
   account) pair unavailable for this request and tries the next without invalidating the token;
   throttle answers do **not** fail over (limits are per ad account and per app); a provider outage
   serves stale data.
3. **Snapshot** (built once per key and coalesced): the ad inventory (every status except ARCHIVED and
   DELETED; ads that only appear in insights or in our counts are status-resolved with the batched,
   account-scoped `id IN` lookup, 50 per chunk), `level=ad` insights, `level=account` insights and
   **our counts** (one `countConversationsByAd` call for the whole range, not restricted to ad ids: conversations of ads that are in no row go to `otherAds`; conversations only, no conversion-event history read, so the raw-history limit does not apply). The funnel receives the
   exact UTC instants of the requested days **in the ad account's timezone** while Meta receives the
   unchanged date keys. A row exists for every ad in inventory or insights; an ad with no insights row
   shows `0` delivery and `hadDelivery: false`, and optional fields Meta did not send (reach,
   conversations started) are `null`. Ratios are `null` when the denominator is 0.
4. **Search, status filter, sort and paging** run on the snapshot, in that order, server side. Sorting
   puts missing values last and breaks ties by `adId`. The default status set is every ad that is not
   deleted and not archived, **plus** archived ads that had delivery or conversations in the range;
   deleted ads with activity show under the "Deleted" filter (their spend is still in the account-level
   cards). `unknown` is the status of an ad with delivery whose status Meta did not return; it shows by
   default and is not a filter value.

The snapshot key is `(workspaceId, network, adAccountId, from, to, conversationChannel, fieldsVersion,
sourcesFingerprint)`. `sourcesFingerprint` is recomputed from the database on every request, so a
connect, reconnect, invalidation, disconnect or the cascade deletion of a channel integration changes
the key; there is no invalidation hook to miss. The `snapshotId` is server-generated and is only ever
resolved together with the full authenticated key: another workspace's id, an expired id or a mismatch
on any part rebuilds and returns a new id. Pass the returned `snapshotId` back for another page, sort
or search: it costs no Meta call.

### States and warnings

The report is a union on `state`; every non-`ready` outcome is a normal `200` an agent can branch on.

| `state` | Meaning | UI |
|---------|---------|----|
| `ready` | Data, plus `warnings[]` | Table / cards |
| `notConnected` | The workspace has no reporting source | "Connect Meta" (manage) or "Ask an admin with Ads access" (view only) |
| `reconnectRequired` | Sources exist but none can be used (expired, invalid, no permission) | "Reconnect" |
| `adAccountNotFound` | Every healthy source answered that it cannot read the account, the user of a healthy connection has no ad account, or **access is limited** (permission missing on every source) | "Ad account not found", choose another |
| `tooLarge` + `reason` | `rangeTooLong` (more than 366 days), `tooMuchData` (Meta answered "reduce the amount of data"), `tooManyAds` (a read hit the row cap) | "Report too large": a shorter range (and "View the last 7 days") for `rangeTooLong` / `tooMuchData`; `tooManyAds` does not depend on the range, so with All ad accounts the advice is to choose one ad account and with one chosen it says the account has too many ads (no range button) |
| `unavailable` + `reason` (+ `retryAfterSeconds`) | `accountThrottled`, `appThrottled`, `providerUnavailable`, or `rateLimited` (this workspace built too many reports in the last minute) | "Temporarily unavailable, try again in about N minutes" (default 5) |

`warnings[]` (`ready` only): `accountThrottled`, `appThrottled`, `providerUnavailable`, `rateLimited`,
`someSourcesNeedReconnect`, each with an optional `retryAfterSeconds`. While Meta is rate limiting, a
stale copy is served as `ready` with `isStale: true` and a warning, and `dataAsOf` says how old it is.
The daily (Overview chart) report does the same: a stale chart is refreshed in the request, and when that
refresh fails (gate, spent build budget, provider) the stale points are served with the matching warning
(`rateLimited`, `providerUnavailable`, a throttle code); the chart card shows its own notice and `dataAsOf`.

When a state only means Facebook data cannot be read, the Overview and Ads pages still show the conversation
counts, the conversations export and the WhatsApp broadcast shortcut (see "Conversations without Facebook data"
under Overview); `rangeTooOld`, "no ads match the filters" and an unusable inbox selection do not.

The page-level outcome (`resolveReportOutcome`) also shows: "no ads yet" for an account with no ads,
"no ads match the filters", and a retryable "Couldn't load statistics" when the accounts list or the
report query itself fails (Retry refetches that one query).

A range that starts before today minus 37 calendar months (Meta Insights limit) is a **4xx `rangeTooOld`**,
checked before any Meta call, not a `state`.

### Limits

| Limit | Value | Where |
|-------|-------|-------|
| Range | 366 inclusive days | `MAX_ADS_ANALYTICS_RANGE_DAYS`; `from <= to`; a `from` older than today minus 37 calendar months (Meta Insights limit) is a 400 `rangeTooOld` whose text says 37 months. A two-year-old range is valid: the conversation counts have no 13-month limit |
| Rows per Meta read | 10,000 (a reader fetches `limit + 1` and flags `truncated`) | `REPORTING_MAX_ROWS` (`integrations/facebook-ads/src/constants.ts`); over it the report is `tooLarge: tooManyAds` |
| Page size | default 25, max 100 | `perPage` |
| Search | 100 characters | `MAX_SEARCH_LENGTH` |
| Serialized snapshot | 8 MiB, measured while building | `MAX_SNAPSHOT_BYTES`; over it `tooLarge: tooMuchData`; decided **before** anything is cached, never a partial table labelled complete |
| Snapshots per workspace | 40 and 32 MiB total (oldest evicted); ad reports and Overview charts share them | `ad-performance-snapshot-store.ts` |
| Snapshot freshness | 15 minutes (`SNAPSHOT_FRESH_MS`); retained 30 minutes (twice the fresh window; the second half only serves stale when a rebuild is blocked or fails). A snapshot may set its own `freshForMs` and is then retained twice that: the Google campaign copy is fresh 60 minutes, retained 2 hours | same |
| Report builds | 10 per 60 s per workspace, shared by the ad report and the daily (Overview chart) report, then `unavailable: rateLimited` | `BUILDS_PER_WINDOW` |
| Throttle gate | Meta's retry hint, default 5 min, capped at 1 hour | `throttle-gate.ts` |

## Creatives (per-creative results)

`/ads/creatives` is a read-only page over `ads.listCreatives` (builder twin `adsAPI.listCreatives`, both call `listAdsCreatives` in `packages/business/src/ads-creatives/service.ts`). It shows the creatives the ads of **one Meta ad account** use now, each with its image and text and the summed results of its ads over the range, best first by the result the seller picks. Meta is the only source (Google and TikTok have none). Visible to members who read Ads when `ads.meta` is visible (the Overview rule).

- **What a creative is.** Meta's CURRENT creative on an ad (Meta exposes an ad's current creative, not its history). Creatives no ad uses and ads Meta no longer returns (deleted ads) are not listed; the page says so in a hint. Ads Meta lists but whose creative it did not return are not in any creative and not in `totals`: `adsWithoutCreative { count, spend }` (spend in the account's currency), shown as a note under the cards with the spend in the same sentence. Several ads can share one creative: the card has all of them (`ads.count`, the first 20 by spend in `ads.items`).
- **One account per view.** `adAccountId` is required (the picker has no "all accounts"; the URL `account` is remembered, the default is the first reporting account). It must be one of the workspace's selected accounts, else `adAccountNotFound`. The per-ad report is built for that one account only (`buildAdsAttributedAds`, level `ad`, Meta, with the range, `channel`, `inboxIds` and `phoneCountMode`; no status, search or creative filter goes down), so the scope and counting are those of `ads.getAttributedAds` (see "Per-ad, ad set and campaign report"): whole days of the workspace timezone, newest click within 7 days, each family counted from its own `countedFrom`, the inbox rule of a Messenger inbox is its Page.
- **Numbers.** `metrics` are Meta's, summed over the creative's scoped ads in the account's currency (ratios recomputed from the sums, `source.metricBasis` is `summedAds`; reach and frequency are not given because they cannot be added). `ours` are ours (conversations, phones, orders, revenue by currency, close rate), never mixed with Meta's. `phones` follow `phoneCountMode`: `perMessage` and `perAdClick` are summed over ads, `perContact` is not additive (`ours.phones` null, `phonesUnavailable: perContactNotAdditive`). `ours.costPerConversation` is spend over our conversations and only has a value when our conversations are counted for the whole range and the workspace timezone is the account's (alias-safe compare), else null with `reason` `partlyCounted`, `timezoneMismatch` or `noConversations`. `totals` use the same function over every creative that matches search and status.
- **State, status, search.** `state` comes from the creative's ads after grouping: `on` when any ad is on (Meta active, in review, rejected or with issues), `off` when every ad is paused, archived or deleted, `unknown` otherwise. Order of work: group, **search** (the creative's or its ads' names and ids; the text is not searched), `statusCounts` (`{ on, off, unknown }` over the search matches whatever `status` is), the **status** filter (`allButDeleted` default = every creative except those whose ads are all deleted, `on`, `off`, `all`; `unknown` is in `allButDeleted` and `all` only), totals, sort, page. The page's status select shows the counts on On and Off.
- **Sort.** `sortBy` keys: `spend`, `impressions`, `ctr`, `linkCtr`, `cpc`, `cpm`, `conversations`, `costPerConversation`, `closedOrders`, `revenue`, `messagingConversationsStarted` (the table is `CREATIVE_RANKING_RULES` in `ranking.ts`; the page reads it, never copies it). Best first by default (cost keys ascending, the others descending; `sortDirection` flips it, the page has a direction button whose name says the current direction), nulls last in both directions, ties by `creativeId`. The ratio keys (`ctr`, `linkCtr`, `cpc`, `cpm`, `costPerConversation`) rank only creatives with at least **1,000 impressions** in the range (`rankRule.minImpressions`); the others follow with `rankEligible: false` (`rankReason: notEnoughData`). A creative with no value for the key (not counted, nothing to divide by, no revenue in `sortCurrency`) is never ranked either: `rankEligible: false`, `rankReason: noValue` (checked first), after the too-few-impressions ones. The server's order is ranked, too few impressions, no value (each in the chosen direction); the page lists every unranked creative in one group "Not enough data" after the ranked ones, whose text names both reasons (only "no value" for a key with no impression rule), and each card keeps its own missing reason. `revenue` compares in one currency: `sortCurrency` is required (the API refuses it without), the page offers the currencies in `totals.ours.revenueByCurrency`, puts the choice in the URL (`sortCurrency`) and disables the revenue sort, with a hint, when no creative has revenue. Each card shows the sorted metric (marked) beside spend, conversations, cost per conversation and CTR; a value that is missing shows "-" with its reason.
- **Fatigue** (`fatigue`, `fatigue.ts`, one rule table `CREATIVE_FATIGUE_RULES`, `ruleVersion` 1). A falling CTR flag that is current, not bound to the range: two complete 7-day windows ending **yesterday** in the account's timezone (calendar arithmetic, a clock change never moves a boundary), from our stored daily numbers of the creative's scoped ads only (never a live Meta read; `decideStoredRange` must say both windows are covered). `wearingOut` when both windows have at least 2,000 impressions, the earlier window has clicks and the all-click CTR fell by 30 % or more (exact integer arithmetic). Otherwise `steady`, or `unknown` with `reason`: `notCovered` (stored days do not cover both windows, the stored read is switched off, or the store failed), `stale` (the stored days are late), `missingMetrics` (a stored day has no clicks or impressions: a partial sum never becomes a CTR; a day with no stored row is a real zero), `notEnoughImpressions`, `noBaselineClicks`. The card shows "Losing effectiveness" with a tooltip of both CTRs, impressions and windows; an unknown trend is a muted line with its reason; steady shows nothing.
- **Content and the details read.** Only the page's creatives (at most 48, default 24) are looked up on Meta, in ONE lookup of their representative ads (the highest-spend ad that is not deleted, else the top spender): the batched account-scoped `id IN` read of `listAdsByIds` with `creative.thumbnail_width(320).thumbnail_height(320){...}` (the modifier is the only form Meta honours; a wrong one is silently ignored, so the exact string is pinned in a test). No per-ad or per-creative call. A returned creative id that differs from the group's is `detailsStatus: creativeChanged` (nothing attached, nothing cached); an ad Meta no longer returns is `notFound`.
  - **Cache.** Each creative's content is cached 30 minutes in Redis (`distributedStore`, never the database) under workspace, ad account, sources fingerprint, fields version, thumbnail size and creative id, so two workspaces, accounts or creatives never share an entry. A store failure reads as a miss.
  - **Admission.** The account's and the app's throttle gates are asked before EVERY physical request of the chain (`onAttempt`), and the workspace's report-build budget (the same 10 per 60 s as the reports) is taken once per chain, across failover. A per-account Redis lock (60 s TTL) allows one details chain per account: a second request waits up to 3 s, then serves what is cached with placeholders and `detailsWarning.reason: busy`. The chain stops (the rest of the page is `busy`) when less than one Graph request timeout (30 s) is left on the 60 s lock, checked last, right before each request is sent, and nothing is cached after the lock time has passed. A refusal or failure never fails the page: the cards keep their numbers with `detailsStatus: notLoaded` and `detailsWarning` (`accountThrottled`, `appThrottled`, `rateLimited`, `providerUnavailable`, `reconnectRequired`, `adAccountNotFound`, `busy`, with `retryAfterSeconds` when known).
- **Format and image.** `format` is the first that applies of `dynamic` (an asset feed; `assetCounts` of images, videos, bodies, titles, not combinations), `carousel` (child attachments), `video`, `image`, `text` (text only), `unknown`. The image is the full image Meta gives, else the story's picture, else Meta's thumbnail, and only an `https` URL is kept. A share post can have only a tiny thumbnail (down to 21x21): it is still format `image` with its `thumbnailUrl`. The text is the body, else the story's message (else a dynamic creative's first body); the title is the title, else the story's name. The URLs are transient and can stop working. The card uses a plain `<img>` on purpose (https only, 320 px explicit size, lazy, no referrer, alt = the name), an image smaller than 200 px keeps its own size on a neutral background, and an image under 64 px, a missing, non-https or failing one is the "no image" placeholder (remembered per URL, no retry).
- **States.** The answer is a union on `state`, always 200: `ready`, `notConnected`, `reconnectRequired`, `adAccountNotFound` (no connection sees the account, or it is not a selected account), `tooLarge` (`tooManyRows`, `rangeTooLong`, `tooManyAds`, `tooMuchData`), `unavailable` (+ `retryAfterSeconds`); a stale but usable snapshot is `ready` with `isStale`, and `source.insights` keeps the stored-numbers provenance (`isDelayed` shows the same late-numbers notice as the Ads tab, also on a fresh snapshot built from late stored days). The page also shows: a skeleton while loading (never numbers of other filters), "no ad accounts selected" with a link to Connections, "no creatives", "no match" with Clear filters, the counted-from and whole-days notices of the Ads tab, and a banner for `detailsWarning` with the cards still shown.
- **Layout.** A responsive grid of at most four columns (one on a phone); a card has the image with its format badge, the name, two lines of text (full text in its `title`), the state chip, the trend, the metrics and an "n ads" link to the Ads tab filtered by creative (`/ads/ad-performance?level=ad&account=<id>&creative=<id>&status=all` with the same dates, channel and inboxes; `status=all` because the card counts every ad of the creative, deleted ones too, while the Ads tab's default hides deleted ads). URL state: `account`, `from`, `to`, `status`, `channel`, `inboxIds`, `q`, `sort`, `dir`, `sortCurrency`, `page`; a malformed value falls back to its default. The page size is the server's 24.
- **Limits.** Creatives whose ads Meta does not list are absent; per-asset results of a dynamic creative are not given; there is no upload, preview, library, creative test or editing here.

## Caching, throttling and concurrency

- **Stale-while-revalidate** (`packages/business/src/swr-cache.ts`, `getOrRevalidate`): cold misses are
  coalesced, stale data is served with `dataAsOf` and `isStale`. Source account lists are cached for 1 hour (stale after
  5 minutes) per source `(id, auth hash)`; the account details for 1 hour; the ad inventory (up to 10,000 rows, one
  entry per account) for 10 minutes (its TTL is its freshness window, so it is never served stale; a cold caller
  that loses the lock wait re-reads the cache before failing, and the inventory waits up to 60 s). The
  range-keyed reads (ad insights, account insights, daily insights) are **not cached**: they are read on every
  build, through the same throttle gates, and live in the report snapshot. The Overview chart is a snapshot of
  its own (same store, same coalescing), built from the ad report's snapshot of the same input.
- **Refresh does not bypass the cache.** The Refresh button re-reads the cached snapshot, which stays fresh for
  15 minutes (Meta itself refreshes insights about every 15 minutes), so it cannot return newer numbers inside that
  window. This protects the Meta rate limits and is intentional.
- **Report builds** use a report-specific renewable lock (30 s TTL renewed every 10 s): the winner builds,
  waiters poll for its result up to 60 s, then return `unavailable: providerUnavailable` (with stale
  data when there is some). The generic helper waits only 20 s, which is too short for a full build.
- **Throttle gates** (Redis `ads:throttle:meta:...`): every Meta call on the report path checks them
  first, and a paged read (insights, inventory, batched ad-status lookups) checks them again before every
  page or id chunk: a gate opened mid-read ends it as `blocked` and nothing partial is cached. Account-level throttle answers (codes 80000/80004/17/613 with the ad-account subcode) open a
  key per (network, business use case, ad account); app-level answers (code 4) open one app key. With a
  gate open the report serves stale data with a warning, or `unavailable` on a cold cache. A gate is
  protection, not a dependency: a Redis failure never blocks a read. Honest limit: requests that start
  concurrently before the first throttle answer can each call Meta once per snapshot key. Meta
  throttling is never retried by the HTTP client; 5xx and 408 still are.
- **Error classes** (`classifyAdsProviderError`): `tokenInvalid` (190), `accountThrottled`,
  `appThrottled`, `accessTierLimited` / `permissionMissing` (never invalidate a token), `dataTooLarge`,
  `invalidRequest`, `providerUnavailable`.
- **Conditional invalidation.** Every path that marks a connection invalid (graph reads, the
  messaging-ads mutations, the retarget and custom-audience workers, decrypt failures) passes the
  exact encrypted `auth` value it read (`metaAdsGrantRepository.markInvalidIfUnchanged`, one method for the three holder tables), so a late 190
  from an old token cannot invalidate a token that was reconnected in the meantime. The unconditional
  `markInvalid` no longer exists. Caches are invalidated only when the update happened.
- **Cache tags** (`facebookAdsCacheTags`): `lists` and `insights` per workspace, dropped when the
  Ads-wide connection is marked invalid (only if the conditional update happened) and on disconnect.

## Click-to-Message Ads and Leads

Both pages are the existing tools moved in place; their data model, worker jobs and public API are
unchanged (`docs/ads-conversion-tracking.md`).

- **Click-to-Message Ads, the list** (`/ads/click-to-message`): every ads-eligible channel integration of the
  workspace in one table, like Conversions → Destinations: chips (All, WhatsApp, Messenger, Instagram, with
  counts) and a name search, both in the URL (`?channel=`, `?q=`; old `?channel=` links open the filtered
  list) and applied on the client, since every row is loaded. Columns: account (page picture, name, channel),
  status (Connected, Reconnect required, Not connected; under the name on a phone) and the row's actions:
  Connect, or Manage ads (opens the account) / Reconnect with Disconnect (the shared confirmation, with the
  Ads description; it also refreshes the cached reports). An
  Instagram account connected through native login cannot run these ads: its row says so and only a super
  admin gets the "Connect via Facebook" link, no connect button. A workspace with no integration shows one
  empty state (the channel-settings button for super admins only). `?connect_error=` is shown on the list and
  on the detail. The rows come from `adsAnalyticsService.listMessagingAdsIntegrations`: the `clickToMessage` items of
  `listConnectionStatuses` (`{ channel, integrationId, inboxId, label, status }`, no secrets), the same
  rows the public API returns. They come from one read per channel table (three) plus one read of the
  workspace's channel connections, no Graph call and no per-row query; status uses the stored-health rule
  of the reports (`storedHealth`: an invalid, undecryptable or expired token is `reconnectRequired`).
- **Click-to-Message Ads, one account** (`?channel=&integration=`): a link back to the list, the account's
  picture and name, then the ads box: "+ Create ad", the campaign table with Retry (creation failed), Publish
  (enabled once the ad is created, existing confirm dialog), Pause, View on Meta and **Delete** (a new confirm
  dialog; the row menu opens in a portal so the scrolling table does not clip it), insights. An id that is
  not an account of this workspace and channel (or an Instagram login account) redirects to the list, never
  to another account; an `integration` without `channel` is read as WhatsApp. Connect / reconnect /
  disconnect need `ads`, like the page itself (one hook, `useMessagingAdsConnection`, for the rows and the
  box). Disconnect shows the shared dialog: it removes this connection, and Meta's `ads_management` /
  `ads_read` permissions are revoked for that Facebook user only when no other connection still uses
  them; other permissions are never revoked.
- **Leads** (`/ads/leads`): Facebook Lead Ads automations. Open to every member (membership only).
- **Creator partnership ads** (Instagram account page: "Promote a creator post"; `docs` of Meta: Partnership Ads
  API). A brand promotes a creator's Instagram post (paid partnership label, Collab, tag) as a PAUSED ad.
  The list is Meta's Content Discovery API, `GET /{business-id}/partnership-ads-advertisable-content` with the
  channel's `ig_user_id` and `fb_page_id`; the business id is the `business` of the chosen ad account (an
  account no Business Manager owns answers `partnershipBusinessMissing`, 422). Create =
  `partnershipAdService.createDraft`: the post is looked up again by `content_ids` (only `AD_READY` posts are
  accepted, else `partnershipContentNotAdvertisable`, 422), the `MessagingAdOperation` row is stored
  (`kind = partnership`, `partnershipInput`, `input` null; check `MessagingAdOperation_kind_input_check`) before
  the first Graph POST, then campaign (`OUTCOME_ENGAGEMENT`, the shared `ensureCampaign`), ad set (PAUSED,
  `POST_ENGAGEMENT` / `IMPRESSIONS`), creative (`object_id`, `source_instagram_media_id`,
  `facebook_branded_content.sponsor_page_id`, `instagram_branded_content.sponsor_id`,
  `branded_content.ad_format = 1`) and the shared `ensureAd`. Retry, publish, pause, delete and the list are the
  Click-to-Message ones (a partnership row has no stored image). Without the creator's permission Meta
  keeps the ad in pending delivery; that is not an error. The extra scopes `instagram_branded_content_ads_brand`
  and `business_management` (`PARTNERSHIP_ADS_SCOPES`) are requested only by `connectPartnershipAdsAction`:
  a reconnect (`auth_type=rerequest`) of the Instagram ads connection that requests the Instagram scope set plus
  the extras; Meta prompts only for the ones not yet granted. Before Content Discovery (list and create) `GET /me/permissions` is read and a missing `PARTNERSHIP_ADS_SCOPES` entry throws `adsReconnectRequired` at once (a failed read only logs a warning and the content call goes on). They are never in `FACEBOOK_ADS_SCOPES`. When Meta's own error says a
  permission is missing (`metaAdsCapability` = reconnect) the call throws `adsReconnectRequired` (409,
  `data.network`) outside `withTokenInvalidation`, so an invalid token still marks the connection invalid; the
  dialog (and a failed row action in the table) shows "Reconnect" and keeps what was typed in `sessionStorage` (per workspace
  and channel) across the OAuth round trip. The builder's create (the dialog's twin) takes an optional `idempotencyKey` (1 to 128 characters; the dialog
  keeps a UUID in its draft and makes a new one on any edit); the public `ads.createPartnershipAd` has none of
  its own: the standard `Idempotency-Key` header is stored as a durable key (a credential-scoped `header:` digest that can never equal a dialog UUID), so a retry after a failed create resumes the same ad. `MessagingAdOperation.idempotencyKey` has a
  unique index on `(workspaceId, idempotencyKey)` where it is not null. A repeat with the same key and request
  returns that ad, resuming it when its creation failed, or when an unfinished creation has been idle for more than 10 minutes (its process stopped; `ads.retryCampaign` resumes such a creation too) (if another call wins the retry, the row as it is now is
  returned), never a second ad tree; the same key with another request (post, ad account, name, budget,
  targeting or channel) answers `partnershipIdempotencyKeyReused` (409). A key of another workspace never
  matches. The ad account's business id is cached in Redis for 5 minutes. The resource has a `kind` (`messaging` or `partnership`). Public API: `ads.listPartnershipContent` (GET
  `/v1/ads/partnership-content`) and `ads.createPartnershipAd` (POST `/v1/ads/partnership-ads`), scope `ads`.
  Needs Advanced Access + App Review for `instagram_branded_content_ads_brand` before anyone outside the app's
  roles can use it. Unverified against a live account: the ad set has no `destination_type` / `promoted_object`
  (the partnership guides show no ad set body), and the query encoding of `platform_types` / `content_ids` /
  `permalinks` / `ad_codes`.
  - **Find one post by link or code.** `ads.listPartnershipContent` also takes `permalinks` (Instagram post links,
    max 50) or `adCodes` (partnership ad codes, max 50): Meta's "direct lookup" parameters, one kind per request
    and never with `after` (the schema refuses both together); the integration sends only that one parameter,
    without `platform_types`/`limit`/`after`. The dialog has one input above the list ("paste a post link or
    partnership ad code", `parsePartnershipLookup` cuts a link to `https://www.instagram.com/<path>/`); the result
    replaces the list until Clear.
  - **Budget in the currency's own unit.** `createPartnershipAd.adSet` takes `dailyBudgetAmount` (a decimal string
    in the ad account's currency: `"50000"` VND, `"10.5"` USD) or the older `dailyBudgetMinorUnits`; when both are
    sent the amount wins; one of the two is required. `partnershipAdService.createDraft` converts once
    (`resolveBudget`, using the cached ad account currency and `metaMajorToMinor`, which follows Meta's currency
    offsets: 1 for `OFFSET_ONE_CURRENCIES`, else 100) and stores and compares the minor units, so the idempotency
    check sees the same request. More decimals than the currency has answers `partnershipBudgetInvalid` (422),
    never a rounded budget. The dialog types the amount (`dailyBudgetAmount` in its sessionStorage draft).
  - **Ad account readiness (both create paths).** Before the first Meta write, `assertAdAccountReady`
    (`messaging-ads/create-steps.ts`) reads the ad account fresh (`forceRefresh`, so a seller who just added a
    payment method is not blocked by the cache) and `adAccountBlockerOf` (`messaging-ads/account-blocker.ts`)
    answers why it cannot run a new ad, or null. It runs on every create and retry of a Click-to-Message and a
    partnership ad (an idempotent replay of an ad that already exists is not checked), before the operation row
    is written, so nothing is left half-created on Meta. A blocked account throws `adAccountNotReady` (422,
    `data.reason`). Reasons: `disabled` (2), `unsettled` (3), `inReview` (7), `closed` (100, 101), `unavailable`
    (any other code), all from `account_status` through `ACCOUNT_STATUS_BY_PROVIDER_CODE`
    (`ads-analytics/account-status.ts`, shared with the reporting list); then `noAdvertiseAccess` and
    `noPaymentMethod`. Meta's Ad Account reference: ads "can be running or in review only if the ad account status
    is in 1 - active, 8 - pending settlement, 9 - in grace period", so 1, 8 and 9 pass. `noAdvertiseAccess` is
    `user_tasks` without `ADVERTISE` or `MANAGE` (Meta's "Ad Account, Assigned Users": ADVERTISE is "create ads
    using the funding source", ANALYZE alone only runs reports); Meta does not send `funding_source` to such a
    user (seen live 2026-12-25), so its absence is never read as a missing payment method. `noPaymentMethod` is
    `funding_source` absent while `user_tasks` has `ADVERTISE` or `MANAGE`; without `user_tasks` the payment
    method is unknown and never blocks. Both fields come in the same `getAdAccountDetails` call, no extra request
    (`funding_source_details` is not used: it needs the MANAGE task). Seen live, Meta's docs say creation is allowed: the reference says that without a payment method
    "it will still be possible to create ads but these ads will get no delivery", yet creating a partnership ad
    on such an account failed with a payment-method error (2026-12-25; third-party code reports #100 subcode
    1359188 on POST /ads, which Meta does not document). The check follows what we saw live. `ads.getCampaignAdAccountDetails`
    (and the builder's `getAdAccountDetails`) return `blocker`; the dialog and the wizard show a translated alert
    (with a link to `https://business.facebook.com/billing_hub` for `noPaymentMethod` and `unsettled`; the
    per-account billing URL is not documented, so it is not guessed, and a "Check again" button re-reads the
    account), disable create, and map a late `adAccountNotReady` to the same text.
  - **Not-ready reasons** are translated and never Meta's English text: an `eligibility_errors[].code` the Content
    Discovery page names (today only `REEL_CAN_NOT_BE_BOOSTED_COPY_RIGHTED_MUSIC`) first, then the permission
    status, then a generic reason. A picked post fills an empty Name with "Hợp tác @creator dd/mm".
- `buildMessagingAdsToolPath` builds every link to the list or to one account, and the OAuth return for
  Click-to-Message goes back to that account.

### Leads screens and the `leadReceived` trigger (leads PR 2)

- **Page.** `/ads/leads` has two tabs in the URL (`?tab=leads|automations`): **Leads** (the default) and
  **Automations** (the table that was here before, unchanged). A member who does not pass `hasLeadDataAccess`
  (`ads` and `emailAndPhone`, and not limited to assigned contacts; a super admin passes) gets the
  Automations tab only, because a lead's answers are personal data and the lead service has no per-member
  projection (workspace tokens are workspace-wide by their own rule).
- **Builder twins** (`features/ads/api/leads.ts`, the same services as `public-leads.ts`): `listLeads`,
  `getLead`, `setLeadStatus`, `setLeadValue`, `exportLeads`, `getLeadExport`, `downloadLeadExport`,
  `recoverLeads` (one shared `recoverLeadsOfWorkspace`) and `eraseLead`. Erase is super admin only and is a
  `DELETE`, so it stays open on a trial-expired workspace (invariant 14). The public list and the export got a
  `network` filter (`meta`, or `none` for conversation leads).
- **States.** Skeleton while loading; an error panel with Retry; a "leads are being prepared" panel on a 409
  `adsLeadsBackfillPending`; "no leads yet" or "no match" only after a read that succeeded and was empty. A
  lead of the old processor (`legacy`) or one awaiting verification (`quarantined`) is listed but its status
  and value are locked; an engine that is not switched on answers `adsLeadReceiptsNotEnabled` to "Check for
  missed leads" and the panel says so. The CSV is made in the background (polled until `ready`,
  `failed`, `invalidated` or `expired`) and a fresh one-minute link is asked for on the click.
- **Not built here.** Search by name, phone or email (needs an index over the answers and a public filter),
  a deep link to the contact (no contact route exists), "make lead" in the UI, and pickers for the form and
  ad account of the trigger (the condition takes their ids).
- **Trigger `leadReceived`** (contact-linked leads only: a form lead whose answer carries the Messenger
  `inbox_url`, or a conversation made a lead). It is a step of the receipt worker before the lead is
  completed (`steps.triggerAnnouncedAt`), so a queue that is down fails the run and the receipt is retried; the
  queue job id is `lead_received-<leadId>`. The event carries ids only (lead, network, ad network, source,
  form, ad) and the contact inbox the person came through, so actions act on that inbox. Its condition
  `value` pins `network`, `formId` and `adAccountId` (empty = any); the ad account is read through
  `AdsAdOwnership`, so an ad whose account is not recorded yet never matches an account pin. A template drops a
  row that pins a form or ad account and switches that trigger off. Only triggers listen.
- **Outbound webhook for leads is not built.** The `adsLeads` webhook condition, its delivery rows and the
  outbox wait for the ads-attention webhook dispatch to merge so it is reused, not copied. Meanwhile the
  `AdsLeadEvent` rows stay undelivered (`dispatchedAt` NULL), as before.

## Conversions

`/ads/conversions` shows the **Google Ads** statistics (`ads` or `analytics`, with `ads.google` visible; own error
boundary so a failing statistics query leaves the page; see `docs/google-ads-conversion-tracking.md`
"Dashboard"). Meta Conversions has its own section and menu item, so the page has no link card to it. The
page's menu rule is its guard, and the "View statistics" link of the Google Ads page follows the same
`ads.google` rule (that page needs `ads`, which includes the report read rule).

## Connections

`/ads/connections` shows the workspace's connections through the private `listConnectionStatuses`
(one query per kind, no Meta call): **Meta Ads** (Ads-wide, workspace level), **Google Ads** and **TikTok Ads**. The
Click-to-Message accounts are the list of the Click-to-Message page, and the Conversions API has its own
section, so neither is a card here. Status is `connected`, `reconnectRequired` (invalid or expired) or
`notConnected`.

- The Ads-wide card has inline Connect / Reconnect / Disconnect (`ads`) through
  `useConnectMeta(workspaceId, "adsConnections")` and the shared `DisconnectIntegrationDialog`. Google Ads
  links to Ads → Connections → Google Ads (`/settings/integrations/google-ads` redirects there with its
  query string). The link and every connect / reconnect / disconnect control show only for members who manage
  (`ads`); a view-only member sees the states and the "ask an admin" line.
- **Ads-wide disconnect** is `integrationFacebookAdsService.revokeAndDisconnect`: local delete first
  (one `DELETE ... RETURNING`, so the grant released is the one of the row that was deleted, never of a
  connection a reconnect replaced meanwhile; nothing deleted, nothing released),
  then a best-effort revoke of `ads_management` then `ads_read` for the token's Facebook user, only when
  no other stored connection still needs them (see "Meta permission release" below); idempotent, a
  revocation failure still deletes locally. The
  Settings action and the public `DELETE` call the same method. The generic `DELETE /connections/{id}`
  (private and public) reaches the same release through the registry's `facebookAds` teardown hook
  (`packages/connections/src/facebook-ads-teardown.ts`): the row is deleted in the engine's transaction and
  that row's grant is released after the commit. Click-to-Message connections are not
  touched, so reports keep reading through them.

### TikTok Ads connection

The Connections page has a third card, **TikTok Ads** (`tiktokAds` in `listConnectionStatuses`, network
`tiktok`), for the TikTok Marketing API (ads). It is a separate developer app from the TikTok channel
(`tiktok`: messages, comments, posts, ad clicks) and never shares its token: the channel is not touched
by connecting or disconnecting.

- **Platform credential `tiktokAds`** (super admin, Settings > Platform credentials): `appId`, `secret`
  (encrypted, a blank value keeps the stored one) and `authorizationUrl`. TikTok documents no way to build the
  advertiser authorization URL: copy it from My Apps > app > Basic Information. Only `https` URLs on
  `business-api.tiktok.com` or `ads.tiktok.com` are accepted. The app's redirect URL is
  `<origin>/integrations/tiktok-ads/callback`.
- **Not configured (no credential):** the Connect button stays visible. Clicking it returns the message
  before any `ConnectSession` or TikTok call exists (shown as a neutral info toast, not an error), and the
  person reads "Not supported yet: ChatbotX is waiting for TikTok's approval. Nothing has changed on your
  account." `listConnectionStatuses` shows `capability: "pending"` for the same state
  (`credential ? "available" : "pending"` in `reporting-connections.ts`). Rollback is hiding the button; the table stays.
- **Connect:** `ConnectSession` purpose `tiktok_ads` (provider `tiktokAds`, return page Connections), the same
  purpose-based path as Meta Ads (`adsConnectService.completeTiktokAdsAuthorization`): actor and `ads` permission
  re-check, single-use claim, replay/expired/cancel handling, the redirect allowlist. At connect the configured URL
  gets `state=<sessionId>.<nonce>` (set or replaced). The callback reads `auth_code` (`code` only as a fallback), then
  `POST /open_api/v1.3/oauth2/access_token/` and `GET /oauth2/advertiser/get/`; `code != 0` is a failure also on
  HTTP 200. The advertiser list is best effort (the token response ids name the advertisers when it fails). The
  numeric scope ids are stored, not validated. A transport failure before the code is accepted releases the claim
  for a retry; any other failure ends the session.
- **Storage:** `IntegrationTiktokAds` (one row per workspace: encrypted `auth`, `scopes`, `advertisers`; a row means
  connected, a `status` column arrives with its first writer), cascade-deleted with the workspace. The token does not expire. Not a
  `Connection`-engine row (`CONNECTION_REGISTRY.tiktokAds` is `null`).
- **Disconnect:** the confirm dialog, `disconnectTiktokAdsAction` (`ads`, still allowed after the plan expires) or
  `ads.disconnectTikTokAds`. One `DELETE ... RETURNING`, then a best-effort `POST /oauth2/revoke_token/` for the deleted
  row's token; a failed revoke is logged at warn and never blocks. Deleting a workspace removes the row without
  a revoke call.
- **Reporting (stage 1 PR 5):** `ads.getAttributedAds` reads TikTok at every level through
  `ads-analytics/tiktok-network-adapter.ts` (below, "TikTok reporting").
- **Known gaps:** no refresh/reconcile job (an advertiser TikTok no longer lets the token read fails on its own,
  `partial`), and tenants hide the card only with `ads` (no `ads.tiktok` value).

### TikTok reporting

Built from TikTok's official Marketing API v1.3 docs only (read 2026-12-24); **docs only, not checked on a real
account**: every endpoint, field, limit and code below needs a real advertiser with delivery before release.
Pages: Run a synchronous report, Basic reports (supported metrics, dimensions, filters), Reporting FAQ, Get
campaigns / ad groups / ads, Get ad account details, Upgraded Smart+ FAQ, Rate limits, Return codes
(`business-api.tiktok.com/portal/docs/<page>/v1.3`; each is cited where its field is used in
`integrations/tiktok-ads/src/apis/{reporting,entities}.ts`).

- **Reads, per advertiser of the connection** (`Access-Token` header, the token decrypted by
  `integrationTiktokAdsService.readReportingAccess`, never logged): `GET /advertiser/info/` (currency and timezone;
  an advertiser without a currency is left out, never shown in another currency), `/campaign/get/`,
  `/adgroup/get/` and `/ad/get/` (each `primary_status: STATUS_ALL`: the ad default `STATUS_NOT_DELETE` would drop a deleted
  creative's creative -> ad mapping; every page, 1,000 a page), `/ad/get/` with
  `ad_ids_v2` (the names of Upgraded Smart+ ads), then `GET /report/integrated/get/` (`report_type: BASIC`,
  `service_type: AUCTION`) for the level: `AUCTION_CAMPAIGN` by `campaign_id`, `AUCTION_ADGROUP` by
  `adgroup_id`, `AUCTION_AD` by `ad_id`, with the level's status filter `STATUS_ALL` (deleted objects included),
  every page. The report dates are the advertiser's days (the report's whole days, as Google).
- **Columns:** `spend`, `impressions`, `reach`, `clicks` ("Clicks (destination)", our `clicks`; CTR, CPC, CPM
  recomputed), `complete_payment` / `total_complete_payment_rate` (website purchases and their value only; ROAS
  = value / spend), `comments` (paid comments), and the two conversation numbers kept apart:
  `messaging_total_conversation_tiktok_direct_message` → `tiktokDirectMessageConversations`,
  `messaging_total_conversation_instant_messaging_app` → `tiktokMessagingAppConversations` (columns "TikTok DM
  conversations" and "Messaging app conversations (TikTok)", in the Messages preset). Budget: the campaign's
  (`BUDGET_MODE_DAY` daily, `BUDGET_MODE_TOTAL` lifetime), else the ad group's; no `remaining` (it needs lifetime
  spend). Status: the object's own switch (`operation_status`). No link clicks, frequency, leads, new messaging
  contacts, delivery status or review. No row actions (PR 7).
- **One row per ad (`ad_id_v2`, quang-cao-8):** the ad level is read by `ad_id` (messaging metrics are documented
  only with `advertiser_id` / `campaign_id` / `adgroup_id` / `ad_id`), and the creatives of an Upgraded Smart+ ad
  (`smart_plus_ad_id` in `/ad/get/`) are added up into it; its reach is "-" when it has several creatives.
  Facts keep the clicked id; the report maps it (`adKeyAliases`: conversations and orders in TypeScript, phones in
  SQL through a `jsonb_to_recordset` alias join, so distinct phones are counted over all creatives at once). A
  clicked id `/ad/get/` does not list keeps its own row.
- **Ranges (an-toan-5):** a synchronous report covers at most 365 days (30 with the day dimension, which this
  report never asks): 366 days are two reads, their numbers added, reach "-" (`reachNotRead: readInParts`).
- **Over 20,000 ads:** TikTok reports only the newest 20,000 and sets `X-Tt-Ads-Throttle`; the cut read is thrown
  away and read again with `campaign_ids` (100 a request, from the lists and the cut read), a part still cut is
  halved, and one campaign still cut fails the advertiser with `tooManyAds`. A cut total is never shown.
- **GMV Max** campaigns are not in these reports or in `/ad/get/` (`/gmv_max/report/get/`):
  `networkCoverage[].gmvMaxNotIncluded` is always set and the page says so with the website-purchases note.
- **Limits:** every request is counted first per TikTok app and endpoint (`ads-analytics/tiktok-read-quota.ts`:
  10 a second, 600 a minute, the Basic level); `40100` / `40016` park the app's endpoint and `40133` the
  advertiser's path for 5 minutes (`ads:throttle:tiktok:*`), and the last snapshot is served stale. Whether a
  `40100` is the minute or the day limit (wait until 00:00 UTC) cannot be told apart from the docs: a day limit
  keeps answering `40100` and parks again. `40102` / `40104` / `40105` are `reconnectRequired`; `40001`,
  `40106`, `40119`, `40300`, `40301` leave that advertiser out (`partial`). Snapshots: 60 minutes per
  (workspace, grant, level, range); a reconnect changes the grant.

### Google Ads access level and the capability log

The super admin sets the Google Ads **access level** (Explorer, Basic or Standard) on the Google Ads platform
credential, to what Google approved for the Google Cloud project. A credential saved before the setting
existed reads as Explorer. Saving without a value keeps the stored one.

`metaAdsCapability` (`packages/business/src/ads-capability/`) answers `available`, `reconnect` or
`pending` from Meta's own error. It is report-only: when a Meta write fails (creating
an ad, changing its status, creating a retarget audience), the failure is rethrown unchanged and the answer
the check would have given is logged at warn level (`ads capability check would not answer available`).
Nothing the person sees changes.

### Google campaign report

The Ads page (`/ads/ad-performance`) shows a **Meta / Google** select when the workspace has a Google Ads
connection that the tenant shows (`network` URL param, default Meta). Google shows the connected account's
**campaigns** with cost (`spend`), impressions, clicks, CTR, CPC and CPM; the columns Google has no number for
(reach, conversations) are not shown. No new scope: the existing `adwords` connection is read, so no customer
reconnects.

- **API**: `ads.getCampaignPerformanceReport` (`GET /v1/ads/reports/campaign-performance`, private twin
  `adsAPI.getCampaignPerformanceReport`), one explicit row schema for every network (`network: "google"`
  today and the default; Meta and TikTok join through the same procedure). There is no `adAccountId` input: a
  workspace has one connected account, returned as `adAccount.id`. Same report states as the ad report:
  `notConnected`, `reconnectRequired` (expired grant or a stored scope short of `adwords`),
  `adAccountNotFound` (Google user without permission), `tooLarge` (366 days, or over 2,000 campaigns),
  `unavailable`. A developer token or Cloud project Google has not approved is `unavailable`
  `providerUnavailable` and logged at warn, never a reconnect.
- **Read**: ONE `googleAds:searchStream` request per build (`GOOGLE_ADS_CAMPAIGN_REPORT_LIMIT`, v25):
  `campaign.id/name/status`, `customer.currency_code/time_zone`, `metrics.cost_micros/impressions/clicks`
  `FROM campaign WHERE segments.date BETWEEN ... ORDER BY metrics.cost_micros DESC`. int64 metrics are JSON
  strings. CTR, CPC and CPM are computed from the sums (CTR in percent, as for Meta).
- **Snapshot**: the shared store and coalescing, key (workspace, customer, range), fresh 60 minutes
  (`SLOW_SOURCE_SNAPSHOT_FRESH_MS`), retained 2 hours (the workspace index scores each entry by its own expiry, so Meta entries still leave after 30 minutes); search, sort and paging run on it (`snapshotId`).
- **Daily read budget** (`google-read-quota.ts`): Google counts operations per Google Cloud project over a
  sliding 24 hours (a request Google refuses counts; one searchStream is one operation, next pages are free;
  each mutate operation is one, so `ads.updateEntityStatus` charges one per Google object it sends here too).
  One counter per platform `googleAds` credential (`DecryptedCredential.id`: every owner on that credential
  shares one project and one budget), hourly Redis buckets (26 h TTL); the window is the current hour plus the
  24 before it, so it never covers less than Google's. A read is counted first (atomic increment), then the
  window is summed with one MGET; over the cap the increment is taken back and the read refused, so the cap is
  exact. Each workspace also has its own counter capped at 10% of the credential's cap (`WORKSPACE_SHARE_OF_CREDENTIAL_CAP`), charged in the same call, so one tenant cannot use up the shared budget; a refusal by either takes back both counts. Redis down fails closed for Explorer and Basic (a stale copy is served); Standard has no counter.
  Caps from the credential's access level: Explorer 2,304 of 2,880, Basic 12,000 of 15,000, Standard none;
  the other 20% is room for the Google Ads API calls this counter does not meter: conversion setup, the
  Conversions page reads and legacy `uploadClickConversions` uploads. Data Manager uploads are a different
  API and never touch it. Over the cap, or on a 429, the report serves the last copy as `ready` with
  `isStale: true`, `dataAsOf` and an `appThrottled` warning, else `unavailable` `appThrottled` with
  `retryAfterSeconds`; nothing is sent to Google.

### Meta permission release

`IntegrationFacebookAds`, `MessagingAdsConnection` and `FacebookMarketingMessagesAuth` carry the token
owner's app-scoped `facebookUserId` (looked up with `GET /me?fields=id` at connect, best effort, `NULL`
when it fails). `metaAdsGrantService.releaseAdsPermissionsIfUnused` takes the connection's stored (encrypted) `auth`, decrypts it
itself (an unreadable one is logged and skips the revoke) and runs after the connection row is
deleted (so concurrent disconnects of one user cannot both skip) and revokes `DELETE /me/permissions/ads_management`
then `ads_read`, never the whole app and never the page/messaging scopes. It skips when the user is unknown
or `metaAdsGrantRepository.isAdsGrantHeldElsewhere` finds another holder. Holders:

- any row of the three tables for the same user (any status), platform-wide;
- an `active` row of the three tables whose user is still unknown, **only in the workspace being
  disconnected** (an unknown owner elsewhere cannot be attributed to this user: platform-wide, one
  abandoned row would block every release forever);
- a Facebook Lead Ads automation whose Page's Messenger integration (same workspace as the automation)
  was authorized by that user, platform-wide;
- a Lead Ads automation whose Messenger integration has **no** authorizing user (`userInfo` NULL),
  **only in the workspace being disconnected**, for the same reason.

It stops on Graph code 190 and never throws. The integration's own `disconnect`
is a no-op: the Connection engine releases the grant through the `facebookAds` teardown hook. The OAuth dialog sends `auth_type=rerequest`.

**Deploy:** run the two migrations `*_ads_beta_columns` (nullable columns) and `*_ads_beta_indexes` (built `CONCURRENTLY`), then
`pnpm --filter worker backfill:meta-ads-facebook-user-id` (re-runnable; exit 1 when a row was skipped).
The backfill reads each row's stored user token, calls `/me`, and writes `facebookUserId` only while the
row still holds the auth it read (compare-and-set, so a re-grant of another user in between is never
stamped with the old user). It covers `IntegrationFacebookAds`, `MessagingAdsConnection` and
`FacebookMarketingMessagesAuth`; a Graph 190 flags the row `invalid` (same compare-and-set), which stops it
blocking revokes.

**What stays unknown for good, and what that means.** A revoke is simply skipped (permissions are kept,
never over-revoked) when the connection being disconnected has an unknown user, and an unknown holder only
blocks where listed above.

- *Messenger Pages whose `userInfo` is NULL* (connected before the authorizing user was stored, or the
  identity lookup failed). Stored `userInfo` always carries the user id and the user token together, so
  there is no user token to look the user up with; the backfill cannot fill them. They only matter for Lead
  Ads automations on that Page, and only block revokes inside the same workspace. A reconnect of the
  Page stores the user.
- *Rows whose token Meta rejects with a transient error on every run* stay `NULL` (exit code 1); an
  active unknown row keeps blocking until a later run or a reconnect fills it.
- *Rows with undecryptable auth* (rotated key) stay `NULL`; reconnecting replaces the auth.

**Accepted race: a connect racing a disconnect.** No lock is held across the Graph call. If user X
connects a new connection while another of X's last connections is being disconnected, the release can
revoke `ads_management`/`ads_read` just after the new grant. The new connection then fails with Graph
permission errors (codes 10 / 200-299), not 190, so it is not auto-flagged `invalid`. These classify as
`permissionMissing` / `accessTierLimited` (`classifyAdsProviderError`), which the reporting reads do not
turn into "reconnect required": an account listing reports the source `temporarilyUnavailable`, and an
ad-performance read that every source answered with `permissionMissing` reports `adAccountNotFound`.
Reconnecting (OAuth with `auth_type=rerequest` re-asks only the missing permissions) recovers it.

### OAuth (Meta Ads connects)

Both Meta Ads connects (`facebook_ads` Ads-wide and `messaging_ads` Click-to-Message) run on
`ConnectSession` (provider `messenger`, state `<sessionId>.<nonce>`, the same callback and white-label
relay as other connections; code in `packages/business/src/ads-connect/`, subpath export
`@chatbotx.io/business/ads-connect` kept out of the barrel for invariant 25, and
`apps/builder/src/app/integrations/[...integration]/callback-ads.ts`). The session carries
`requestContext` (nullable `jsonb`, validated per purpose: `facebook_ads` -> `{}`, `messaging_ads` ->
`{ channel, integrationId }`) and a server-built `returnUrl` from an enum (`settings`, `adsOverview`,
`adsPerformance`, `adsConnections`, `clickToMessage`); the browser never supplies a return URL. The start asserts
`ads` and binds the session to the starting browser (`cbx_cs_<sessionId>` cookie, checked first in the
callback; a mismatch changes nothing); the callback checks the signed-in user is the session's actor, re-asserts `ads`, re-checks
the target integration still belongs to the workspace, claims the session atomically, exchanges the
code, then completes and stores the token. A first-stage transient error releases the claim so the user can
retry; after the code is consumed a failure is terminal. Failures return to the page with `?connect_error=`
(`state_mismatch`, `expired`, `provider_denied`, `permission_denied`, `exchange_failed`,
`provider_unavailable`, `internal_error`), shown by `AdsConnectErrorAlert`, which reads the code from the URL itself (an unknown code shows nothing). The old unsigned base64
`flow: "facebookAds" | "messagingAds"` states and the `/integrations/facebook-ads/callback` route are
gone: an in-flight link from before the deploy shows "link expired". Ads-wide connect from Settings
returns to Settings → Integrations → Facebook Ads.

Requested Meta scopes (`FACEBOOK_ADS_SCOPES`): `ads_read`, `ads_management`, `pages_manage_ads`,
`pages_read_engagement`, `pages_show_list`; the WhatsApp Click-to-Message connect adds
`whatsapp_business_management`, and the Instagram one adds `instagram_basic`. The creator partnership
reconnect adds `instagram_branded_content_ads_brand` and `business_management` on top of the Instagram ones.

### Meta Graph version

The Ads protocol version is code-owned: OAuth dialog, token exchange, reporting and campaign calls use
`DEFAULT_API_VERSION` (`v27.0`) of `integrations/facebook-ads`. A stored `auth.version` is parsed for
compatibility but **ignored for requests**; no stored row is rewritten. The Facebook user lookup
(`GET /me?fields=id`) and the permission revoke use the same version. Meta's root `?ids=` batch read answers 400 "deprecated" from v26.0 (checked live on v27.0), so ads are
looked up through the account-scoped `{act}/ads?filtering=id IN` (50 per chunk) and Click-to-Message
status reads are grouped per ad account.

## Public API, CLI and MCP

New reporting procedures (`apps/builder/src/features/ads/api/public-reporting.ts`, merged into the
`ads` router; private twins in `features/ads/api/reporting.ts`). All declare `.errors(...)` and OpenAPI
examples.

| Procedure | Route | Token scope | Private twin |
|-----------|-------|-------------|--------------|
| `ads.getAdPerformanceReport` | `GET /v1/ads/reports/ad-performance` | `ads` | member `ads` or `analytics` |
| `ads.getDailyPerformanceReport` | `GET /v1/ads/reports/daily-performance` | `ads` | member `ads` or `analytics` |
| `ads.getCampaignPerformanceReport` | `GET /v1/ads/reports/campaign-performance` | `ads` | member `ads` or `analytics` |
| `ads.getAdConversationsReport` | `GET /v1/ads/reports/conversations` | `ads` | member `ads` or `analytics` |
| `ads.listReportingAdAccounts` | `GET /v1/ads/ad-accounts` | `ads` | member `ads` or `analytics` |
| `ads.listCreatives` | `GET /v1/ads/creatives` | `ads` | member `ads` or `analytics` (`adsAPI.listCreatives`, same service) |
| `ads.listConnectionStatuses` | `GET /v1/ads/connection-statuses` | `ads` | member `ads` or `analytics` |
| `ads.disconnectReportingConnection` | `DELETE /v1/ads/reporting-connections/workspace` (`204`) | **`adsAdmin`** | none (the UI uses `disconnectFacebookAdsAction`) |
| `ads.disconnectTikTokAds` | `DELETE /v1/ads/tiktok-connection` (`204`) | **`adsAdmin`** | none (the UI uses `disconnectTiktokAdsAction`) |

- `getAdPerformanceReport` input: `network` (default `meta`), `adAccountId?`, `currency?`, `from`, `to` (`YYYY-MM-DD`,
  at most 366 days), `conversationChannel?`, `withConversationsOnly` (default `false`), `search?`,
  `statuses?` (`active | paused | inReview | rejected | withIssues | archived | deleted`, multi), `sortBy`
  (`spend` default, `impressions`, `reach`, `clicks`, `ctr`, `cpc`, `cpm`,
  `messagingConversationsStarted`, `conversations`, `costPerConversation`, `name`, `status`),
  `sortDirection` (default `desc`), `page`, `perPage`, `snapshotId?`. Rows carry `adId`, `adName`,
  campaign and ad set ids and names, `status`, `providerStatus`, `hadDelivery` and the metrics `spend`,
  `impressions`, `reach`, `clicks`, `ctr`, `cpc`, `cpm`, `messagingConversationsStarted`,
  `conversations`, `costPerConversation`. `ready` also has `adAccount` (null without `adAccountId`), `currency`, `timezone`, `availableCurrencies`, `adAccounts?`, `totals`, `page`, `perPage`,
  `totalCount`, `pageCount`, `unattributed`, `otherAds`, `dataAsOf`, `isStale`, `sources`, `warnings`.
- `getDailyPerformanceReport` takes the same range inputs (`adAccountId` optional, `currency?`); `ready` has `timezone`, `currency`,
  `points: [{ date, spend, conversations, leads, purchases, otherConversations }]` (one per day, oldest first, in the ad account's
  timezone; spend from `time_increment=1` insights; the counts are read once without an ad filter and split:
  `conversations` are those of the report's ads and of the clicks whose ad is unknown,
  `otherConversations` those of every other ad, including the ads of an account left out of the spend, and
  never added to `conversations`; `leads` and `purchases` count every ad, or only the report's ads when the
  request picks one of several ad accounts; they come from the conversion events we keep, so days before
  that history have none), `dataAsOf`, `isStale`,
  `warnings`. It is deliberately not named `time`: it is Meta spend beside our counts, not the
  workspace-timezone `ads.getAnalyticsTimeseries`.
- `getAdConversationsReport` (our own data, no Meta call, so it works without an ad account): `from`, `to`
  (at most 366 days), `conversationChannel?`, `inboxIds?`, `timezone?` (IANA, default the workspace's). It returns
  `timezone`, `totals { conversations, leads, purchases }`, `ads [{ adId | null, conversations }]` (most first, at
  most 500, the not-attributed entry last) and `points` (one per day, zero-filled). Conversation counts have no
  history limit; leads and purchases are read from the start of the raw conversion history, and a range that
  ends before it has none, so an old range still returns its conversations and the report never answers
  `rangeTooOld`. A bad `inboxIds` selection is a 400 `invalidInboxIds`.
- `listCreatives` (read-only, `mcpSpec` hints only, not a default MCP tool): see "Creatives (per-creative results)". Input: `adAccountId` (`act_<digits>`, required, one of the selected accounts), `from`, `to` (ISO instants with an offset, at most 366 days), `channel?`, `inboxIds?`, `phoneCountMode?`, `status` (`allButDeleted` default, `on`, `off`, `all`), `search?`, `sortBy` (`spend` default, `impressions`, `ctr`, `linkCtr`, `cpc`, `cpm`, `conversations`, `costPerConversation`, `closedOrders`, `revenue`, `messagingConversationsStarted`), `sortDirection?` (omit for best first), `sortCurrency?` (required for `revenue`), `page`, `perPage` (default 24, at most 48). It always answers 200 with a `state` (`ready`, `notConnected`, `reconnectRequired`, `adAccountNotFound`, `tooLarge`, `unavailable`); a range that starts before today minus 37 calendar months is a 4xx `rangeTooOld`.
- `listReportingAdAccounts`: `{ data: [{ id, name, network, currency, timezone, status, providerStatus }],
  complete, sources: [{ kind, channel?, integrationId?, label, health }] }`; `status` is `active |
  disabled | unsettled | pendingReview | pendingSettlement | inGracePeriod | pendingClosure | closed |
  other` from Meta's `account_status`. `complete: false` means a source failed or a list was cut
  short, so an account may be missing.
- `listConnectionStatuses`: `{ items: [{ kind: adsWide | clickToMessage | googleAds | tiktokAds,
  network, channel?, integrationId?, inboxId?, label, status }] }`, including invalid and expired
  connections (unlike `ads.listConnections`, which stays active-only). There is one `clickToMessage` item
  for every ads-eligible channel integration, connected or not (`notConnected` = no ads connection), and
  only that kind also has `inboxId` and the status `unsupported` (an Instagram account connected through
  native login); `adsWide` and `googleAds` keep `connected | reconnectRequired | notConnected`. The
  Conversions API is not listed: it has its own section. Hidden kinds (white-label) are omitted. No Meta
  call. The `tiktokAds` item (network `tiktok`) also has `advertisers: [{ advertiserId, name }]` and
  `capability` (`available | pending`).
- `disconnectTikTokAds`: deletes the TikTok Ads authorization and revokes its token best effort; `204` also when
  nothing is connected; allowed after the plan expires; a read-only token is refused.
- `disconnectReportingConnection`: the Ads-wide `revokeAndDisconnect`; `204` also when nothing is
  connected; allowed after the plan expires; a read-only token is refused. `adsAdmin` is the scope for
  connection administration from now on; the existing `DELETE /v1/ads/connections/{channel}/{integrationId}`
  accepts `ads` **or** `adsAdmin`. The reporting reads stay on `ads`
  (`docs/developer/workspace-api-tokens.md`). `adsAdmin` is an enum value only (no migration); a token
  with `scopes: null` has it.
- Starting OAuth stays a browser redirect (exempt from invariant 23).
- Unchanged: `/v1/ads/analytics/*`, `/v1/ads/funnel*`, `/v1/ads/{channel}/ad-accounts`,
  `/v1/ads/campaigns/*`, `/v1/ads/partnership-content` and `/v1/ads/partnership-ads` (new, scope `ads`), `/v1/ads/connections`, `/v1/ads/conversions/export`,
  `/v1/ads/retarget-audiences`, `/v1/ads/referral-*`, `/v1/ads/capi-delivery`. Moving a page in the UI
  never changed its public API. The private `retargetAdAction` now requires a channel; the public
  retarget is unchanged.

**CLI** (`apps/cli/src/openapi-loader.ts`, `COMMAND_NAME_OVERRIDES`): `chatbotx ads reporting-ad-accounts`
(the derived name would have collided with `ads ad-accounts list <channel>`),
`ads reports-ad-performance`, `ads reports-daily-performance`, `ads reports-campaign-performance`, `ads connection-statuses`,
`ads disconnect-reporting-connection`. Names are pinned in
`apps/cli/__tests__/openapi-loader-command-names.test.ts` and listed in `apps/cli/README.md`. No
reporting operation sets `visibility: "default"`, so they are reachable on MCP through
`search_tools` / `call_tool` and `apps/mcp-server/README.md`'s default set is unchanged; the MCP tool
name is the snake-cased operation id. `ads.listCreatives` needs no override: its derived name is `chatbotx ads creatives` (`ads:creatives`), which no other operation reduces to (checked against `pathAndMethodToCommandName`), and its MCP tool is `ads_list_creatives`, hidden like the reports above.

## All ad accounts (reports)

Both reports take an optional `adAccountId`. Omitted, they cover every reachable ad account of ONE
currency (the old dashboard's default, never a sum of currencies). The currency is `currency` (ISO 4217,
`^[A-Z]{3}$`), else the one with the most accounts (a tie: alphabetically first); `availableCurrencies`
on every ready output lists the choices. A currency no account uses is `adAccountNotFound` (`unavailable` `providerUnavailable` when the account list was incomplete); no account
at all keeps `reconnectRequired` / `unavailable` / `adAccountNotFound` (a healthy connection whose user has no ad account; `notConnected` is only for no source at all).

- **Accounts** come from `ReportingSources.accounts` (id, currency, timezone), no extra Meta call
  (`ads-analytics/report-account-scope.ts`). More than 50 accounts in the currency is `tooLarge`
  `tooManyAds`, never "the first 50". A group of exactly one account IS the single-account report: same
  snapshot key, `reach` kept, no `adAccounts`.
- **Build** (`ad-performance-report-aggregate.ts`): each account's reads (cached inventory, ad
  insights, account-level insights, one batched status lookup) run 3 at a time
  through that account's own throttle gates. A running count of distinct ads over the union stops the
  remaining reads past 10,000 (`tooManyAds`). Then ONE conversation-count call (every ad, so ads in no account of the union end up in `otherAds`), the 8 MiB
  check, and the totals: per-account account-level totals summed, `ctr`/`cpc`/`cpm` recomputed,
  `reach` null, `conversations` the rows' sum. With `inboxIds` the survivor rule applies over the union.
  Rows carry `adAccountId` (Ads Manager link); `adAccount` is null and `adAccounts` lists every account
  with `included`.
- **Daily** (`daily-performance-report.ts`): the chart takes currency,
  timezone, included and excluded accounts and the ad ids from the ad report's snapshot for the SAME input
  (a cold Overview's two requests cost one set of inventory and ad-insight reads; if that snapshot cannot be
  built, its failure is the chart's outcome). It then reads only the included accounts' daily insights, sums
  the spend per date key, and makes one per-day conversation count over the snapshot's ads (with `inboxIds`
  the snapshot only has the ads with conversations there, which is all the chart needs: spend stays the
  accounts'). Our conversations are bucketed, and the day cut made, in the accounts' shared timezone, else
  the workspace's. Meta's spend is NOT re-cut: each account's spend is bucketed by Meta in that account's
  own timezone (the date keys are passed unchanged), so with accounts in different timezones a day's spend
  and conversations are an approximation near day edges.
- **Partial failure**: no access / not found / reconnect leaves the account out (`included: false`,
  `reason`). A temporary failure (throttle, provider) serves the existing COMPLETE aggregate as stale
  when there is one, else (nothing cached, or only a partial one) the partial aggregate is built once,
  inside the one coalesced build, and cached. Any excluded account adds a `providerUnavailable` warning
  and the partial result is fresh for 60 s only (`freshForMs` on its snapshot, for the ad report and the
  chart alike). An account whose daily read fails is excluded from the chart too. None usable: the existing
  failure state.
- **Incomplete account discovery** (`accountsComplete: false` on the ready output; a source that
  needs a reconnect does NOT set it, its `health` and the `someSourcesNeedReconnect` warning are the
  signals): when a reporting source's account list failed or was cut short, an account of the currency may be missing. The report
  then stays an aggregate (a group of one never delegates to the single-account report), carries a
  `providerUnavailable` warning and `accountsComplete: false`, is fresh for 60 s, and a requested
  currency nobody listed is `unavailable/providerUnavailable` (`adAccountNotFound` only when discovery
  was complete). No account listed at all keeps the existing states.
- **Keys and caches**: the snapshot and chart keys carry the scope (`["account", id]`, or `["currency",
  cur, timezone, complete|incomplete, ...sortedIds]`); the ad report's key is the one the chart reads its
  snapshot with. Per-account details and inventory are the same SWR entries for single and aggregate
  reports. The single-account report takes name, currency and timezone from the reporting sources when the
  account is listed there and reads its details only otherwise.
- Amounts of different currencies are never added. One aggregate build costs one workspace build
  budget, and concurrent requests for the same key share one build (the snapshot lock for the ad
  report and the chart).

## Ad accounts of the Ads menu

A workspace chooses which ad accounts its Ads menu works with, once for every member (like the saved
columns and cards, but workspace-wide). Stored in `AdsSettings` (`metaAdAccountIds`, `tiktokAdvertiserIds`,
`text[]`, NULL = every account; no row = every account, so nothing changes for existing workspaces). A list is an
explicit choice: accounts added later are not in it. Google Ads has one connected customer, so it has nothing to choose.

- **API**: `ads.getSettings` returns `adAccounts: { meta, tiktok }` (`null` = all); `ads.updateSettings`
  (scope `adsAdmin`; builder twin: member permission `ads`, `PATCH /workspaces/{id}/ads/settings`) takes a partial
  body, a key left out is unchanged, `null` returns a network to all, a list is 1 to 500 ids (`act_<digits>` / digits),
  de-duplicated. `ads.listReportingAdAccounts` lists only the chosen accounts; `includeUnselected: true` lists every
  account, each with `selected` (the settings screen uses it).
- **Where it applies** (read filter only; facts and attribution are never stopped, choosing again brings the numbers back):
  Meta `resolveReportingSources` (`accounts` filtered, `selectedAccountIds` set: reports, daily chart, all-accounts
  groups, entity status/advice resolution); an explicit `adAccountId` outside the choice is `adAccountNotFound`
  (`resolveReportAccountScope`). TikTok `tiktokReportingAccessOf` narrows `integration.advertisers` (reads, status
  writes, advice; the snapshot and inventory cache keys carry the advertiser ids). `ads.getAttributedAds` and
  `ads.exportReport` use those reads and narrow **our own numbers** by one SQL predicate (below); a row the network
  does not list in a chosen account is hidden too (`isOutsideAccountSelection`: not for `Ad unknown` style rows, other
  networks, or a network that could not be read). The Time report (conversations over time, no ad dimension) and the
  referral card are not narrowed.
- **Ownership table `AdsAdOwnership`** (`(workspaceId, network, adKey)` primary key, `adAccountId`, `campaignId`,
  `updatedAt`; index `(workspaceId, network, adAccountId)`; FK to `Workspace` with cascade, led by the PK so the purge
  lookup is indexed; derived data, no template copy). Facts store the clicked ad key (and campaign) but no ad account,
  so ownership is persisted instead of derived from the live inventory on each read (that raced with new facts and
  needed an unbounded exclusion list). `adKey` is the key facts store: Meta's ad id; TikTok's `ad_id_v2` and every
  creative id that names it. It is filled by `recordAdOwnership` (`ads-attribution/ad-ownership.ts`) from the inventory
  `getAdsAttributedAds` already read (Meta ads of the read accounts, TikTok `adRefs`), one bulk upsert per 1000 ads
  through `adsAdOwnershipRepository.upsertMany`; a row that did not change is not rewritten. Only a network with an
  explicit selection is recorded (no selection: nothing reads ownership, no write, no Redis call). A completion
  marker (`distributedStore.exists`/`put`, namespace `ads:ad-ownership:done:v2:`) is written only AFTER the upsert, keyed
  by workspace, network, the chosen accounts and a hash of the canonical ownership list (`canonicalAdOwnership`: deduped,
  sorted), so a cached or metrics-only rebuild of the same ads writes nothing and a changed inventory records again.
  A caller that finds no marker runs its own awaited idempotent upsert before reading facts, so no report reads facts
  before its rows exist. No new network call and nothing on the message-receive path. A failed database write is logged
  and rethrown: the report build (page, overview, CSV export) fails with the existing unmapped error (HTTP 500) instead of
  returning lower numbers, and no marker is left so the next call retries. A Redis failure is never fatal (a failed
  marker read means "write"; a failed marker write is logged). Out of scope: lead-trigger matching and inventory parity
  also read ownership and can run before a report recorded it.
- **The predicate** (`AttributedAdsScope.adAccountSelections`, per narrowed network; the same SQL in every
  attributed-ads query: conversations, orders, phones per row at every level, the distinct total). A fact of a network
  with a selection counts when (a) it has no ad key and no campaign id, or (b) `EXISTS` an ownership row for
  `(workspaceId, network, fact adKey)` (primary key probe) in a chosen account, or (c) it has no ad key and its
  campaign is the campaign of an ownership row of a chosen account (an uncorrelated subquery, expected to be hashed). A fact whose ad
  has no ownership row (a new ad before its first inventory read, an ad of an unread account) is hidden, never counted:
  the choice never widens. Networks without a selection add no predicate (the queries are the old ones). The chosen ids
  are one jsonb parameter read once per statement. `networkCoverage[].accountSelectionNarrows` still tells when a
  chosen network was not fully read (ownership may be incomplete).
- **UI**: Connections page, card "Ad accounts in Ads": per network "All accounts" or a ticked list, Save needs member
  permission `ads`; saving invalidates every `adsAPI` query.

## Inbox filter (reports)

Both reports (`ads.getAdPerformanceReport`, `ads.getDailyPerformanceReport`, public and builder twins)
take `inboxIds` (1 to 200 ids from `inboxes.list`, `MAX_FUNNEL_INTEGRATION_IDS`; one value, a comma list or an array, like `statuses`). An empty list is a
schema error and is never read as "every inbox".

- **Resolution** (`ads-analytics/report-inbox-scope.ts`, `resolveReportInboxScope`): one query
  (`conversionEventRepository.findIntegrationsByInboxIds`, a workspace-scoped `UNION ALL` over the
  WhatsApp, Messenger and Instagram integration tables; `inboxId` is unique in each) maps the inboxes to
  their integrations. Every id must be an inbox of the workspace with an integration on an ads channel,
  all on one channel, and on `conversationChannel` when that is given; anything else is a 400
  `invalidInboxIds` (declared in `.errors()`), raised before any Meta call and before the
  `notConnected` check. Ready outputs echo `inboxes: [{ id, channel, integrationId }]`.
- **Ad performance**: the funnel is called once with `{ channel, integrationIds }`. Only ads with
  conversations in those inboxes are kept (the old dashboard's survivor rule, `merge.ts`); the totals
  are the sums of the surviving rows with `ctr` (percent), `cpc` and `cpm` (per 1000) recomputed,
  `reach` null (it cannot be summed across ads), and `costPerConversation` from the surviving spend.
  The account-level insights call is skipped. `unattributed` and `otherAds` count only the selected inboxes.
- **Daily**: `conversations` is narrowed to the inboxes; `spend` stays the whole ad account's (Meta does
  not split spend by inbox).
- **Cache keys** include the sorted integration ids, so the same inboxes in any order share an entry;
  `FIELDS_VERSION` is 5 for the ad report (snapshots built before `otherAds` are not read) and 5 for the daily chart (before `leads`, `purchases` and `otherConversations`). The Overview's delivery card
  counts by the selected options' integrations (the page loads them with the options through
  `adsAnalyticsService.listInboxIntegrations`, so it needs no report); the referral card is hidden.

## Attribution facts (internal)

Two tables hold the attribution statistics. The conversation, phone and order facts below write `AdvertisingAttributionFact`; `ads.getTimeReport` and `ads.getSettings` / `ads.updateSettings` (below) read them. The builder's Time page (`/ads/time`) shows them.

- `AdvertisingAttributionFact`: one row per outcome (`conversationStarted`, `phoneCaptured`, `orderCreated`) per attribution version, keyed by `(workspaceId, outcomeType, outcomeKey, attributionVersion)`. It is hash-partitioned by `workspaceId` (32 partitions) with no foreign keys, like `ContactInfoCapture`. A write only lands with a higher `revision`. The workspace purge drains it (`PARTITIONED_WORKSPACE_TABLES` and `NO_FK_WORKSPACE_TABLES`) and `ContactService.delete()` removes a deleted contact's rows through `advertisingAttributionFactRepository.deleteByContactIds`.
- `AdsSettings`: one row per workspace (cascade on workspace delete), holding `phoneCountMode` (`perAdClick`, `perContact`, `perMessage`). The column has no default: every insert writes it, and no row reads as `perAdClick`. It is a workspace preference, so templates do not copy it.

### Conversation and phone facts

Two outcomes are written for inbound contact messages, off the message path, through the `adsAttribution` queue (hosted in the `low` worker; `ADS_ATTRIBUTION_CONCURRENCY`, default 4, and `ADS_ATTRIBUTION_JOBS_PER_SECOND`, default 100).

- **Candidate filter, no query.** `message:received` carries two optional booleans, set only for a contact-authored `message` (never a comment or our own send): `mayStartConversation` (the contact inbox's `lastIncomingMessageAt`, read before the message was recorded, is empty or at least 7 days older) and `hasPhone` (the message's text held a phone number, from the contact-info kinds the message path already extracted; the webchat action detects them itself). The `ads-attribution` listener queues one job per message that has either, with id `msg-<messageId>`; every other message costs one in-memory check. The same hints are set by the webchat action.
- **Conversation start.** A message starts a conversation when no eligible message of the contact inbox's direct conversations (the DM and every `email:*` thread) lies after `T - 7 days` and before it in `(createdAt, id)` order; exactly 7 days earlier still starts. Eligible means type `message`, not deleted, incoming, or outgoing without a send error; comments and activities never count. After settling the message the job settles the next incoming message within 7 days too, because an earlier message stored late can end that one's start (its fact becomes `retracted`).
- **Phone.** A message with `hasPhone` gets one `phoneCaptured` fact (`outcomeKey = phone:<messageId>`), organic ones kept. Recounts never create phone facts: phones count from the day the facts were switched on; a recount only re-credits an existing one.
- **Credit.** The winning touch is the newest `ContactReferralEvent` of `type = 'ad'` on the same contact inbox with `occurredAt` in `[T - 7 days, T]` that was stored no later than `T + 72 hours` (ties by id), compared by the exact microsecond time. The fact (version `last_touch_7d_v1`) is `attributed` with the touch's network, ad key (Meta/TikTok `adId`; Google `adGroupId~adId`; empty when the touch has no ad id, or, for Google, no ad group), campaign and `touchAt`, or `organic`. A fact is only rewritten when its content changed, and then its revision goes up by one. "Provisional" (outcome younger than 72 hours) is not stored: readers derive it from the outcome time.
- **Recount jobs.** The `recount` job re-derives the incoming messages of a contact inbox in a time range, a page of 100 at a time (a full page queues the next one with a cursor). It is queued after the write commits: once per stored chunk of imported history (from the chunk's oldest message to 7 days after its newest), and for a touch that arrives without a new carrying message (the pending-click repair, referral-only events and a Google click lookup), from the stored touch time (a Google click keeps its own click time) to 7 days after it; nothing is queued when no touch was recorded. A recount reads the page's eligible messages over the 7 days before it once and decides every start in memory. Enqueueing waits at most 2 seconds on the queue and never throws. A recount job has no job id: a duplicate is harmless and an id would drop a later chunk.
- **Safety.** Each job runs in one main-database transaction under the workspace purge fence, a live-contact lock and a per-contact-inbox advisory lock, so two messages of one contact inbox are decided one after the other. Message reads go to the primaries of every message database and fail closed: a database that cannot be read makes the job throw and retry, never decide on a partial view.
- **Accepted loss.** The statistic is not urgent and the jobs are not durable beyond BullMQ. A lost message job undercounts that message; a lost recount can leave a stale start (imported history) or a stale credit (a late touch). Nothing repairs them. Old data is not backfilled: counting starts when the first fact is written (see `countedSince` below). A WhatsApp call moves `ContactInbox.lastIncomingMessageAt`, so a direct message sent right after a call can skip the candidate filter and its start goes uncounted (a rare undercount, accepted). The phone flag comes from the same detection as the contact update; when that update fails (logged), the message gets no phone fact, as the broadcast phone statistic.
- **Kill switch.** `ADS_ATTRIBUTION_FACTS_ENABLED` (default `true`, like `CONTACT_ACTIVITY_WRITES_ENABLED`): off, no hint is computed, no job or recount is queued, and a job already queued does nothing.

### Order facts

One `orderCreated` fact per order (`outcomeKey` = the order id, `outcomeOccurredAt` = `Order.createdAt`), written off the order path through the same `adsAttribution` queue. A later status change revises that fact; it never creates a row for the day of the change.

- **Queued after the commit, identity only.** `enqueueOrderRecount({ workspaceId, orderId })` (bounded wait, logged, never throws, no custom job id, so a later change of the same order is queued too) is called by `orderService` after `place`, `transition`, `markPaid`, `afterPaid`, `syncExternal` (before its silent return, so a history sync counts) and `delete`. The job reads the order as it is now, never a snapshot, so a payment-only change, a refund, a changed total or contact is picked up by the next job.
- **Credit.** The winner is the newest ad touch of the order's contact, on any of its inboxes (`findWinningAdTouchForContact`), with `occurredAt` in `[createdAt - 7 days, createdAt]`, stored no later than `createdAt + 72 hours`; ties by id. An order with no winner is an `organic` fact (the order's own inbox and channel); with one it is `attributed` to the touch's network, ad and campaign, on the touch's inbox and channel, while `contactInboxId` stays the order's own. A click after the order never wins it; a click detected late re-credits it: the touch enqueue helper also queues a `contactOrders` job (the contact's orders created from the touch time to 7 days after it, 50 per page with a cursor), which runs the same single-order recount. A touch stored with an inbound message (`recordInboundActivity`) queues only the `contactOrders` job, after its transaction commits and only when a touch was stored: the message's own job is queued after that commit, so it needs no message recount. An order with no contact, or deleted, retracts its fact. The recount holds the workspace purge fence, the live contact and an advisory lock per order, and re-reads the order after the contact lock (a contact changed in between throws, so the job retries).
- **Acceptance time.** Only a local transition (webshop, API, manual) is evidence: `orderAcceptedAt` = `Order.acceptedAt` with `orderAcceptedAtSource = orderEvent`. A Shopify or WooCommerce order stores the time of the sync, not of the acceptance, so both columns stay null (unknown).
- **Metrics** (attributed facts only, computed by the report query): `newOrders` = every attributed order; `closedOrders` = accepted with evidence within 7 days after the winning touch, status not `cancelled`, payment not `refunded` (shipped and completed stay closed; taking a refund back reopens it); `unknownOrders` = accepted, shipped or completed with no acceptance evidence; `closeRate` = `closedOrders / (newOrders - unknownOrders)`, null when that is 0 (10 new, 2 unknown, 6 closed = 0.75). Revenue is the sum of the closed orders' `value` per currency, never across currencies.
- **Coverage.** Orders have their own write-once marker, `InstanceSetting` `adsAttribution.ordersCountedSince`, recorded by the first order recount job that runs (`order` or `contactOrders`, in the worker; the order write path only queues). The conversation marker is older; reusing it would report zero orders for days before they were counted. A recount skips an order created more than a minute before the marker (the grace keeps the order whose change queued that first job), or past the 25-month retention. Nothing is backfilled.
- **Accepted loss, and a limit.** Like the other facts, a lost job leaves a stale number (a lost delete or refund job overstates, not only understates); nothing repairs it. Orders mirrored from a store keep their terminal status (a store-side cancel after `concluded` is not seen), so their numbers follow our copy of the order. No index was added: the contact's orders are read by `Order_contactId_idx`.
- **Kill switch.** `ADS_ATTRIBUTION_FACTS_ENABLED=false` also stops order jobs.

### Time report and settings

- **`ads.getTimeReport`** (`GET /v1/ads/reports/time`, scope `ads`): conversations started and phones captured from ads over time, read from the facts with no Meta call and no ad connection needed. Input: `from` (inclusive) and `to` (exclusive) as ISO 8601 instants with an offset, `from < to`, at most 366 days (up to two hours more, so 366 local days that cross a clock change fit); `bucket` `hour` (range of at most 31 days, with the same allowance), `day`, `week` (Monday first), `month` or `year`; optional `network`, `channel`, `inboxIds` (at most 50, deduplicated, any channel, each must be an inbox of the workspace or the call is a 400 `invalidInboxIds`) and a `phoneCountMode` override. Buckets are cut at local hour, midnight, Monday, month and year starts in the workspace timezone (`workspaceRepository.listTimezones` + `resolveTimezone`); the first and last bucket are clipped to `[from, to)`. A day with a clock change is 23 or 25 hours; with `hour`, the skipped hour has no bucket and the repeated one is two buckets.
- **Output**: `timezone`, `phoneCountMode`, `countedSince`, `provisionalSince`, `buckets[]` (oldest first) and `totals`. Each of them has `conversationsFromAds` (`[{ network, count }]`, includes clicks whose ad is unknown), `organicConversations`, `allConversations`, `phonesFromAds` and `coverage { countedSince, complete }`. Every field is always present; unknown is `null`, never 0. A `network` filter makes organic and all conversations `null` (they have no network).
- **Counted since.** `countedSince` is the instant the first fact was written, kept once in `InstanceSetting` (key `adsAttribution.countedSince`, written with `getOrCreate`, so it never moves) by the first message job or recount. A bucket (or the totals) that starts before it, or before the 25-month retention cutoff, has `coverage.complete: false` and null numbers. Before the first fact, everything is null. Switching the kill switch off and on again does not move it: the time the facts were off is a gap the report does not know about (known limit). Imported chat history can still change conversations older than `provisionalSince`; `provisionalSince` (now minus 72 hours) only covers clicks detected late.
- **Phones** (attributed phone facts only): `perAdClick` counts distinct (contact, click), `perContact` distinct contacts, `perMessage` every message. Conversation totals and `perMessage` phone totals are the sum of the bucket rows (each fact is in exactly one bucket). Distinct phone totals (`perAdClick`, `perContact`) are computed independently over the whole range, never summed, so a contact who sent a phone on two days is two in the day buckets and one in a `perContact` total.
- **SQL.** One scan per metric group over `(workspaceId, outcomeType, outcomeOccurredAt)`, with `workspaceId`, `attributionVersion = last_touch_7d_v1`, the outcome type, the range and `state <> retracted` always in the filter; the bucket is found with `width_bucket` over the bucket start instants built in the application, so DST needs no SQL date arithmetic. No cache. Only the buckets after `countedSince` are read.
- **`ads.getSettings`** (`GET /v1/ads/settings`, scope `ads`) returns `{ phoneCountMode, adAccounts: { meta, tiktok } }` (default `perAdClick`, `null` accounts; see "Ad accounts of the Ads menu"); **`ads.updateSettings`** (`PATCH /v1/ads/settings`, scope `adsAdmin`, full-access token) sets it. It changes how stored facts are counted, never the facts.
- **Retention.** Facts are kept 25 calendar months by `outcomeOccurredAt`. The daily `adsAttributionFactRetention` schedule (04:50, lock `ads-attribution-fact-retention`) fixes one cutoff per run, walks workspaces by id (the position is kept in Redis between runs), and per workspace and outcome type deletes batches of 1000 by exact primary key through the `(workspaceId, outcomeType, outcomeOccurredAt)` index, with a pause between batches and a batch and time budget per run (a backlog is logged and continued on the next run). It runs even when `ADS_ATTRIBUTION_FACTS_ENABLED` is off. The materializer never writes a fact older than the cutoff, so a recount cannot bring back an expired one.
- **Orders in the report.** Each bucket and `totals` also carry `newOrders`, `closedOrders`, `unknownOrders`, `closeRate` (0 to 1), `revenueByCurrency` (`[{ currency, amount }]`, a decimal string), `ordersByNetwork` (`[{ network, newOrders, closedOrders, unknownOrders }]`) and `orderCoverage { countedSince, complete }` (see "Order facts"). Coverage is judged on its own against `ordersCountedSince`, so a bucket can be counted for conversations and unknown (`null`) for orders. Order sums across buckets are exact; `totals.closeRate` is recomputed from the sums. The `network`, `channel` and `inboxIds` filters apply to the credited touch's network, channel and inbox. One grouped scan (bucket, network, currency) reads only the buckets counted for orders. The builder twin is `GET /workspaces/{workspaceId}/ads/reports/time` (member permission `ads` or `analytics`), calling the same function. `provisionalSince` covers late clicks only: a cancel, refund or acceptance can change any older bucket.

### Per-ad, ad set and campaign report (`ads.getAttributedAds`)

- **`ads.getAttributedAds`** (`GET /v1/ads/reports/attributed-ads`, scope `ads`; builder twin `GET /workspaces/{workspaceId}/ads/reports/attributed-ads`, member permission `ads` or `analytics`, same function `getAdsAttributedAds` in `packages/business/src/ads-attribution/attributed-ads.ts`): our numbers per ad (`level: ad`, key `network` + `adKey`), per ad set (`level: adSet`, key `network` + `adSetId`) or per campaign (`level: campaign`, key `network` + `campaignId`) for every network, next to the network's own numbers at that level. Schema: `attributed-ads-schema.ts` (subpath `@chatbotx.io/business/ads-attribution/attributed-ads-schema`).
- **Range.** `from`/`to` are ISO instants; they are widened to whole days of the workspace timezone (`from` down to its day start, `to` up to the next day start; an exact day start stays) and the answer has `requestedRange`, `effectiveRange` and `expandedToWholeDays`. More than 366 local days is `{ state: "tooLarge", reason: "rangeTooLong" }`. The network is read for the same calendar days in each ad account's own timezone (`networkCoverage[].timezone`).
- **Our numbers** (attributed facts only, `last_touch_7d_v1`): `conversations`, `phones` (by `phoneCountMode`), `newOrders`, `closedOrders`, `unknownOrders`, `closeRate`, `revenueByCurrency`, with the same order rules as the Time report (the closed/unknown SQL predicates are shared in `repository.ts`). Each family counts from its own marker: `coverage` (conversations, phones; `countedSince`) and `orderCoverage` (orders; `ordersCountedSince`) carry `countedFrom`, the latest of the effective `from`, the family's marker and the 25 months facts are kept. A range that starts before the marker is counted from it, not blanked: the facts are read from `countedFrom` to the end of the range (the per-row and the distinct phone reads use the conversation start, orders their own), `complete` is false and the numbers are only that part, never padded with 0. Only when `countedFrom` is `null` (counting has not started, or starts after the range) are that family's numbers `null` on every row and in `totals` and its facts not read. A partly counted family with no denominator (a close rate over 0 orders) is "no data", the same as a counted one. The page says from when ("Conversations and phone numbers counted from …", "Orders counted from …", one line when equal, "not counted in this range" when `null`) and the CSV notes write each family's actual counted interval.
- **Rows.** The union of the network's rows and our fact groups. Meta: `readMetaNetworkLevel` (`ads-analytics/meta-network-adapter.ts`, every currency group, the default first) serves the shared ad snapshot and the level snapshot; the rows of the level carry Meta's own numbers at that level (a campaign's or ad set's reach and frequency are Meta's, never a sum of ads), its budget (daily or lifetime, the campaign's when set there, else the ad set's, never summed), delivery status, own switch (`configuredStatus`) and, on ads, review notes. A row is listed when it delivered in the range or is not archived/deleted. `networkData` keeps `clicks` / `ctr` / `cpc` as all clicks and adds `linkClicks` / `linkCtr` / `linkCpc`, `reach`, `frequency`, `leads` (every Meta `lead` action), both messaging counts, purchases, purchase value and ROAS, comments. **Changed 2026-12-24:** campaign rows used to be the sum of their ads; they are now Meta's campaign-level numbers (no switch: the API was one day old). Google: `readGoogleNetworkLevel` (`ads-analytics/google-network-adapter.ts`, the one connected account, every GAQL request counted against the daily read budget, 60-minute snapshot per level and range) at every level; Google's ad group is the `adSet` level (the UI says "Ad groups" with Google picked) and a Google ad row's id is the fact `adKey` `adGroupId~adId`. `networkData` adds Google's own `conversions`, `conversionsValue` and `allConversions` (null for Meta; sortable, totals only with one network). Reach only on campaign rows and only for ranges up to 92 days (over it `networkCoverage[].reachNotRead: rangeTooLong`); messaging conversations started at campaign and ad group level; the budget is the campaign's on every row (`budget.sharedCampaignCount` when shared, `remaining` never: no lifetime spend is read); `status` is null (Google's delivery is not read) and `configuredStatus` is Google's switch (`ENABLED`, `PAUSED`, `REMOVED`). Performance Max campaigns have a campaign row only: `networkCoverage[].performanceMaxCampaignIds` lists them, the page marks the row and says the ad group and ad tabs add up to less. An ad Google has no name for (most types) has `unnamedAd { type, id }` and `name` `<AdType> <id>`; the page shows the type in words (untranslated types as Google names them). The old `ads.getCampaignPerformanceReport` Google read is unchanged. TikTok: no reporting read yet (`networkCoverage` `unavailable` / `notSupported`). A fact's campaign and ad set are the network's current ones of its ad (Meta inventory; Google: the ad group in its `adKey`, an ad never leaves it, and that ad group's campaign from Google's rows of the level; `ParentsOfAd`), else the campaign its click stored (no ad set for Meta); at ad level an ad the network does not list shows the smallest stored campaign. `adKey` null is the network's `Ad unknown` row, `adSetId` null at ad set level the campaign's `Ad set unknown` row, `campaignId` null the `Campaign unknown` row; all are ordinary pageable rows, never organic. Row `key` = `<network>:<adKey, adSetId or campaignId>`; an unknown ad or ad set is `<network>::<campaignId>`, `<network>:` with no campaign either.
- **Narrowed by `channel` or `inboxIds`.** Rows out of scope are left out. Scope is facts in those inboxes or channel (our numbers count only those: the credited click's inbox and channel, else the conversation's own) and, for Messenger only, the Page: an inbox of the `messenger` channel means its Facebook Page (`Inbox.sourceId`), and a Meta ad whose creative's Page (`creative{actor_id}`, read with the ad inventory and the historical id lookup as `pageId`) is one of those Pages is in scope even with no fact. `inboxIds` gives those inboxes' Pages; `channel: messenger` alone gives every Messenger inbox's Page of the workspace; with both, the inboxes must all be of that channel (else 400 `invalidInboxIds`, as for an id that is not the workspace's) and the Pages are theirs. Other channels (Instagram, WhatsApp, Zalo, ...) have no Page identity yet and are facts only. An ad whose Page Meta did not return (`pageId` null) is in scope only by facts. Campaign and ad set rows are seeded from the scoped ads' own campaign and ad set when the network row of the level is missing, so a Page's ads always show their parents; a sibling ad of another Page is never summed. The Page match changes which rows are listed, never our numbers. The cached inventory and ad snapshots carry a version of this shape, so an entry built without `pageId` is never served. An ad row keeps the whole ad's numbers. A campaign or ad set row's network numbers are the sum (`sumNetworkMetrics`) of only its Meta ads in scope (with facts there, or run by a selected Messenger Page), ratios recomputed, `reach` and `frequency` null, entity data (budget, status) from the level row: a sibling ad's spend is never in it. Google campaign and ad group rows are, like Meta's, the sum of their ads that have our numbers in that scope (ratios recomputed, reach "-", Google conversions summed; `metricBasis: summedAds`, `dataLevel: ad`): Google's ads are read too (one more quota-counted read), and the report fails for Google when either read does. Google ad rows keep the whole ad's numbers. `networkCoverage[].dataLevel` / `metricBasis` (`native` or `summedAds`, null with no numbers) say which applies.
- **Ads the inventory no longer lists.** An ad that delivered in the range but is not in the account's current ad list (archived or deleted since, typical for last month) is read by id (`listAdsByIds`, `GET /act_<id>/ads` with `filtering id IN`, chunks of 50 ids). That read asks for every effective status EXCEPT `DELETED` (`ID_LOOKUP_EFFECTIVE_STATUSES`): Meta refuses a filtered read that names `DELETED` (HTTP 400, code 100, subcode 1815001, verified live 2027-01-02), which used to fail the whole account and hide its Meta rows. A deleted ad is simply not returned: with live insights its row keeps the insights' name and ids, with stored insights only its id and numbers (names and parents null; its facts may give the campaign); its state is unknown, never inferred `deleted` (so it is in `allButDeleted` and `all`), and without facts it cannot be matched to a Page. The lookup is also where `pageId` of those ads comes from; the management reads (`meta-status.ts`, `meta-entity-change.ts`) share it and answer `notFound` for a deleted id.
- **Capabilities.** `networkCapabilities[]` has one entry per network of the report: its row levels, the columns it fills per level with how they combine and total, and its row actions (provider support, never a permission). They come from `ADS_REPORTING_ADAPTERS` (`network-adapter.ts`: per network its capabilities only; each network's rows are read by its one level function, `readMetaNetworkLevel` / `readGoogleNetworkLevel` / `readTiktokNetworkLevel`).
- **TikTok.** `readTiktokNetworkLevel` (see "TikTok reporting" above) at every level, every advertiser in its own currency; its ad group is the `adSet` level; one ad row per `ad_id_v2` with every clicked creative mapped to it; narrowed, its campaign and ad group rows are the sum of their matching ads like Meta's and Google's.
- **Filters, totals, sort, page.** `search` (name, campaign name, ad set name, `adKey`, `adSetId`, `campaignId`), `adAccountId` (a Meta `act_<digits>`: the rows Meta lists in that account, with our numbers of their ads; other networks and ads Meta does not list are left out; Overview's cards and the page's ad account picker send it with the picked account), `campaignId`, `adSetId`, `creativeId` (`level: ad` only: the ads whose creative Meta lists with that id; an ad Meta does not list has none and is left out; totals cover the kept rows), `withConversationsOnly` and `status` filter the rows; `totals` covers every matching row: counts and revenue summed, `closeRate` recomputed, distinct phones counted again in SQL over the matching rows (`perMessage` is the sum), network numbers summed per currency (`networkByCurrency`, ratios recomputed; reach and frequency have no total; clicks, link clicks and the action counts only when one `network` is chosen, else null). Sort over all matching rows, nulls last both ways, ties by `key`, revenue compared as exact decimals; the new network columns are sort keys too; amount sorts (`revenue`, `spend`, `cpc`, `cpm`, `linkCpc`, `purchaseValue`, `conversionsValue`) need `sortCurrency`. Then the page (`perPage` at most 100). More than 10,000 rows before filters is `{ state: "tooLarge", reason: "tooManyRows" }`, never a truncated list.
- **Status (`status`).** The object's CURRENT state on its network, not its history: `on` (Meta active, in review, rejected or with issues, so a problem stays visible; Google `ENABLED`; TikTok `ENABLE`; tracking links), `off` (Meta paused or archived; Google `PAUSED`; TikTok `DISABLE`), `deleted` (Meta deleted; Google `REMOVED`; TikTok `DELETE`), `allButDeleted` and `all`. Omitted = `all` for API callers (nothing changes for existing ones); the page sends `allButDeleted`. Meta uses the effective state (a campaign or ad set paused above an ad makes the ad `off`: Meta's `CAMPAIGN_PAUSED` / `ADSET_PAUSED` are `paused`); Google and TikTok use their own switch (`configuredStatus`), because their delivery status is not read. A parent's state is its own network status, never inferred from its children. A row whose state is unknown (no network row, the network did not say, an ad the network no longer returns, `Ad unknown`) is only in `allButDeleted` and `all`. Every row has `entityStatus { status, configuredStatus, effectiveStatus }` (null when the network has no row for it), filled even when `networkData` is null: a campaign or ad set narrowed by `channel` or `inboxIds` with no ad to sum has no `networkData` (its numbers stay unknown, never 0) but keeps its state. `statusCounts { on, off, deleted, unknown }` counts the rows that match every filter but `status` whatever `status` is, so the page can show "Off (108)"; `totalCount`, `totals`, paging and sort follow `status`.
- **Network failures never hide our numbers.** Each network read is caught on its own: `networkCoverage[]` is `connected` (with `dataLevel`, `dataAsOf`, `isStale` when a stale snapshot is served), `notConnected`, or `unavailable` with a `reason` (`reconnectRequired`, `adAccountNotFound`, throttles, `providerUnavailable`, `rateLimited`, `tooManyAds`, `tooMuchData`, `rangeTooOld`, `notSupported`).
- **SQL and caching.** Grouped reads in `repositories/advertising-attribution-fact/attributed-ads.ts`: conversations and orders by (network, adKey, stored campaignId[, currency]); phones per row with `SELECT DISTINCT` per row key (campaign and ad set rows resolve the ad's parents through a `jsonb_to_recordset` map of the network's current campaign and ad set per ad, so an ad set's phones are recounted, never summed); the distinct total joins the matching row keys as a jsonb recordset (null keys compared as `''` so it stays a hash join). Every read carries `workspaceId` (one partition), the version, the outcome type and the half-open range. Nothing is cached: every page is a live read (`dataAsOf`), so numbers can move between pages; the network snapshots keep their own caches. Load gate (one workspace, 5M facts, 366 days, 10k ads, whole-year range): `AdvertisingAttributionFact_outcome_idx` does not cover adKey/campaignId/channel/inbox/order columns (the planner read the PK and heap, ~2 s, p95 ~3.9 s), so migration `20261224003648_ads_attribution_fact_report_index` ADDS the covering `AdvertisingAttributionFact_report_idx` and keeps `outcome_idx`. With it every read is p95 < 0.8 s.

### Print and download (`ads.exportReport`)

- **`ads.exportReport`** (`GET /v1/ads/reports/export`, scope `ads`, read-only tokens included; builder twin `GET /workspaces/{workspaceId}/ads/reports/export`, member permission `ads` or `analytics`; both call `exportAdsReport` in `packages/business/src/ads-export/service.ts`; CLI `chatbotx ads reports-export`): the CSV of the Time tab (`tab: time`, the input of `ads.getTimeReport`, `bucket` required) or the Ads tab (`tab: attributed`, the input of `ads.getAttributedAds`: `level`, filters including `status` and `creativeId` (the Ads tab filtered to one creative exports only that creative's ads and totals), sort) with `columns`, the columns to write in order (the Time table's ids, or the Ads table's column ids). Paging fields are accepted and ignored. The answer carries the file itself (`csv`, `fileName`, `mimeType`, `rowCount`, `dataAsOf`); there is no export job or stored file.
- **One read.** The Ads tab's report is built once by `buildAdsAttributedAds` (the pre-paging result `getAdsAttributedAds` pages), so the file is never assembled from live pages; the Time tab reads `getAdsTimeReport` once. The columns' values come from the same projection as the table (`ads-export/column-values.ts`, registry `ads-export/columns.ts`; the builder re-exports both), so a cell and its file value never disagree.
- **File.** A UTF-8 byte-order mark, the header, the rows in the report's order (Time: newest bucket first, bucket start and end as local times with their offset), the totals (`rowType` `total`; the network's totals in several currencies are one `currencyTotal` row per currency), then after an empty line the report's notes as `key,value` (effective range, timezone, `dataAsOf`, `provisionalSince`, counting coverage (each family's counted interval from `countedFrom`, not only the markers), filters (including status and creative), sort, each network's state). An unknown value is an empty cell, never 0; revenue has one column per currency (`revenue.<ISO-3>`); `currency` and `budgetCurrency` say what the network's amounts are in. Totals are the report's own: distinct phones are not re-added, reach and frequency have none. Every cell is quoted. Text cells (names, ids, notes) go through `escapeCsvCell` (a leading `=`, `+`, `-`, `@`, tab or carriage return prefixed with `'`, line breaks flattened); our numbers and revenue amounts are written as they are, so a spreadsheet keeps `-5` a number (`csvCell` in `ads-export/report-csv.ts`).
- **Limits.** The reports' own (366 days, hour buckets 31 days, 50 inboxes, 10,000 rows) and an 8 MiB file (`MAX_ADS_EXPORT_BYTES`): over one the answer is `{ state: "tooLarge", reason }` (`tooManyRows`, `rangeTooLong`, `fileTooLarge`) with no file, never a cut one. A completed export is audited (`action: export`, tab, level, row count, file name) without the file's contents.
- **UI.** The Time and Ads pages have **Download CSV** (the builder twin with the page's input and its visible columns in the table's order; the file is saved as a Blob) and **Print** (`window.print()`, no API): `ads-print.css` prints only the page (`.ads-print-page`), hides buttons, menus and paging (`.ads-print-hide`), unpins the table and its scroll box, repeats the header on every sheet and prints the totals once. Filters, notices, the chosen columns and the totals stay. Print shows the page on screen (the current page of the Ads table); the CSV has every matching row.

### Turn ads on or off, and "Needs improvement" (Meta, Google, TikTok)

- **`ads.updateEntityStatus`** (`PATCH /v1/ads/entities/status`): `network`, `level` (`campaign | adSet | ad`), up to 50 different `ids`, `status` `active | paused`. Token scope `ads` (full-access token; read-only tokens refused); member permission `ads` in the builder. Meta, Google and TikTok; a network without a handler answers `notSupported` per id (`networkCapabilities[].operations` in `ads.getAttributedAds` says which network can).
- **Ids.** Every id is resolved through the workspace's own connections to its ad account and level, from that account's inventory. A foreign, wrong-level or malformed id is refused without any write; when an account cannot be read or the account list is incomplete the id is refused (`inventoryUnavailable`): fail closed.
- **Per row:** `updated` (read back from Meta), `unchanged`, `rejected` + `code`, `unverified` (the send or the read-back failed: the change may or may not have happened; look before retrying). Never retried automatically.
- **30 seconds.** Meta allows one change per object every 30 s: an atomic reservation per Meta object shared by every workspace, taken right before that object's own write, held while it is in flight and counted 30 s from the end of the write; a second change inside the window is `tooSoon` with `retryAfterSeconds`. Meta's own 613/4841018 is the same and closes nothing else; other throttles open the account gate (`throttled`).
- **Campaign off.** Turning a campaign off sends only the campaign's switch: its ad sets and ads keep theirs, their delivery reads `CAMPAIGN_PAUSED` ("Chiến dịch đang tắt").
- **Confirmation.** Turning on is confirmed in the builder only; the API does not ask again (agents must ask the person). Off never asks.
- **Caches.** Each write gives the ad account a new mutation generation (a never-reused token, kept 24 h after the last write) before sending and after the read-back; the inventory keys (10 min) and every report snapshot key (15 min) include it, so a refresh, an old snapshot id, the stale fallback or a build that raced the write never shows the old status.
- **Audit.** One entry per object (network, level, id, account, requested, outcome, code, status before/after); no token or raw answer. Written as soon as each account's writes are done, so a later failure still leaves them (that account's unanswered ids come back `unverified`); an entry that cannot be queued is logged at error. Source `builder` for the builder; a token call keeps its token's source (`api-token:<id>`, `mcp-oauth:<client>`, …).
- **Durable request and history (Stage 3 write foundation).** Every call that sends is first stored as an `AdsChangeRequest` (caller, procedure, the caller's `Idempotency-Key`, a fingerprint of the input, the validated input), and each object gets an `AdsChange` row: its intent is stored just BEFORE its send (`state unknown`, `code sendAttempted`, the status read just before as `expected`; it is stored only while the request is still `sending`, so a call the recovery job already took over sends nothing, and a workspace being purged sends nothing) and replaced after by the outcome: `applied` (the read-back equals the target; `code alreadyAtTarget` when nothing was sent), `rejected` (nothing changed), `accepted` (the network applies it later: `effectiveAt`, `vendorTaskId`; used by later changes) or `unknown` (a timeout, or a read that still shows the old value: that is NEVER a failure, the change may land later, and we never retry it). A send whose own answer was lost but whose read-back shows the target is `applied` with `code unattributed` (the public answer stays `unverified`: it cannot say our send did it). A call whose outcome rows could not be stored leaves the request open for the recovery job. A row only moves forward: an intent is replaced by an outcome, a definite outcome is never replaced. The answer of a request is always built from its rows under the request's lock, so the live call, the recovery job and a replay agree. `ads.listChanges` reads this history (scope `ads`, read-only token works; builder: Ads read); it is our own record, never a call to the network, and is kept 25 months (a key older than that is forgotten).
- **Changes the network reports (Stage 3 PR 20; `ads.listNetworkChanges`, builder twin `/ads/network-changes`).** Vendor-side history, read LIVE on every call (never stored, never cached, so no purge): Meta `GET /act_<id>/activities` (AdActivity; the edge page lists no parameter, Meta's own SDK lists `since`, `until`, `after`, `limit`, `oid`; "one week's data by default", retention beyond that and the order of the rows are not documented) and Google `change_event` (30 days, a date filter and `LIMIT` of at most 10,000 are required, a change can show up 3 minutes late, Google Ads Editor changes are not reported; a SearchStream is one operation of the project's daily budget, so production volume needs Basic access). TikTok is NOT supported: `/changelog/task/create|check|download` exists (v1.3) but its official page could not be read, and the request fields, the window and the format of the downloaded file are unverified. One procedure apart from `ads.listChanges` on purpose: it spends the network's quota, fails on its own (our rows are never hidden by a network outage) and pages differently. It returns network events only; a client shows both lists by time. Each event is `origin: unknown`; `possibleRelatedChangeIds` names our own changes to the same object, level and kind within -1 min / +5 min (never rows that were `rejected`, `alreadyAtTarget` or `unattributed`; a Google change made in the web screen is never offered): a HINT, both records stay. Event identity: Google's `change_event` resource name; Meta sends no id, so a hash of what it sent (two events identical to the second are one). `kinds` are our words (one event may carry several, e.g. name and status), an unknown type is `other` with the network's name in `vendorType`. Window: Meta 7 days, Google 30 days and not older than 30 days (422 `windowTooLong` / `windowTooOld` / `windowEmpty`); the window is frozen in `nextCursor`; a page is cut only between whole seconds, a read is bounded to 300 events per call and a cut list holds back its oldest second and asks for it again; a second that alone fills a read is skipped and `coverage` says `partial`. Failures are `coverage.unavailable` with a reason (`notConnected`, `reconnectRequired`, `permissionMissing`, `throttled` + `retryAfterSeconds`, `providerUnavailable`), never an empty list. Admission: 30 reads a minute per workspace on Meta (every physical attempt is also a Meta read point, refused when the account's window is full), 6 on Google (plus Google's daily operations); Redis down refuses the read (fail closed). People: `actor` (Meta's name, Google's email) is removed unless the token has `adsAdmin` or the member is a workspace admin (`peopleHidden`); the vendor's `extra_data` and the old/new resources are never returned. In the builder it is part of the ONE history sheet (row menu and Campaigns toolbar): ours and the network's events merge by time, each marked "Made from ChatbotX" / "Reported by the network"; network events show only for Meta (one account) or Google, only while no who or result filter is set, a field filter narrows both lists, and the network window is the date filter capped at 7 days. People are redacted by the same rule as `ads.listChanges` (builder: workspace superAdmin; API: `adsAdmin`). Not built: TikTok, attribution of a Meta event by application id (needs the per-tenant credential), before/after values, a copy or cache.
- **Audience breakdowns (Stage 3 PR 26; `ads.getBreakdown`, builder twin `/ads/breakdown`).** How an ad account, or one campaign, ad set or ad, did per audience group over a date range (`from`/`to` are days of the account's time zone, at most 366 days; `level` and `objectId` are sent together, omitted = the whole account). `dimension`: `age`, `gender`, `country`, `placement`, `device`. Meta only today: `GET /act_<id>/insights` with `breakdowns` = `age` / `gender` / `country` / `publisher_platform,platform_position` / `device_platform` (names read in https://developers.facebook.com/docs/marketing-api/insights/breakdowns on 2026-12-28), `level` = account or the object's own level, `filtering` by `campaign.id` / `adset.id` / `ad.id` so an object of another account answers nothing, no `time_increment`, fields `account_currency,spend,impressions,reach,clicks,actions` (the breakdown values are not requested as fields; each row is expected to carry them, to check on a real account). Rows carry exact spend text, `reach` as the network sent it (never added: rows overlap, the output has no total), and conversations started, leads, purchases (each null when Meta sent no such action, also when `coverage` is `complete`). Google and TikTok answer `coverage.unavailable` with `networkNotSupported` and nothing is called (the field names are in `ads-api-map.md` only; no reader or credential path exists yet). Nothing is stored. The account is resolved to one of the workspace's own BEFORE the cache (a disconnected account is never served; an unreadable account list is `providerUnavailable`, never a missing account), then the read goes through the shared report cache (`readCached`: stale-while-revalidate with one refresh at a time, 10 minutes, key `ads:report:breakdown:<level>:<id>:<from>:<to>:<dimension>` + workspace + account + sources fingerprint + the account's mutation generation; failures are never cached), the account's connections (token failover, throttle gate) and Meta's read points per physical attempt. Admission: 60 calls a minute per workspace, cache hits included (resolving the accounts can cost the network requests), failing CLOSED when Redis cannot answer. To check on a real account: the `platform_position` combination, reach on ranges older than 13 months, and the effect of a lost account permission on the cached copy (the account list is cached up to an hour). Builder: "Audience breakdown" in the "..." menu of a Campaigns row opens a panel (dimension buttons, 7/30/90 days, table, skeleton, error and not-available states).
- **Replay.** With an `Idempotency-Key` (the public API; the builder sends none yet), the same key and input answers with the stored result and sends nothing, even while writes are throttled or switched off; another input is 422 `idempotencyKeyReused`; a call still running (or in recovery) is 409 `idempotencyKeyConflict`. The opt-in middleware in front only protects five minutes; this ledger does not expire. Without a key every call is its own request (no dedupe). A replay equals the first answer, `retryAfterSeconds` included.
- **Write admission.** A new write is admitted by the `write` class: the emergency switch `ADS_WRITES_DISABLED` (off by default: writes are on), then the workspace's 20 calls a minute, and Meta's points (a write 3, a read 1 per ad account in 300 s windows, docs only). It fails CLOSED when Redis cannot answer (rows `providerUnavailable`, nothing claimed or sent). Per-object slots and Google's and TikTok's own counters apply as before.
- **Crash recovery.** A request still `sending` after 10 minutes is taken by the `adsChangeRecovery` job (every minute, bounded). It reads the objects whose intent row is still `sendAttempted` through the network's own reader and NEVER sends: target read -> `applied` with `code recovered` (the answer says `unverified`: it cannot tell our send did it), another value or not listed -> `unknown`, a read that fails is tried again on a later run up to 5 takes, then `unknown`. The account pinned in the intent must equal the account read now. An id with no row was never sent.
- **Inventory.** After a write the read-back is stored through the fenced inventory writer with the time the read began (Meta: status, delivery status, neutral status; Google and TikTok: the own switch only), and one refresh of the ad account is asked for per five minutes (coalesced; the manual sync's own limits apply).
- **Not done / to check.** TikTok scope ids to write categories ("reconnect to allow changes") are not built: TikTok's permission page is not readable here and the scope ids are unverified; a vendor refusal is still `permissionMissing`. Preview tokens exist (`preview-token.ts`: workspace, actor and input bound, 10 minutes, one use) but no procedure issues them yet (first user: the delete and change previews).
- **Rate limit.** `ENTITY_STATUS_CALLS_PER_MINUTE` (20) calls per workspace per clock minute; a call past it sends and audits nothing and refuses every id with `throttled` and the seconds left in the minute.
- **`ads.getEntityRecommendations`** (`GET /v1/ads/entities/recommendations`): Meta `/act_<id>/recommendations`, only the items naming the object: `type`, `body`, `liftEstimate` (Meta's sentence), `url` (kept only when https on `www.`, `business.` or `adsmanager.facebook.com`; redirect hosts such as `l.facebook.com` are dropped), `objectIds`. Same id checks. Read only; applying advice is stage 3. The builder shows "Cần cải thiện" only on rows with advice.

#### Google (`ads-entity-management/google-*.ts`)

Built from the official Google Ads API **v25** docs only (`integrations/google-ads/src/apis/entity-management.ts` cites each page); **docs only, not checked on a real account**. It runs on today's Explorer access (status mutates are not on Explorer's restricted list); Basic only raises the daily operations.

- **Ids.** Our `adSet` is Google's ad group; an ad id is `adGroupId~adId` (the `AdGroupAd` resource id, the fact `adKey`). A malformed id is `invalidId` before any call. Every other id is resolved against the inventory of the workspace's one connected Google Ads account at that level (`getLevelEntities`, not removed; cached 10 minutes under the account's mutation generation, one counted request on a miss): an id not listed there is `notFound` and nothing is read or sent for it; with the inventory cached a foreign id costs no Google call. No connection: `notConnected`; a grant to renew: `reconnectRequired`.
- **Write.** One partial-failure mutate per call (`campaigns:mutate`, `adGroups:mutate`, `adGroupAds:mutate`), each operation an `update` of `status` alone (`updateMask: "status"`, `ENABLED` or `PAUSED`); a campaign turned off keeps its ad groups' and ads' own statuses. Before it, the objects' status is read by id (one GAQL request): already at the target is `unchanged` and not sent. After it, the status is read back by id: `updated` only when Google named the resource and the read-back shows the target. An operation Google refuses (`partialFailureError`, located by `operations[i]`) is `rejected` (`quotaError` → `throttled`, `authorizationError` → `permissionMissing`, else `providerRejected`, e.g. `CONCURRENT_MODIFICATION`) and is not read back; a request-level 4xx (outside the operations) changes nothing and refuses every id; a 5xx, a timeout or a dropped connection is read back (`unverified` + what Google shows). Never retried. `effectiveStatus` is always null (Google's delivery status is not read).
- **No 30 seconds.** Google documents no minimum time between two changes of one object, so the shared change slot (`reservation.ts`) is held only while the request is in flight and freed after it: a second write of the same object during that time is `tooSoon` with the seconds left; right after, it goes.
- **Daily operations.** Each object sent is one operation of the platform's daily Google Ads budget (Google counts every mutate operation, refused ones too); the batch is counted before it is sent, in the same counter as report reads (`chargeGoogleReadQuota` with `operations`), so a write never pushes the reads past the cap and vice versa. Over the cap nothing is sent and every id is `throttled` with `retryAfterSeconds`. Conversion uploads never pass through this counter and are never stopped by it. A write costs: inventory 1 (cached), status read 1, mutate 1 per object, read-back 1.
- **Caches.** The account's mutation generation moves before the send and after the read-back; the Google level snapshots, the Google campaign snapshot (`ads.getCampaignPerformanceReport`), the inventory and the advice keys all hold it, so no report shows the status from before.
- **Advice.** Google's `recommendation` resource, not dismissed (one GAQL request), narrowed to the items naming the object: a campaign through `recommendation.campaign` / `campaigns`, an ad group through `recommendation.ad_group`. Google's advice never names an ad, so an ad id is `notSupported` with no call. Each item: `type` (Google's `RecommendationType`), `body` and `liftEstimate` null (Google sends no sentence; the builder says so and links out), `url` = `metrics.optimization_score_url` of the item's campaign and type (a second GAQL request, only when there is advice), kept only when https on `ads.google.com` (the docs name no host: docs only), `objectIds`. Cached 10 minutes per account and generation. For an ad group item the link opens the campaign's optimization page, not the ad group (Google documents the link for customers and campaigns only).
- **Capabilities.** Google declares the row actions of `ads-api-map.md` §3: status at every level, rename (campaign, ad group), budget and schedule (campaign), delete (every level); only the status is performed (`operations`).

#### TikTok (`ads-entity-management/tiktok-*.ts`)

Built from TikTok's official Marketing API **v1.3** docs only (`integrations/tiktok-ads/src/apis/entity-management.ts` cites each page); **docs only, not checked on a real account**.

- **Ids.** Our `adSet` is TikTok's ad group. Ids are TikTok's decimal strings: anything else is `invalidId` before any call. Every other id is resolved against the inventory of every advertiser of the workspace's TikTok Ads connection at that level (`/campaign/get/`, `/adgroup/get/`, `/ad/get/`, every page counted; cached 10 minutes under the advertisers' mutation generations): an id not listed is `notFound`, with the inventory cached a foreign id costs no TikTok call. An ad's id is its `ad_id_v2` (an Upgraded Smart+ ad: its `smart_plus_ad_id`); an ordinary ad is switched by its `ad_id`. The owning advertiser is the one whose listing holds the id; no other id is read on its own.
- **Which endpoint.** `campaign_automation_type` decides: `MANUAL` goes to `/campaign/status/update/`, `/adgroup/status/update/` (with `allow_partial_success`) or `/ad/status/update/`; `UPGRADED_SMART_PLUS` (an ad: its creatives' `UPGRADED_SMART_PLUS_CREATIVE`) goes to `/smart_plus/campaign|adgroup|ad/status/update/` (an ad by `smart_plus_ad_ids`). The docs say the ordinary endpoints "cannot be used to create or update" Upgraded Smart+ objects but not what their status endpoints answer, so an Upgraded Smart+ id is never sent to them. A legacy `SMART_PLUS` object (to be deprecated, its own `/campaign/spc/` endpoints) and a type TikTok did not send are `notSupported` (safe option: nothing is written).
- **Write.** `operation_status` `ENABLE` or `DISABLE` only (never `DELETE`), up to 20 ids per request (so 50 ids are three requests per endpoint family and advertiser), the first refused request refuses the ids after it. Before: the objects' switch is read by id (one counted request: already at the target is `unchanged` and not sent; a `DELETE` or `FROZEN` object is `providerRejected`). After: read back by id; `updated` only when TikTok listed the id as changed and the read-back shows the target. Ids in an `error_list` are `rejected` (`providerRejected`; the error text is dropped). The campaign endpoint and the ad endpoints list changed ids only, so an id missing from the answer is read back, never assumed. A campaign turned off keeps its ad groups' and ads' switches.
- **Failures.** Never retried. `40100` / `40016` / `40133` and HTTP 429 are `throttled` (the 5-minute gate of `tiktok-read-quota.ts` opens; HTTP 429 says 60 s); `40102` / `40104` / `40105` `reconnectRequired`; `40001` / `40106` / `40119` / `40300` / `40301` `permissionMissing`; any other `4xxxx` is a refusal (`providerRejected`: docs only, the non-partial endpoints are not documented as atomic, so every row is read back anyway). A TikTok system error (`51065`, `5xxxx`), a code outside those ranges, an unusable body, a timeout, a 5xx or a dropped connection may have changed it: the rows are read back and are `unverified` (`writeUnconfirmed`, or `readBackFailed`).
- **Quota.** Every write and read is counted first in the TikTok app's per-second and per-minute counters per endpoint (`tiktok-read-quota.ts`, the same gate as the reports), and a throttle answer parks the endpoint.
- **No minimum interval.** TikTok documents no minimum time between two changes of one object, so the shared change slot (`reservation.ts`) is held only while the requests are in flight; a second write of the same object meanwhile is `tooSoon`.
- **Caches.** The advertiser's mutation generation moves before the first send and after the read-back; the inventory and advice keys and every TikTok level snapshot key include it, so a refresh never shows the old switch (the rebuilt snapshot reads the lists and the report again).
- **Switch in the table.** TikTok's `ENABLE` / `DISABLE` read as on / off like Meta's `ACTIVE` / `PAUSED`; ON is confirmed in the builder only, like every network.

### TikTok budget and copy (Stage 3 PR 12 and 17)

Verified in a browser on 2026-12-28 against TikTok's v1.3 portal pages (cited in `integrations/tiktok-ads/src/apis/entity-write.ts`); **docs only, not checked on a real account**. Verified: `/campaign/update/` is a partial update and `budget` must be at least 105% of the current spend (TikTok enforces it; no local floor, follow-up); `/adgroup/budget/update/` takes `budget: [{adgroup_id, budget}]` (lifetime, now) and `scheduled_budget: [{adgroup_id, scheduled_budget}]` (daily, from 00:00 the next day in the account's zone, locked 23:55-00:00); the copy create call needs `request_id` as "a string representation of a 64-bit integer" (we send a random positive 63-bit one) and answers `task_id`, or code 0 with a non-empty `adgroup_error_list`, an empty `task_id` and NOTHING created; the check call answers `task_status` `RUNNING` / `SUCCESS` / `FAILURE` and `task_result.campaign_id` (null when the campaign was not created, even on `SUCCESS`). Still **to check on a test account**: that the two budget calls answer `{}` on success, the error code a not-allowlisted app gets (until it is known such an answer is a plain `providerRejected` and no allowlist is remembered), and whether a Search campaign can be told apart (`is_search_campaign` is not read, so after 2027-01-01 those objectives are refused). The TikTok app must also have the write scope categories ("Create and Update Campaigns / Ad Groups", owner task, D12).

- **`ads.updateEntity` / `ads.previewChange`, `change.kind` `budget` only** (any other kind is `notSupported`; an ad, an Upgraded Smart+ object and a dynamic daily budget too). The budget is changed where TikTok holds it (`budget_mode` `BUDGET_MODE_DAY` daily, `BUDGET_MODE_TOTAL` lifetime; unlimited has none: `budgetOnAdSets` / `budgetOnCampaign`). Same pipeline, preview token, `expected`, spend guard rails, 24-hour ledger, approval gate (`money`), claim, intent row and one send under the object's slot as Meta. Decimals are the currency's (the same units the ledger counts: VND and JPY none). A campaign: `POST /campaign/update/` with `campaign_id` and `budget`; applies now, read back, `updated`. An ad group: `POST /adgroup/budget/update/`; a lifetime budget applies now (`updated`); a daily budget is SCHEDULED by TikTok for about 00:00 the next day in the advertiser's time zone (`/advertiser/info/` `timezone`): the answer is `accepted` with `effectiveAt` (that midnight, UTC), nothing is read back (it would show the old value), and the history row is `accepted`. An unknown time zone refuses a daily ad group budget (`providerUnavailable`) before sending. The endpoint is locked 23:55-00:00 of the advertiser's day: refused `tooSoon` with the seconds to midnight, nothing sent (checked before and again under the slot). A second daily ad group change while one is scheduled is refused `tooSoon` until it takes effect (otherwise it would be judged against the value that is about to be replaced and could overwrite it): the send leaves a Redis marker (`ads:tiktok:scheduled-budget:<ad group id>`, no workspace in it, so another workspace reaching the same advertiser is held back too) BEFORE it frees the object's slot, and our own history (an `accepted` row, or an intent whose send was attempted) holds the same fence per workspace when Redis lost the marker. The 105% floor of the current spend is enforced by TikTok (a refusal is `providerRejected`); no local floor yet (follow-up: the spend the floor is read against is not verified).
- **Accepted changes.** The every-minute `adsChangeRecovery` job also runs `reconcileAcceptedChanges`: it takes the `accepted` `AdsChange` rows whose `effectiveAt` has passed (or that have none: a copy task) and that were not looked at for a minute (`takeAcceptedDue`, which stamps `updatedAt`; a settle only succeeds for the stamp it was taken with, so a slow look cannot overwrite a newer one), asks the network adapter's `reconcileAccepted` (reads and polls only, never a send, every poll counted by the TikTok gate) and moves the row: `applied` (code `reconciled`, `observed` the value read or the copy's id), or `unknown` (`writeUnconfirmed`) when nothing proves it by the network's window (budget: 6 hours after `effectiveAt`; copy task: 24 hours after the request; whatever the reads say, 48 hours). A read that still shows the old value is never a failure. The answer stored for the original request (replay of an `Idempotency-Key`) stays `accepted`; the change history shows the settled state.
- **`ads.duplicateEntity` for TikTok.** A campaign only (an ad group or ad is `notSupported`; the plan's Upgraded Smart+ copy endpoints are not built). The copy is a TASK: `POST /campaign/copy/task/create/` for ONE campaign with `operation_status=DISABLE` (paused, sent explicitly) and our own `request_id` (a random positive 63-bit integer, as decimal text, made before the send and stored with the intent row as `vendorRequestId`; TikTok dedupes the same id for 10 seconds only, so the durable claim is the real protection and the call is never retried, not even by recovery). TikTok's copy always carries what is inside the campaign, so `deepCopy: true` is required (`deepCopyRequired` otherwise; there is no limit on the number of ads). An answer with a task id is `accepted` (`taskId`, history row `accepted` with `vendorTaskId`); code 0 with an `adgroup_error_list` created nothing and is `rejected` (`providerRejected`, the slot is free); an answer with no task id and no reason, a lost answer or an unusable one is `unverified` (check TikTok for a copy; we never send it twice). The reconciliation polls `/campaign/copy/task/check/` and stores the new campaign's id as `observed` (`applied`); a `FAILURE`, or a `SUCCESS` with no new campaign id, is `unknown`, never "nothing was made" (a failed task may have made part of a copy). Whether a campaign is copyable comes from its own `objective_type`, never from a failed copy: from 2027-01-01 TikTok no longer copies Sales, App Promotion and Lead Generation campaigns except Search Legacy Manual Flow ones (which we cannot tell apart), so `PRODUCT_SALES`, `WEB_CONVERSIONS`, `APP_PROMOTION` and `LEAD_GENERATION` are `copyNotAvailable` from that date; only REACH, TRAFFIC, VIDEO_VIEWS, ENGAGEMENT, APP_PROMOTION, LEAD_GENERATION and WEB_CONVERSIONS are ever copied (PRODUCT_SALES never), and an objective TikTok did not report is never assumed copyable. The create call has its own app limits in our gate (1 a second, 30 a minute; the check call 2 and 60, `tiktok-read-quota.ts`); the copy is allowlist-only on TikTok's side, which we cannot test beforehand.
- **Fences, fail closed.** (1) A daily send whose answer never came is `unverified` WITH its `effectiveAt`; its history row is `accepted` (code `writeUnconfirmed`), so the fence and the reconciliation treat it like an accepted one and read it back after its time. (2) The scheduled marker is written BEFORE the send and lives until midnight plus the reconciliation's grace and an hour; a marker that cannot be written stops the change (`providerUnavailable`, nothing sent), one that cannot be read refuses (`providerUnavailable`). The reconciliation lifts the fence only after a live read taken after the change's time is stored in the inventory (a failed inventory write keeps it). (3) An immediate budget write (campaign budget, lifetime ad group budget) leaves a 2-minute `budget-changed` marker before the slot is freed, and every switch-on (campaign or ad group, direct, bulk or approved) is refused `tooSoon` while a marker or a scheduled change exists. The activation guard hands the writer the budgets it judged (`countedBudgets`) and every object the verdict depends on (`watchedBudgetObjects`: the targets, the campaign that holds the budget of an ad group, the ad groups that turn on with a campaign), whose markers and scheduled changes are checked again; with the slot held, before `ENABLE` is sent, the writer reads each live again and refuses `tooSoon` when one differs, `providerUnavailable` when one cannot be read.
- **Follow-ups (not built).** Switching an ad group on (directly, through its campaign, in a bulk status call or by an approved staged change: all are `updateEntityStatus`) while its scheduled daily budget is pending is refused `tooSoon` (`pendingBudgetOf` of the adapter, read from the Redis marker and our own history; a pending state that cannot be read refuses `providerUnavailable`), because the activation guard would judge the old budget; it passes once the budget is applied (the reconciliation stores the applied budget in the inventory BEFORE the change stops counting as pending). The ad group's own status write checks again with the object's slot held; the children of a campaign are checked only before the campaign's switch-on (see below), and a campaign that holds its own budget is refused too while a child that turns on with it has one pending. Lifetime budgets have no `daysLeft` (the ad group's schedule is not read), so with an enforced maximum set they are `maximumUnverifiable`. The ledger's 24-hour window can end before TikTok's next midnight on a clock-change day. The allowlist answer is not remembered (its code is unknown). Reconciliation re-checks the connection's current advertiser selection only through the inventory.

- **Advice.** `GET /tool/diagnosis/get/` (`filtering.adgroup_ids`, at most 20 ad groups a request, cached 10 minutes): TikTok documents it for "your active ad groups" only, so a campaign or an ad is `notSupported` without any call, and an Upgraded Smart+ ad group is `notSupported` too (the docs do not say it is covered: safe option). Each suggestion of the three categories (`creative`, `bid_and_budget`, `event_track`) becomes one item: `type` `<category>:<issue_suggestion>` (e.g. `bid_and_budget:SUGGEST_BUDGET`), `body` and `liftEstimate` null (TikTok sends an issue code and numbers, no sentence), `url` null (the docs name no Ads Manager address, so no link is rendered), `objectIds` the ad group and the ad when TikTok names one. An ad group TikTok returns nothing for ("Ad groups with no suggestions will not be returned"; inactive ones are not diagnosed) is `ready` with no advice.
- **Unverified (docs only):** whether the campaign and ad status endpoints answer every changed id as the examples show; whether `/campaign/status/update/` accepts Upgraded Smart+ ids; whether `campaign_automation_type` is returned on every listed campaign and ad group; whether `/ad/get/` lists GMV Max campaigns' ads (their status endpoint moves to `/campaign/gmv_max/status/update/` on 2027-02-28); the Upgraded Smart+ "remaining campaign quota" rule for turning a paused campaign on (an `ENABLE` refused for it comes back as `providerRejected`); the exact `error_list` ids; the diagnosis answer shape (`suggestions` as an array of objects holding the three category lists; a single object is accepted too).

## Click capture beyond the ad APIs (stage 1 PR 8)

Plan: `out/plan/ads-stage-1-pr8-plan.md`. The owner ran no test ads ("tự đọc tài liệu tự làm đi"): every channel format below is **docs only, not checked on a real payload** (the official page is cited next to the code).

### Webchat click ids (8a)

- The widget sends the page address it loaded on (`parentUrl`). When a guest is created, or a known guest writes from a different page, `contactReferralEventService.recordWebClick` reads `gclid`, then `wbraid`, then `gbraid` (Google), `fbclid` (Meta) and `ttclid` (TikTok) from it (`readWebClickIds`, `contact-activity/web-source.ts`): at most one per network, in the transaction that records the page, inside a savepoint so a failure never fails the guest or its message.
- Each is an `ad` touch with `channel = webchat`, `clickIdType`/`clickId`, no ad, ad set or campaign id ("Ad unknown"), `sourceUrl` = the canonical page, `dedupKey = <clickIdType>:<clickId>`. A value over 200 bytes or with a control character is dropped and logged (no network documents a length).
- Only the landing page counts: a visitor who browses before chatting has no click id on the page the widget loaded on. Click ids never enter the activity dictionary (`WEB_PARAM_ALLOW_LIST`). Webchat clicks are not sent to Google conversions.
- `ContactReferralEvent.clickIdType` gains `wbraid`, `fbclid`, `ttclid`.

### Tracking links (8b)

- **Networks.** `contactActivityAdProviders` gains `zalo`, `line`, `telegram` (fixed activity reference ids 4, 5, 6; the `ContactReferralEvent` provider CHECK widened NOT VALID, validated by the next migration). They have no reporting adapter (`ADS_REPORTING_ADAPTERS` entries `null`) and are not conversion platforms.
- **`AdsTrackingLink`**: workspace, inbox (cascade), `network` (`zalo | line | telegram`), `name` (unique per workspace, ≤ 60), optional `campaignName`, `createdById` (null for an API token). At most 500 per workspace (creation serialized per workspace by a transaction advisory lock before the count). Seller data: templates do not copy it; inbox deletion cascades; a workspace purge drains `AdsCostEntry` then `AdsTrackingLink` in bounded batches (`HEAVY_WORKSPACE_TABLES`).
- **Link.** `buildInboxLink` with the ref `at_<base62 id>`: Messenger `m.me/<page>?ref=`, Instagram `ig.me/m/<username>?ref=`, WhatsApp `wa.me/<number>?text=/ref-at_…` (the inbox's display number in digits only; an inbox without one has no link) and LINE `line.me/R/oaMessage/<basic id>/?/ref-at_…` (both visible: the customer must send the text unchanged; LINE webhooks have no referral field, so `integrations/line` reads a text that is exactly `/ref-at_<base62>` (at most 11 digits, a valid bigint id) as the ref; any other text, `/ref-…` included, stays an ordinary message, and LINE stays out of `REF_CAPABLE_CHANNELS`: ref links, QR codes and polls keep the add-friend link), Telegram `t.me/<bot username>?start=at_…` (the bot username stored at connect, no longer the inbox name a member can rename; `start` takes 64 of `A-Za-z0-9_-`). Any other inbox is refused (`trackingLinkChannelUnsupported`, link-moi-2). A `telegram` link must open a Telegram inbox (Telegram Ads links only to a channel or bot on Telegram, ads.telegram.org/guidelines): any other is refused (`trackingLinkTelegramNeedsBot`). TikTok ads into messaging apps are not built (TikTok passes no id).

  **Zalo OA** (docs only: the format and its limits come from Google's partner document, not from Zalo; not checked on a real account). The link is `https://zalo.me/<OA id>?open_type=c&prefill_text=Xin%20ch%C3%A0o&dynamic_param=at_<base62 id>` (`buildInboxLink`; any other ref on a Zalo inbox keeps the plain OA link, since Zalo drops `?ref=`). The partner document names a 140 and a 100 character limit without saying which field has which. The longest ref is 14 characters, so it fits either; the greeting is capped at the stricter 100, counted in characters before URL encoding (`ADS_TRACKING_LINK_GREETING_MAX_LENGTH`; whether Zalo counts them encoded is not known, so a long greeting with many accented letters is the untested case). The `prefill_text` greeting is typed by the seller per link (`AdsTrackingLink.greeting`, nullable, filled only for a Zalo link; default "Xin chào" when none is given on create; one line, trimmed, 1-100 characters). `ads.createTrackingLink` and `ads.updateTrackingLink` take `greeting`; for an inbox of another channel it is refused with 422 `trackingLinkGreetingNeedsZalo` (as `trackingLinkTelegramNeedsBot` refuses a non-Telegram inbox for a Telegram Ads link) and the stored value stays null. The builder dialog shows the field only for a Zalo inbox, with a live preview built by the same `zaloDynamicParamLink` function the service uses (placeholders `OA_ID` and `at_CODE` until the link exists). Editing the greeting changes the link's `url`; the ref, and so the counted clicks, stay the same, but a link already pasted into an ad keeps its old text until replaced. Zalo's webhook carries no ref: the click is the user's **last** `dynamic_param`, returned by `GET /v3.0/oa/user/detail`. `integrations/zalo` `getUserProfile` returns a `dynamic_param` that starts with `at_` as `trackingLinkRef` (a Google click in the same field stays a Google click: one value, two readers). The worker reads it on the profile calls it already makes, never one per message: (1) when a contact is created (`persistNewContactGoogleClick`), and (2) for an existing contact in `lookupAndPersistGoogleClick`, which runs at most once per 5 minutes after a failure and once per 24 hours after a success, and now also runs for a workspace with a tracking link on that inbox even without Google Ads; one profile call serves both readers. `adsTrackingLinkService.recordLookedUpClick` then records the click like the other channels (`ContactReferralEvent` type `ad`, ad key `at:<id>`, attribution only, no flow, only on the link's own inbox). Because the value is the user's last one and comes back on every read, the touch is keyed `link:<id>:lookup:<contact inbox id>` and checked before it is recorded: a link is counted once per contact inbox, a repeat read logs nothing. Limits: a contact who clicks the same link again later is not counted twice, and `A -> B -> A` counts A once (the value last seen is the only one known); the click time is the time of the lookup, not of the click (Zalo gives none), so within the 24 hour window after a lookup a new click is seen only by a message after the window; the first lookup of a contact that existed before this feature may count an old link. Unverified: that Zalo Ads (or any network) lets an ad open this URL instead of the OA itself, that `dynamic_param` survives the mobile browser-to-app hand-off, how long Zalo keeps it, and whether the API lags behind the latest click.
- **Arrival.** The ref reaches `runRef` (any other ref is gated by `canAutomate`; a tracking-link ref only needs an active workspace, so a standby delivery or an SMS keyword still counts the click); `decodeRef` gives `tracking-link`; `adsTrackingLinkService.recordClick` finds the link in the conversation's workspace (another workspace's or a deleted link logs nothing) and writes an `ad` touch: `provider` = the link's network, `adId` = `at:<id>` (so `adKey` `at:<id>` in every report and the clicked-ad filter), `ref`, `source` `trackingLink`, `metadata.adTitle` = the link name, `occurredAt` = the carrying message's stored time (`runRef` job `occurredAt`), `dedupKey = link:<id>:<message id or event time>`; then the attribution recount for the touch. No flow is sent. Forwarded links count for whoever uses them, as ref links do.
- **API** (scope `ads`; builder twins under `/workspaces/{workspaceId}/ads/…`, writes need member permission `ads`, reads `ads` or `analytics`): `ads.createTrackingLink`, `ads.listTrackingLinks`, `ads.updateTrackingLink` (name, campaign name), `ads.deleteTrackingLink` (cost entries go too; counted customers stay without a name). CLI `chatbotx ads create-tracking-link` and siblings (names pinned by `COMMAND_NAME_OVERRIDES`).
- **UI.** Ads menu **Tracking → Link theo dõi** (`/ads/tracking-links`): list with a row menu (Copy link, Edit name and campaign, Enter cost, Costs, View in report, Delete with confirmation), create (link + Copy link). Network Telegram Ads lists Telegram inboxes only.

### Cost entries (8c)

- **`AdsCostEntry`**: link (cascade), `fromDate`/`toDate` (workspace days, inclusive, ≤ 366 days), `amountMinor` (bigint, the currency's smallest unit), `currency` (ISO 4217), `createdById`. `ads.createCostEntry` takes `amount` in major units (`700000`, `12.50`); `ads.listCostEntries`, `ads.deleteCostEntry`.
- **Rules.** An entry overlapping a day of another entry of the same link is refused (`costEntryOverlap`); one currency per link (`costEntryCurrencyMismatch`): two currencies are never added. The link row is locked while checking, so two concurrent entries cannot both pass.
- **Report.** `ads.getAttributedAds` lists each link of the wanted networks as an ad row (`<network>:at:<id>`) whose only network number is `spend`: the entries split evenly over their days with the remainder on the last day, summed over the report's days (700.000 đ over 7 days, one day shown: 100.000 đ). A link with no entry in the range has no `networkData` (unknown, never 0). `networkCapabilities` of these networks lists `spend` at the ad level only; `networkCoverage` is `connected` when the workspace has a link of the network. In the totals the typed spend adds to the currency's spend but not to impressions, clicks or the CPM/CTR/CPC of the networks' own rows; a currency with typed spend only has `impressions` and `clicks` null (no row has them), never 0. Above the ad level a link has no row: its customers are in the network's `Campaign unknown` row.

## Ad sync (Stage 2, inventory)

One durable copy of every ad account, campaign, ad set and ad of a workspace for Meta, Google and TikTok
(`Advertising*` tables; `packages/business/src/ads-sync`). It is derived data (never copied by templates)
and **reports do not read it yet**: they keep the snapshot and live path, and `AdsAdOwnership` stays the
reader of "which account owns this ad" (a parity check compares the two; see `docs/ads-operations.md`).

- **What is synced**: accounts (name, currency, timezone, status), then each account's campaigns, ad sets and ads
  with neutral status plus the provider's own status text. Google also reads `primary_status`, its reasons and an
  ad's policy approval; TikTok reads every status (`STATUS_ALL`) and keeps the creative ids of an Upgraded Smart+
  ad as aliases of the ad. The Google and TikTok status mapping comes from the official docs and is **docs only,
  not checked on a real account**.
- **Last synced and cadence**: Connections shows, per account, "Last synced ...", what its next pass is doing (queued,
  running, postponed until a time), why it waits (the network's request budget, the network's throttle, our budget
  store), "running late" (`delayed`), a lost access ("reconnect"), and a "Sync now" button whose cooldown comes from the
  server (it survives a reload). Per network it says when the sync does not run (switched off, no credential) and how the
  account listing went (looking, failed with why and the next try, no account found) with a "Check for ad accounts"
  button (`ads.rediscoverAdAccounts`). The list shows 5 accounts, then "Show all"; a name cut to one line has its full
  name in a tooltip. The health is read again every 5 seconds while a pass runs and every minute otherwise; a
  connection that needs a reconnect keeps its sync lines.
  How often an account syncs is chosen from each network's request budget (busy accounts hourly, others every
  3 h, 6 h or daily), never a fixed period; there is no account cap: an account the budget cannot fit waits (`waiting`). Every pass replans its account's
  cadence against the workspace's CURRENT share of the credential budget (an even split among the workspaces syncing
  through the same effective credential, counted once a minute by the scanner), so allocations shrink within one cycle as a rollout grows. Every page and retry is
  charged to the budget, a closed gate means "later" and never a failure. A refusal whose window reopens within a
  minute (TikTok's per-minute workspace allowance, its per-second gate) is waited out inside the pass, up to 10 minutes
  per pass, so an account larger than one window's allowance finishes instead of being postponed at the same request.
- **Absent is not deleted**: an object is marked `unlisted` (tombstoned) only after two complete passes at least 24 h
  apart miss it; a cut, throttled or lost-access read never tombstones. `unlisted` says "not in the latest listing":
  Meta's lists leave out archived and deleted ads, so an archived ad is never reported as `deleted`. Only a status the
  network itself sends (TikTok `*_DELETE`, Google `REMOVED`, Meta `DELETED`) reads as `deleted`.
- **Statuses** come from the networks' documented words only. TikTok: the exact `secondary_status` table (the
  `operation_status` switch alone never means active; a word we do not know is `other`). Google: `primary_status`
  (`LEARNING` serves, `PENDING` and `ENDED` are `other`), an ad's policy approval and review status
  (`AREA_OF_INTEREST_ONLY` is `withIssues`). Ad accounts: Meta `account_status` (2 and 100 `disabled`, 101 `closed`),
  Google `SUSPENDED` (`disabled`) and `CANCELED`/`CLOSED` (`closed`), TikTok advertiser `status`.
- **Not in the networks' documentation** (docs only, not checked on a real account; kept conservative): Meta's page-size cap (`limit=499`) and which field
  combinations an edge accepts with `issues_info`/`ad_review_feedback`/`campaign{}`/`adset{}`; whether Meta's default
  campaign and ad set lists leave out completed ones; the wire format of ad set `start_time`/`end_time` (a UNIX
  timestamp per the reference, ISO in its examples; both are read); Meta error keys `100/33` and `100/1487534`;
  Meta's per-hour budget (our 3,000 an hour is a product number; the documentation names 300 an hour per ad account
  for the Development tier); TikTok's default `primary_status` of `ad/get`, the descending `ad_id` paging stability,
  the quota contract of v1.3 and `advertiser/info` batch size (we send 20 ids at most); Google's quota identity (the
  Cloud project) against our per-credential counter. The cost constants (4, 4 and 5 requests per run, +10%) are
  planning numbers, not vendor costs.
- **TikTok default filters** leave some objects out of every list we read: Promote campaigns, GMV Max ads (Product
  and LIVE) and TopView ad groups are not returned by `campaign/get`, `ad/get` and `adgroup/get` with their default
  `campaign_system_origins` and `buying_types`; they are absent from the synced copy, which is `unlisted`, never `deleted`.
- **Switch**: on by default: a workspace syncs every network it resolves a credential for (its tenant owner's own one, else the platform one, as connect and reports do); `ADS_SYNC_ENABLED=false` is the emergency kill switch. No account cap: the budget planner decides which accounts get a cadence.
- **Google changes sooner**: for Google accounts a `change_status` poll (every 10 minutes while the account is active, rarer when idle) brings a changed campaign, ad group, ad or budget into the synced copy ahead of the scheduled pass; the scheduled pass stays the safety net. Meta and TikTok stay on scheduled reads (Meta has no ads webhook here, TikTok has no known change feed). `ADS_CHANGE_FEED_ENABLED=false` switches it off. Runbook: `docs/ads-operations.md`.

| Procedure | Route | Token scope | Notes |
|-----------|-------|-------------|-------|
| `ads.syncAdAccount` | `POST /v1/ads/ad-accounts/sync` (`202`) | **`adsAdmin`** | Async: returns a job. 5 minute cooldown per account (`adsSyncCooldown`, `retryAfterSeconds`; `nextAllowedSyncAt` in the health). A pass already queued is joined (its job is returned); a running one answers 409 `adsSyncInProgress` with `retryAfterSeconds`. Accepted means queued, not started. `Idempotency-Key` is handled by the shared API middleware (same key and body: same reply; another body: 422 `idempotencyKeyReused`). Refused on an expired plan (a write). |
| `ads.getSyncJob` | `GET /v1/ads/sync-jobs/{jobId}` | `ads` | `queued`, `running`, `succeeded`, `failed` (`errorCategory`), `cancelled`; kept 7 days. |
| `ads.cancelSyncJob` | `DELETE /v1/ads/sync-jobs/{jobId}` | **`adsAdmin`** | Cancels an unfinished job (a pass already reading finishes its own write). Allowed on an expired plan; 409 when finished. |
| `ads.getSyncHealth` | `GET /v1/ads/sync-health` | `ads` | Per account `lastSyncedAt`, `nextSyncAt`, `cadenceMinutes`, `health` (`ok`, `syncing`, `delayed`, `failing`, `incomplete`, `waiting`, `notSynced`), `lastErrorCategory`, `lastObjectCount` (objects the last pass that read the account saw), `pending` (a pass queued or running, or a requested job still waiting for one after a budget postponement), `passStatus`, `waitReason`, `nextAllowedSyncAt`, `lastAttemptAt`, `lastHeartbeatAt`; per network `networkStatuses` (`syncStatus` `on` / `switchedOff` / `noCredential`, and the account listing `discovery`); `nextAllowedRediscoveryAt`; `networks` (the networks that sync) and `enabled: false` when none does. At most `accountsPerNetwork` accounts per network (default 100; `accountsTruncated` per network; `ads.listSyncHealthAccounts` pages through the rest). `delayed` wins over the previous pass's failure (kept in `lastErrorCategory`): a due or requested pass has not started for 10 minutes, a running one gave no sign of life for 10 minutes, or the last success is more than two periods old. No network call, no count query (cheap to poll). |
| `ads.listSyncHealthAccounts` | `GET /v1/ads/sync-health/accounts` | `ads` | Every ad account of one `network` with the same fields as `ads.getSyncHealth`'s `accounts`, a page at a time (`limit` default 100, at most 500) in a stable order (by our id); pass `nextCursor` as `cursor` until it is null. For networks `getSyncHealth` truncates; Connections' "Show all" uses it. No network call. |
| `ads.rediscoverAdAccounts` | `POST /v1/ads/ad-accounts/rediscover` (`202`) | **`adsAdmin`** | Lists the workspace's ad accounts on every connected network again and replans the sync, queued (a worker starts it within a minute or two). 5 minute cooldown per workspace (`adsRediscoveryCooldown`, `retryAfterSeconds`); a listing already running runs once more after it ends; `adsNoConnection` (409) without an ads connection. A reconnect and a change of the chosen accounts ask for it by themselves, without cooldown. |

`ads.listReportingAdAccounts` keeps its Meta-only `data` and adds `lastSyncedAt` and `syncHealth` to each item,
plus `otherNetworks` (the synced Google and TikTok accounts). Builder twins: `features/ads/api/sync.ts`.

## Needs attention (Stage 2, alerts)

Code: `packages/business/src/ads-attention/` (rules, writers, health scanner, maintenance), repositories
`packages/database/src/repositories/ads-attention/` (gate, items), tables `AdsAttentionItem`, its outbox
`AdsAttentionEvent`, waiting changes `AdsAttentionChange` and per-account state `AdsAttentionAccount`.

- **Who writes what.** Each kind has one writer, which computes it for what it just wrote: discovery
  (`accountUnavailable` and its billing share, in the transaction that writes the accounts), the inventory run
  (`rejected`, `deliveryIssue` and its billing share, in the transaction that writes the pass, fenced by the run's
  claim) and the health scanner (`syncFailing`, `reconnect`). Nothing reads the inventory back to rebuild a picture.
- **One gate per ad account.** A transaction-scoped advisory lock on `(workspace, network, account key)` is taken
  before any row lock by every writer of the account: inventory claim, write and settle, the sync scheduler (without
  waiting: a busy account is picked next scan), manual requests and cancels, discovery (in claim-fenced transactions
  of at most 200 accounts, sorted gates; the completion bookkeeping is written last), account deletion (without
  waiting; every slice rechecks under the gate and the row lock that the account is still deleted past its
  retention), report-usage stamps (oldest stamp first, 200 per batch, without waiting: a busy account is skipped and
  the Redis debounce window is released so the next read stamps it), the health scanner (without waiting) and the
  live payment observation (without waiting). It works when the account row
  does not exist yet or any more. Lock order: discovery rows, the workspace purge fence, gates, account rows,
  `AdsAttentionAccount`, `AdsAttentionChange`, `AdsAttentionItem`, `AdsAttentionEvent`.
- **Workspace purge.** Every gate is taken after the workspace's purge fence
  (`workspaceRepository.lockWorkspaceForChildWrite`) and reports whether the purge started; a writer then writes no
  attention row (an insert after the purge drained these tables would refill them; updates and deletes of existing rows
  need no fence): the sync paths keep writing their sync state but mark nothing due, the change drain applies nothing,
  the health check of such an account is `skipped` (and the due scan does not pick it), the live payment observation
  writes nothing, and an account's deletion leaves it to the purge.
- **Order is a revision, never a clock.** Every item write takes a revision from the account's counter
  (`AdsAttentionAccount.revision`) under the gate; events carry it (`itemRevision`). `lastObservedAt` is metadata.
- **Item.** One row per `(workspace, network, ad account, subject, kind)`; `subjectKey` is `account` or
  `<level>:<key>` (`campaign`, `adSet`, `ad`). `episodeId` changes when a resolved item opens again; every real
  transition writes one outbox row in the same transaction (a retry adds none). The outbox row keeps the support
  evidence of the transition: `reasonCode` (the opening's reason; a resolution keeps the reason it ends) and `source`
  (`discovery`, `inventory`, `healthScanner`, `liveCheck`, `deletion`).
- **Verdicts are tri-state** (`failing`, `healthy`, `unknown`). Only `healthy` resolves; a value the rules do not know (a
  new Meta status, Google `UNKNOWN`/`UNSPECIFIED`, a missing value) is `unknown` and leaves the item as it is.
- **Inventory pass.** A stored object is judged by the rules; an object the pass tombstoned (two complete misses 24 h
  apart) is confirmed absent, so healthy; an object the pass read but could not store (unknown parent) or did not see
  gives no verdict. An object the pass listed but could not store is never marked missed or tombstoned and loses an
  earlier miss mark (it was observed; a storage gap is no evidence of absence). A cut pass may open problems but never resolves one by absence. The pass writes only changes to
  `AdsAttentionChange` (a new or different failure; a healthy verdict for an open item or one with a change waiting);
  the run applies them after its settlement in transactions of 200, oldest revision first; what a dead run leaves is
  applied by the health scanner (the pass marks the account due 2 minutes later).
- **Billing** has two shares on `AdsAttentionAccount`, each written only by its writer: the item is failing when either
  fails, healthy only when both are healthy, else unchanged. Discovery's share is the account status; the inventory's
  is read from the stored live ads after the pass is written: failing while one waits for billing (also one the pass
  no longer listed but that is not tombstoned yet: it keeps its evidence until confirmed absent or seen clear), healthy
  only from a complete pass with every listed ad stored and every live ad of a known clear status, else unknown. The
  two checks are probes of partial indexes (`AdvertisingAd_meta_billing_hold_idx`, `_unknown_idx`, defined from
  `AD_BILLING_STATUSES` with the same condition text as the query), so the healthy answer reads no ad row; the
  attention part of the pass runs under a 10 s statement timeout.
- **Health scanner** (`adsAttentionScan`, every 2 minutes, 90 s budget): no cursor. Every sync-state change that can
  alter sync health (a pass queued or claimed, a stalled run requeued, a settlement, a cancel, a retire) and every discovery write
  (access, lifecycle, plan) marks the account due (`AdsAttentionAccount.healthCheckDueAt`) in its own transaction; the
  scanner takes due accounts oldest first, rechecks the due time under the gate, and stores the next deadline it found
  (a heartbeat, a queue, a schedule; a minute when changes still wait, rechecked under that gate). A busy gate or a
  failed check is retried a minute later, through a deferral that skips a locked row; every scanner, deferral and
  drain transaction runs under a 5 s statement, 2 s lock and 5-10 s `transaction_timeout` (the hard stop); a drain
  transaction also stops taking changes after 2 s and commits the prefix it applied (the normal end). No backfill: an
  existing account gets its row and due mark from its next sync or discovery write (discovery touches every account
  at least every 6 hours), a failing one its evidence from its next failed pass, a queued one its `queuedSince` when
  its lost job is redriven (10 minutes).
  - `syncFailing`: a run without heartbeat for 15 minutes, work queued more than 30 minutes (`queuedSince`, kept across
    redrives of a lost job), failure evidence (`failingSince` / `failureReasonCode`: a failed pass `transient`,
    `permission`, `invalidRequest`, `unknown`, or `stalled`, written by the scheduler before it requeues the run, so the
    requeue or a later throttle never erases it), or an idle account past its schedule by max(1 h, 2 cadences). It
    resolves only on genuine recovery: no evidence left and a pass read the account after the item's last write, by
    revision (`AdsAttentionAccount.lastReadRevision`, taken under the gate when the pass settles), never by clocks; a
    queue or a claim alone keeps it. Unknown without a sync state or while the network's sync is off; an
    account that is not active (not selected, access lost) is not failing.
  - `reconnect`: no active access path left and one was lost needing a reconnect (discovery records it on the path) or
    the last pass said so; or every active path's connection is stored as needing a reconnect, read under the gate
    with no network call (`authorization-state.ts`, one reader per authorization kind: Meta's Ads-wide and
    Click-to-Message connections by their row status and stored token, the same rule Connections shows; Google
    `needs_reauth`; TikTok unknown, its token never expires and has no state). An unknown state, or an account with more
    than 20 active paths, never opens it. Resolved once no rule says so. Needs no sync state. A connection that expires
    later makes its expiry the next check. A connection that turns unusable or usable again marks the accounts it
    reaches due right after its own write (`health-due.ts`: Meta `markInvalidIfUnchanged` and reconnects of the Ads-wide
    and Click-to-Message connections; a Google Ads `Connection` changing between active and not active through the
    connection engine), in pages of 200 under the purge fence, so `reconnect` opens or resolves at the next scan
    (about 2 minutes) with no sync or discovery running. TikTok has no stored invalid state (only the sync's evidence).
    TikTok's Connections status reads `reconnectRequired` from the same access evidence, so the two never disagree.
- **Deletion.** An account's bounded deletion (`deleteAccountSlice`) drains its waiting changes first, then resolves
  its open items (with outbox rows, `source: deletion`), under its gate, before the account row goes; the counter row
  stays, so the same key created again starts clean with increasing revisions. While the switch is off the attention
  state is not drained: the account's inventory rows still go, its row waits (not counted as maintenance backlog).
- **`paymentBlocker`** (account) comes only from a live read of a Meta ad account (the one the ad wizard, the ad create
  path and `ads.checkAdAccount` make, on a cache miss or a forced refresh; `getCachedMessagingAdAccountDetails`):
  opened when the payment method is confirmed missing (the user may advertise, `user_tasks` ADVERTISE or MANAGE, and
  Meta sent no `funding_source`: owner decision 12, the `noPaymentMethod` rule), resolved when it is confirmed present,
  never touched when unknown (no `user_tasks`, or a report-only user Meta hides the field from). Written best effort
  in one short transaction under the fence and the gate (a busy gate skips it until the next live read), only for an
  account the inventory holds.
- **Rules** (`classification.ts`, one entry per network):

| Kind | Meta | Google | TikTok |
|---|---|---|---|
| `accountUnavailable` | `account_status` 2, 7, 100, 101 (healthy: 1, 3, 8, 9) | customer `SUSPENDED`, `CANCELED`, `CLOSED` (healthy: `ENABLED`) | off |
| `billingWarning` (account only) | discovery: `account_status` 3, 8, 9 (healthy: 1); inventory: an ad `PENDING_BILLING_INFO` (healthy: a complete pass where every ad was stored with a known status and none waits) | none (no documented signal: always unknown) | off |
| `rejected` (ad) | `DISAPPROVED` | `approval_status` `DISAPPROVED` (healthy: `APPROVED`, `APPROVED_LIMITED`, `AREA_OF_INTEREST_ONLY`) | off |
| `deliveryIssue` | any object `WITH_ISSUES` (reason: first `issues_info` code) | campaign `primary_status` `NOT_ELIGIBLE`, `MISCONFIGURED` (reason: first `primary_status_reasons`; `LIMITED` serves) | off |

  TikTok rules are written down but off until seen on a real payload. Google rules are docs only, not checked on a real
  account.
- **Not checked / not built** (the inventory does not read them): Meta `disable_reason`, `spend_cap`, `funding_source`
  in the sync (`paymentBlocker` comes only from live account reads); Google payment signal; TikTok advertiser status,
  balance and review fields in live payloads.
- **Maintenance** (inside the hourly `adsSyncMaintenance`, own step), each step with its own budget: deletes resolved
  items 30 days after `resolvedAt` and dispatched outbox rows 7 days after `dispatchedAt` (an undispatched row is never
  deleted). No gate: a writer that finds a resolved row gone opens a new episode, the same as reopening it.
- **Switch**: `ADS_ATTENTION_ENABLED` (default **on**, nothing to configure; read with `parseEnvBool`, so it also reads
  right when env validation is skipped) is an emergency off switch: the writers, the live payment observation and the
  health scanner stop opening and resolving items, the inventory run and the scanner apply no waiting change (they
  wait as they are), and account deletion keeps the attention state (and the account row); retention keeps running.
  Changes an inventory pass saw while it was off are not recorded; the next pass after it is on again records them.

### Needs attention webhooks (`adsAttention` condition)

A webhook with an `adsAttention` condition receives `attention_opened`, `attention_resolved` and storm
`attention_summary` events (contract, payloads and storm rules: `docs/outbound-webhooks.md`, "Ads attention events";
runbook: `docs/ads-operations.md`, "Needs attention webhooks"). Code: `packages/business/src/ads-attention/
{webhook-dispatch.ts,webhook-payload.ts}`, `packages/business/src/webhook/{ads-attention-condition.ts,
ads-attention-summary.ts}`, repository `repositories/ads-attention/webhook-repository.ts`, tables
`AdsAttentionWebhookSummary` / `AdsAttentionWebhookSummaryMember` (purged before the outbox).

- **Hand-off.** The outbox row is the unit: one transaction locks it (`FOR UPDATE SKIP LOCKED`, the lock is the lease),
  routes it to each subscribed webhook, records the deliveries with the shared `recordWebhookDeliveries`, and sets
  `dispatchedAt`/`dispatchOutcome`; a crash commits none of it. No per-recipient ledger is needed, and the recorder's
  1-day dedupe window is never relied on. Lock order: Workspace purge fence (KEY SHARE) -> outbox row -> window rows (by
  webhook id) -> member insert -> `WebhookDelivery`. The dispatcher never takes the account gate: it reads no item or
  account row; the parent snapshot (`suppressedByEpisodeId`) is written by the producer under the gate.
- **Recipients.** Frozen on the outbox row in the producer's transaction (`recipientWebhookIds`): the webhooks whose
  active, not disabled `adsAttention` condition selects the transition then, matched in one SQL statement (the one
  matching rule). The dispatcher hands off to that set only, skipping webhooks since deleted, turned off or disabled;
  condition edits never change who receives a written transition.
- **Parents.** A child (`<level>:<key>`) `rejected`/`deliveryIssue` opening written while the account has an open
  `accountUnavailable` or `reconnect` item stores that item's episode; webhooks get it in the summary (`reason`
  `parent`), matching what `ads.listAttention` hides. A parent's own resolution is sent as itself; children are never
  resolved or reopened for it.
- **Windows.** Per webhook and ad account, 5-minute windows aligned on the database clock at hand-off: 20 openings go
  alone, the rest join the window's summary; a resolution follows its opening (summarized opening -> summary). A
  resolution waits until its opening is handed off. A window is sealed after its end in one transaction (payload kept,
  one `attention_summary` delivery); a hand-off that finds its window sealed retries in the next one.

### Needs attention API (`ads.listAttention`, `ads.checkAdAccount`)

| Procedure | Route | Token scope | Notes |
|-----------|-------|-------------|-------|
| `ads.listAttention` | `GET /v1/ads/attention` | `ads` | Open items, newest first (`openedAt`, then id), keyset `cursor` (versioned, opaque; a forged one is 400 `invalidCursor`), `limit` 1-200 (default 50). Filters `network`, `adAccountId`, `kind`. Each item: `id`, `kind`, `network`, `adAccountId`, `adAccountName`, `subject {level: account\|campaign\|adSet\|ad, key, name}` (names from the synced copy, null when not stored), `reasonCode` (a code, never a message), `openedAt`, `episodeId`, `fixUrl` (null, see below). No network call. |
| `ads.checkAdAccount` | `GET /v1/ads/ad-accounts/check` | `ads` | `{network, adAccountId, ready: true\|false\|null, checkedBy: liveRead\|storedState, accountStatus, connection, blockers: [{reason, fixUrl}]}`. Errors: 404 `adAccountNotSynced` (Google, TikTok: not in the synced copy), 409 `adAccountNoConnection` (Meta: every channel connection's list was read in full and none lists the account), 503 `adAccountListUnavailable` (Meta: a channel list failed or was cut short now; retry), 400 `adAccountConnectionIncomplete` (`channel` without `integrationId` or the reverse), 400 `invalidAdAccountId` (Meta `act_<digits>`, Google/TikTok digits), plus the Meta read's `messagingAdsReconnectRequired` / `invalidRequest`. |

Builder twins: `features/ads/api/attention.ts` (same `adsAttentionService` calls; members with Ads read access). Code:
`packages/business/src/ads-attention/{list.ts,account-check.ts,schema.ts,errors.ts}`, query
`repositories/ads-attention/read-repository.ts`.

- **Who sees what** (decided in `list.ts`, applied in SQL so pages keep their size): an `active` account shows every
  kind; an `accessLost` account shows only `reconnect` (reconnecting is the fix; its other items describe a state we no
  longer read); `notSelected` and `deleted` accounts, and items whose account row is missing or tombstoned, show nothing.
  An open account-level `accountUnavailable` or `reconnect` hides every campaign, ad set and ad item of the same account
  (stored, shown again once it resolves). Account-level items are never hidden by each other.
- **Bounded.** The page is chosen from `AdsAttentionItem` alone in the order of `AdsAttentionItem_workspaceId_open_idx`
  (the ORDER BY is `DESC NULLS LAST` like the index); visibility and suppression are hashed subplans built once per query
  from the workspace's accounts (`AdvertisingAccount_account_key`) and its open account-level items
  (`AdsAttentionItem_subject_kind_key`), so the scan stops at the page limit; names are joined to the page rows only, on
  unique keys. EXPLAIN ANALYZE (100k open items, 2 workspaces × 20 accounts, 2,500 suppressed): first page and a cursor
  page each read 51 index rows, 0.6-2 ms. Hidden rows in front of a page are walked through (bounded by the workspace's
  open items).
- **Account check, per network.** Meta is read live through a channel connection (the one passed, else the first whose
  own account list names the account; the workspace-wide Ads connection is never used, ads are created through a channel
  connection) with the ad creation wizard's account-details cache (5 minutes stale, `refresh` reads now; a read-only
  token's `refresh` is ignored) and judged by `adAccountBlockerOf` with that user's `user_tasks`, the same functions the
  wizard (`adsCampaignAPI.getAdAccountDetails`, `ads.getCampaignAdAccountDetails`) and the create path
  (`assertAdAccountReady`) use. Google and TikTok are judged from the synced copy only: `accessLost` blocks; Google
  `SUSPENDED`, `CANCELED`, `CLOSED` is `unavailable` (the attention rules' account availability); TikTok's rules are off;
  anything else is `ready: null`, because we read no payment or permission signal for them.
- **Fix links: not checked.** `fixUrl` is null everywhere: no network documents a deep-link address for these fixes
  (searched the Meta developer docs 2026-12-26: Ads Manager and the billing hub per account have no documented URL shape;
  Google Ads and TikTok Ads Manager UI links are not documented either). The builder's existing billing button keeps its
  generic `business.facebook.com/billing_hub` link (not a per-account link).

### Reports read the stored days (Stage 2, PR 3)

Meta's ad performance report, the attributed ads at the ad level and the Overview chart read our stored daily copy of the network's numbers (`AdvertisingInsightDaily`, filled by the insights sync) when it covers every day of the range for the account, and read Meta as before otherwise (see `docs/ads-operations.md`). Spend, impressions, clicks, conversations started, leads, purchases and comments are the sums of the stored days; reach and frequency cannot be added up from days, so they are read from Meta for the whole range (one shared, cached read) and are null with a notice when that read fails, while the stored numbers stay. Every answer carries `insights`: `coverage` (`complete`, `partial`, `none`), `delivery.source` and `delivery.dataAsOf` ("Updated at"), `isDelayed` (the copy is late) and, for the ad report, `reach.source`. The page shows "Updated at HH:mm" and a notice when the numbers are late. Campaign and ad set rows (Meta's own level numbers), Google and TikTok, and the Time tab (our own conversation facts) are unchanged.

## Known limits (Beta)

- **WhatsApp broadcast row action** is keyed on the page's channel filter: report rows carry no
  destination channel, so the action only appears when the page is filtered to WhatsApp.
- **Limited access** (a source that lacks permission on the account) shows the "Ad account not found"
  copy, not a dedicated message.
- **Ads with conversations that are not in the report's rows** (an agency's account, an account left out,
  another currency, or an archived or deleted ad with no delivery in the range) are not dropped: their
  conversations are counted without restricting the funnel to the report's ads and returned as `otherAds`
  (the sum and the 500 ads with the most conversations). They have no spend here, so they are in no row,
  total or cost per conversation; the daily chart draws them as their own line. The counts reuse today's funnel semantics
  (`firstInteractionAt`, which outbound-first threads also set). The funnel from session facts replaces this later.
- **No async report jobs**: more than 10,000 ads (`tooManyAds`) or more data than Meta returns in one
  read (`tooMuchData`) has no workaround except a shorter range (for `tooMuchData`) or one ad account (for `tooManyAds` over All ad accounts). The Archived status shows archived ads
  with activity in the range, not every archived ad of the account.
- **Requests that start together** before the first Meta throttle answer can each call Meta once.
- **Not built**: audiences and rules (their menu items say "Soon" and open a placeholder page), creative upload, preview, editing and tests (Creatives is read-only), Google conversions and conversation counts per campaign, billing or entitlements for Ads.
- **Machine translations**: the new keys (`ads.nav.*`, `facebookAds.connectError.*`,
  `fields.tokenScopes.adsAdmin`, `fields.permissions.ads*`, ...) are hand-written only in `en` and `vi`;
  the 19 other locales are machine-written and need a native check.
- Not verifiable without a connected Meta ads account: the real-data states (CTR and totals against
  Ads Manager, the delete dialog with a real ad, the Ads-wide disconnect dialog).

## Deploy notes

- **Report snapshot index scoring** (ad performance and Google campaign reports): index entries are now scored by their own `expiresAt` instead of `builtAt`, so the entries written before the deploy are dropped once and each cached report is rebuilt once on its next read. No data is lost.
- **Migrations**, applied in this order and before the builder (the Ads connect, the disconnect guard
  and every reseller-tenant read use the columns; rolling back the code leaves them unused):
  1. `*_ads_beta_columns`: nullable columns without a default (metadata-only, every statement
     `IF NOT EXISTS`): `ConnectSession.requestContext`, `Tenant.hiddenFeatures` and `facebookUserId` on
     `IntegrationFacebookAds` and `MessagingAdsConnection`;
  2. `*_ads_beta_indexes`: the indexes built `CONCURRENTLY` (outside a transaction, every statement
     re-runnable). The grant check reads the partial `facebookUserId` index of each table and the
     expression index on the Messenger integration's user; there is no other index for it.

  After the indexes run the worker-package backfill
  `pnpm --filter worker backfill:meta-ads-facebook-user-id` (re-runnable; see "Deploy" under the revoke
  section above).
- **Attribution tables**: one migration (`*_ads_attribution_tables`) creates two empty tables and four enum types.
- **Order facts**: no migration. The first order recount job after the deploy records `ordersCountedSince`, so a report asked before that has `orderCoverage.countedSince: null` and null order numbers; orders created before it are never counted. Deploy the builder and the worker together (the builder queues the `order` and `contactOrders` jobs the worker handles; a worker that predates them throws on an unknown job type, so deploy the worker first or together).
- **Conversation and phone facts**: migration `*_ads_attribution_touch_index` builds `ContactReferralEvent_attribution_touch_idx` with `CREATE INDEX CONCURRENTLY` (an unwrapped file; re-runnable, it drops an invalid leftover first). Apply it before the worker runs, so the touch lookup is indexed. Deploy the worker and builder together (the builder's webchat action sets the new event fields). `ADS_ATTRIBUTION_FACTS_ENABLED=false` turns the facts off without a deploy. No migration is needed for the report, the settings or the retention; the counted-since marker is written by the first worker job after the deploy, so a report asked before that has `countedSince: null` and all numbers null. Retention starts deleting on its first daily run.
- **Behaviour changes on deploy**: Meta Ads OAuth links started before the deploy show "link expired";
  stored Ads rows are never rewritten (their `auth.version` is ignored); the Ads dashboard URLs
  redirect (bookmarks keep working); a member row without `ads` reads as off (there is no read-time default from `analytics`), so give
  `ads` to the members who should manage ads; super admins are unaffected and members with `analytics`
  keep the reports.
- **Meta app permissions**: `ads_read` and `ads_management` are the permissions the section uses, plus
  the Page permissions of `FACEBOOK_ADS_SCOPES`. Requesting or renewing App Review permissions is the
  owner's task, not part of the deploy; the section keeps `ads_read` usage visible for renewals.
- **Graph version**: the Ads code moves to `v27.0`. Before this change the code still used the
  removed root `?ids=` read on an older version, so Click-to-Message status reads may have been failing
  in production; verify them after the deploy.
- Reporting itself needs no worker job (all reads happen in the builder request); the worker package is
  only used for the one-off `facebookUserId` backfill above.

**Generic connections API.** The private `connections` procedures refuse create and reconnect for the
`facebookAds` provider outright (it connects only through the Ads section's own connect session); rename,
refresh and disconnect require `ads` for it (`assertCanChangeProvider` in `connections/api/private.ts`), and its disconnect
goes through the registry's `facebookAds` teardown hook (`packages/connections/src/facebook-ads-teardown.ts`).
The public token path shares it: public and private disconnect release `ads_management` / `ads_read`
only when no other holder needs them, and a failed release never fails the disconnect.
- **Report index**: migration `20261224003648_ads_attribution_fact_report_index` builds `AdvertisingAttributionFact_report_idx` (covering) next to the kept `outcome_idx`. Apply it before the new Ads page is served.
- **Rename, budget and spend cap (Meta; TikTok budget only, see "TikTok budget and copy" below; Stage 3 PR 8-10, 12).** `ads.previewChange` then `ads.updateEntity` (`change.kind` `rename`, `budget`, `spendCap`, `removeSpendCap`), one object per call, through the same durable pipeline as the status switch (claim before send, intent row before the one send, read-back, history in `ads.listChanges`, recovery by reading back). History fields: `name`, `dailyBudget`, `lifetimeBudget`, `spendCap` (a budget names its kind, so a recovered daily 60 is never a lifetime 60); a spend cap reads `none` when absent. Amounts are decimal text in major units of the ad account currency, exact (bigint), with the currency's own decimals (Meta's offsets: VND, JPY, ... 0; others 2); more decimals is `invalidAmount`, never rounded. A budget is changed where Meta holds it (campaign budget -> campaign, else the ad set; the kind never switches); `spend_cap` is campaign-only and `removeSpendCap` sends Meta's removal value 922337203685478. A budget or spend cap needs the preview token (one use, 10 minutes, bound to workspace, actor and input) and `expected` (what the preview showed); the object is read live again with its 30-second slot held and judged again, so a token never carries a verdict. Order of refusals: not applicable, `invalidAmount`, `stale`, unchanged, `belowSpendFloor`, `aboveMaximum`/`maximumUnverifiable`, `confirmSpendRequired`.
- **Spend guard rails (rule 12).** `AdsSettings.spendWarningRatio` (default 2) and `spendMaximums` (currency -> largest DAILY budget; none by default), read with `ads.getSpendGuardRails`, written by a workspace superAdmin (builder) or an `adsAdmin` token (`ads.setSpendGuardRails`, audited). A warning is a raise above ratio x the value now OR x the value 24 hours ago (the oldest sent change of the object in our own history, so ten small raises are caught; changes made in Meta's own tool are not in it); removing a cap always warns. A warning needs a typed confirmation in the builder (`confirmSpend: true` for an agent). The enforced maximum cannot be confirmed past. It applies to budget changes made through `ads.previewChange` / `ads.updateEntity` AND to turning ads on (the activation service, below); creating an ad in the ad wizards is paused and is not limited, its budget is judged when it is turned on (the wizard's publish), and marketing-message budgets are still not checked (follow-up); a lifetime budget is compared as (new total - spent) / days left, and with no known end it is `maximumUnverifiable` while a maximum is set.
- **Meta facts used (v27.0 reference, checked 2026-12-27).** Name: `POST /{id}` `name` (campaign and ad stated; ad set implied). Budget: on the campaign or the ad sets, "not both". Lowering an ad set's budget needs the new value at least 10% above what is already spent (we apply it to lifetime budgets, where spent = budget - `budget_remaining`; for a daily budget Meta's refusal stands). `spend_cap`: integer minor units, minimum USD 100 or the local equivalent (not computed here: Meta refuses less, `providerRejected`), 922337203685478 removes it. NOT found in the docs: a limit of 4 budget changes per hour per ad set; it is not enforced here and Meta's own refusal maps to `throttled` / `tooSoon`.
- **Not built (rename/budget part).** Google rename (campaign and ad group names look mutable but were not verified live; an ad's name is immutable), TikTok rename (the campaign update page does not say whether it is partial; the ad group update is full replacement), bulk edits, schedule, switching daily and lifetime. A read-back that fails after a send leaves the row `unknown` (`readBackFailed`), as the status switch does; only a crash before the answer is recovered by the job.
- **Schedule and bid (Meta only; Stage 3 PR 13/14).** `change.kind` `schedule` (`edge` `start` or `end`, `at` ISO-8601 with offset) and `bid` (`amount`), ad sets only, same pipeline, preview token and `expected` required. Meta facts (Ad Set reference v27.0, 2026-12-27): `end_time` is updated with an ISO-8601 time; `end_time=0` (ongoing) is documented for creation only, so an end is never removed; the reference says nothing about changing `start_time` of a started ad set, so we refuse it ourselves (`alreadyStarted`, the conservative reading, docs silent) and refuse times in the past (`scheduleInPast`) or an end not after the start (`scheduleOrder`). One edge per call: Meta takes the next change of the ad set after 30 seconds, so moving both edges is two Check/Apply rounds (a second call inside the window answers `tooSoon` and its preview must be taken again). Times are stored and answered as UTC text to the second (`2026-12-30T03:00:00Z`; history fields `startTime`, `endTime`, `none` = no end); the builder picks in the browser's time zone and says the ad account's. A lifetime budget over a shorter run is a higher daily rate, so the enforced maximum is judged again with the proposed run (preview and pre-send recheck). `bid_amount` is the bid cap or target cost in minor units, "updating this value will overwrite the previous ad level bid" (the reference does not say whether that reaches child ads' own bids: not verifiable without a live account, a follow-up); it is changed only when the ad set already has one and the effective strategy (the ad set's, else its campaign's with campaign budget optimization) is `LOWEST_COST_WITH_BID_CAP` or `COST_CAP`, else `bidNotApplicable`; the strategy is never switched and the builder offers the control only when the row's own strategy shows it. A raise above the warning ratio of the bid now or 24 hours ago needs the typed confirmation like a budget; no daily maximum applies to a bid. Google and TikTok schedule/bid are not built (TikTok hidden until the read-modify-write test, Google waits for Basic access).
- **Delete (Meta only; Stage 3 PR 18).** `ads.previewDeleteEntity` (`GET /v1/ads/entities/delete-preview`) then `ads.deleteEntity` (`DELETE /v1/ads/entities/{id}` with `network`, `level` and `previewToken` in the body, builder twin `DELETE /workspaces/{id}/ads/entities`), one campaign, ad set or ad per call, through the same durable pipeline (claim before send, intent row before the one send, history field `delete`, audit entry, recovery by reading back, `Idempotency-Key`). The preview reads the object live (its name, which a person types to confirm) and returns `childCounts` (ad sets and ads our last sync saw under it; Meta deletes EVERYTHING under a campaign or an ad set, including what was added after that sync, so the counts can be too low: the builder always says everything inside goes) and a `previewToken` (10 minutes, one use, bound to workspace, actor and object; a missing, used, expired or other object's token is `previewRequired` and nothing is claimed or sent). Who: builder `superAdmin`, API token scope `adsAdmin` (full token); the delete is an HTTP DELETE and the preview a GET, so both stay open on a workspace whose plan has expired (invariant 14). Meta: `DELETE /<id>` answers `{"success": true}` (Ad Campaign Group, Ad Set and Ad references, "Deleting"; there is no restore through the API). The row becomes `deleted` only from that confirmed answer, written through the fenced inventory writer (`status deleted`, `DELETED`); a send whose answer was lost is read back once and is `unverified` (never a second DELETE): gone from a complete list = the history row is `applied` with `code unattributed`, still there or unreadable = `unknown`; the recovery job only reads, and only the account the delete was sent to (`adAccountId` narrows the live read: one the workspace no longer reaches is `inventoryUnavailable`, never `notFound`). A body Meta sent with a success status that cannot be read stays unknown, never a refusal. In the builder a dialog makes one idempotency key when it opens and sends it with the delete and the duplicate, so pressing again after a lost answer replays the first call. Children are not rewritten: the account refresh that follows a delete tombstones them. Google (`REMOVED`) and TikTok (`DELETE`) are NOT built (they need their own mutate code and a live test): they answer `notSupported`.
- **Bulk edit (Meta only; Stage 3 PR 15).** `ads.previewBulkChange` (`POST /v1/ads/entities/bulk-preview`) then `ads.bulkUpdateEntities` (`PATCH /v1/ads/entities/bulk`; builder `ads` permission, token scope `ads`, full-access token; the Campaigns report's bulk bar has an Edit button that opens the dialog). Up to 50 ids of one network and level. Operations: `rename` (`template`, `{name}` is the name now), `findReplace` (exact, case sensitive), `setBudget` (the same amount for all, each budget keeps its kind), `changeBudgetPercent` (-90 to 1000, two decimals, rounded half up to the currency's smallest unit; a result of zero is `invalidTarget`), `shiftSchedule` (`edge`, signed `days` and `hours` from each ad set's own time). Turning on or off in bulk stays `ads.updateEntityStatus` (already 50 ids, its whole-call activation guard unchanged). The preview reads every object live (4 at a time), derives the explicit change per row from what it holds, and judges it with the single change's rules (`evaluateChange`: stale, floor, warnings, maximum, budget on the campaign / ad sets, schedule order). It returns per row `current`, `target`, `warnings`, `refused`; `applicable` (the rows to apply, exactly the shape of the apply call's `rows`: `{id, change, expected}`) and ONE `previewToken` bound to the workspace, the caller and exactly those rows (and, per row, the field the preview settled, so a daily 50 never becomes a lifetime 50). It counts as ONE write call of the workspace's 20 a minute. The apply ALWAYS needs the token (a rename too: bulk is always previewed).
  The apply is ONE `AdsChangeRequest` (procedure `ads.bulkUpdateEntities`, payload `{network, level, rows}`) with one `AdsChange` row per input row (`rowIndex` = its index). Order: stored answer of the key (before admission), write admission (once per call), the durable claim, THEN the token is spent (so a retry that lost the race to its twin is answered `idempotencyKeyConflict` or by the stored answer, never by a refused token), then the rows ONE AFTER ANOTHER in input order, each through the single change's pipeline (`sendEntityRow`, shared with `ads.updateEntity`): live read, stale and guard-rail decision, a raise counted in the 24-hour ledger under the spend lock BEFORE its send (so later rows meet the total of earlier ones), the intent row, one send under the object's 30-second slot, read-back, outcome row, audit. Rows never roll back and one row failing never stops the others; an unexpected exception in a row keeps whatever row was stored for it (an intent stays `unknown` for recovery) or stores a definite refusal when nothing was stored. After the rows: the inventory read-backs (per row) and ONE per-account refresh. Rows run sequentially on purpose (Meta points, the object slot, the ledger); a Meta list read per row makes a 50-row call slow (minutes): do not repeat it, read `ads.listChanges` (each row is recorded as it settles) or retry with the SAME `Idempotency-Key` (replay or 409, never a second send).
  Guard semantics: raises are judged per row (existing `checkRaise` / `countRaise`), the whole-call refusal exists only for turning on. `confirmSpend` is one flag for the call and lifts `confirmSpendRequired` on every row with a warning, never `aboveMaximum`. The preview judges each row alone; the apply's ledger judges the rows together, so a later row can be `aboveMaximum` although its preview was fine. There is no cumulative confirmation requirement across rows (follow-up).
  De-duplication (rule 7): the resource of a row is the object that holds the value plus the kind of value. On Meta that is the object itself (an ad set under a campaign budget is `budgetOnCampaign`, so a shared campaign budget is edited once, through the campaign row). Two rows of one call that write the same resource are `conflictingTargets`: different changes, none is sent; equal changes, only the first. Another field of the same object in the same call is Meta's own `tooSoon` (one change per object every 30 seconds). Google and TikTok budgets will name their shared resource in the same function when those writers exist.
  Replay and recovery: the same key with the same rows answers with the stored results, another body is 422 `idempotencyKeyReused`, a call still running 409 `idempotencyKeyConflict`; the public route and the preview are exempt from the outer idempotency cache (own durable ledger). A call lost mid-way is taken by the recovery job (`recoverBulkRequest`) after 10 minutes: it reads every pending row back through `readEntityLive` (applied as `recovered` -> `unverified` in the answer, anything else `unknown`) and NEVER sends; a row with no history row was never sent and is answered `providerUnavailable`. A request the recovery job ever took (`attempts` > 0) can no longer store an intent row, so a late original call cannot send the rows recovery already declared unsent. The builder dialog (bulk bar, Edit; Meta rows only, the others are counted as left out) makes ONE key per preview, cannot be closed while Apply runs, and shows each row's answer (`unverified` is counted apart from `rejected`: look in Ads Manager, do not repeat). The guard rails are read again for every row. If the stored rows cannot be read at the end, the answer is what the call itself saw. Error codes added: `conflictingTargets`, `invalidTarget`. Follow-ups (not built): the batch is sequential and a Meta list read is made per row several times (batch the reads per account); the 24-hour ledger's double count when the writer decides twice (a definite refusal after the second decision keeps the money counted for 24 hours: exists for a single change too); MCP sends no `Idempotency-Key` and waits 30 seconds.
- **Duplicate (Meta only; Stage 3 PR 16).** `ads.duplicateEntity` (`POST /v1/ads/entities/duplicate`; builder `ads` permission, token scope `ads`): `POST /<id>/copies` for a campaign, ad set or ad. The copy is ALWAYS `status_option=PAUSED` (a constant, asserted by a test on the sent body), so it cannot start spending and needs no spend guard; turning it on is `ads.updateEntityStatus` and goes through the activation guard. The copy's own name gets the suffix ` - Copy` (`rename_strategy ONLY_TOP_LEVEL_RENAME`; children keep their names); Meta's default would add a localised "- Copy" of the account's locale. `deepCopy` (campaign and ad set only) is limited to the synchronous case: Meta allows 3 child ads in a synchronous call and 51 asynchronously (Ad Campaign Group `copies` and Ad Campaign `copies` references, checked 2026-12-27: https://developers.facebook.com/docs/marketing-api/reference/ad-campaign-group/copies/ and https://developers.facebook.com/docs/marketing-api/reference/ad-campaign/copies/); the asynchronous call (`asyncbatch`) is not built, so more than 3 ads in our synced copy is `deepCopyTooLarge` and nothing is sent. An ad copy takes no `deep_copy` (Ad `copies` reference: `adset_id`, `creative_parameters`, `rename_options`, `status_option`; answer `copied_ad_id`). Create-type: sent once under the object's 30 s slot and NEVER retried, not even by recovery. A send whose answer was lost, or an answer without the copy's id, is `unverified` (history `unknown`): no read can tell a copy of ours from another, so the answer says to check Ads Manager for a copy. History field `duplicate` (target the source id, observed the copy's id). Google has no copy call (D7); TikTok copies a campaign as an asynchronous task ("TikTok budget and copy" below).
- **Hiding network advice (Stage 3 PR 5).** `ads.dismissAdvice`, `ads.restoreAdvice` (`POST /v1/ads/advice/dismiss|restore`, token scope `ads`, builder permission `ads`) and `ads.listDismissedAdvice` (`GET /v1/ads/advice/dismissed`, a read). Our own hide of one advice item (`ads.getEntityRecommendations` `type`) of one object, per workspace: table `AdsDismissedAdvice`, unique per workspace + network + level + object + advice key, no foreign key to the inventory, reversible, no call to the network (the advice still shows in the network's own tool). Advice without a `type` has no stable name and cannot be hidden. In the builder the Ads table's advice popover offers Hide per item and a Hidden list with Show again. Operational data: not template-copied, drained by the workspace purge (`HEAVY_WORKSPACE_TABLES`), the writer holds the purge fence.
- **Changes a second person confirms (Stage 3 PR 21; OFF by default, owner decision D5).** `AdsSettings.approvalRequiredFor` (`ads.getApprovalPolicy` for `ads` read, `ads.setApprovalPolicy` for a builder superAdmin or an `adsAdmin` token, audited) lists the kinds of change that need a different person to approve them: `money` and `delete`. `money` = `ads.updateEntity` budget, spend cap or bid unless the input proves a LOWERING (`expected` above the target; a cap set where there was none), removing a spend cap, ANY schedule change (a later end or earlier start lengthens the run, a shorter run raises a lifetime budget's daily rate), `ads.bulkUpdateEntities` when any row is covered (the whole call), and `ads.updateEntityStatus` with `active`. `delete` = `ads.deleteEntity`. Not covered: rename, pausing, `ads.duplicateEntity` (always a paused copy). A false `expected` cannot sneak a raise through the lowering shortcut: the write compares `expected` with the live value and refuses `stale`. The gate is in the four write functions (`updateAdsEntity`, `updateAdsBulkEntities`, `updateAdsEntityStatus`, `deleteAdsEntity`), after the stored-answer lookup of an `Idempotency-Key` and before write admission, the preview token and the claim: a covered direct call answers `approvalRequired` (per row / result) and sends nothing, whether it comes from the builder, the public API, the CLI, MCP or a bulk call; an unreadable policy refuses `providerUnavailable` (fail closed). The caller then calls `ads.stageChange` (`POST /v1/ads/staged-changes`, `{operation, input}` with exactly the input of the direct call; the builder dialogs do this by themselves): the preview token is spent there, the input (without it) is kept as `AdsStagedChange` for 7 days, nothing goes to a network; the same payload while one waits is the waiting one. `ads.listStagedChanges` (each item's `objects` names the ids it touches with their synced name and their ad account's currency, null when we do not hold them, so a reader sees names and money instead of network ids and bare numbers; poll by `id`: `pending`, `approving`, `applied` with the write's `result`, `failed` with `resultCode` such as `stale`, `rejected`, `expired`) and `ads.decideStagedChange` (`POST /v1/ads/staged-changes/{id}/decision`, `approve` or `reject`, the approver's `confirmSpend`). The approver must not be the proposer (same member or token, or the same person: a builder member, an MCP client's user and an account token's user are one person; a WORKSPACE token has no individual identity, so it can neither stage nor approve, only reject: `permissionMissing`; otherwise its holder could stage with it and approve as a member) and must hold NOW the permission the operation needs (money: `ads`; delete: builder superAdmin / `adsAdmin` token). One UPDATE takes the pending row (exactly one of two concurrent approvers wins; an expired row cannot be taken even before the job marks it). The write then runs through the normal pipeline as the approver with the key `staged:<id>:<attempt>`: live read, the stale check against the `expected` the proposer saw (an object that moved fails the staged change with `stale`, nothing sent), spend guard rails and the 24-hour ledger again, claim before send. A refusal that sent nothing and can pass later (`confirmSpendRequired`, `throttled`, `tooSoon`, `providerUnavailable`) puts the change back to `pending` (one more attempt); any other refusal is `failed`. The proposer can withdraw its own change (`reject`). Not built: notifications of waiting changes, a review snapshot for turning on or deleting (names come from our synced copy at read time, not from when the change was staged), staging `ads.publishCampaign` (when `money` is covered it is refused with `approvalRequired` before the spend guard and nothing is activated; the turn-on goes through `ads.updateEntityStatus`, which can be staged), the approval of `ads.removeCreatedParts` (it only deletes objects its own create request made), staging and deciding a delete on a workspace whose plan has expired (the two routes are POSTs).
- **Change history (Stage 3 PR 19).** `ads.listChanges` filters by `network`, `level`, `objectId`, `adAccountId`, `field` (`budget` = daily + lifetime), `actorKind`/`actorId`, `state`, `from`/`to`, keyset cursor. Rows carry `objectName` (our synced copy now) and the account `currency`. Redaction: `actor.name` and other people's `actor.id` are returned only to a workspace superAdmin (builder) or an `adsAdmin` token; anyone else sees their own id and may filter only by themselves (other filters are 403). The builder shows it from a row's menu (History of that object) and from the Campaigns toolbar (the chosen ad account, else all): states read Done / Takes effect later / We will check (only while the recovery job still holds the send) / Could not confirm (every other `unknown`, final) / Not changed + reason. Paging is a live list: a row that changes state (recovery) after its page was read can be missed by a state filter until Refresh restarts from the first page. The filters other than the keyset are residual predicates on the workspace's retained history (no extra index yet; add one when a workspace's history grows).



## Create ledger and activation guard (Stage 5 PR 1a)

Plan: `out/plan/ads-stage-5-create-plan.md` (section 10 wins). **No network create adapter ships in this PR**: the registry (`registerAdsCreateAdapter`, `packages/business/src/ads-create/adapter.ts`) is empty in production code, so no new vendor create call exists. A real adapter is registered only after its lookup by marker is proven on a real account. The CTM wizard and the partnership dialog still use `MessagingAdOperation`; moving them onto the ledger is PR 1b.

- **Tables** (all carry `workspaceId`, drained by the workspace purge, never copied by templates): `AdsCreateRequest` (one multi-step create: mandatory idempotency key, the connection it was made with, state `queued | running | needsAttention | done | stopped`, the outbox columns `dispatchCount / dispatchedAt / nextRunAt` and the worker lease `leaseToken / leaseUntil`), `AdsCreateStep` (one vendor object each, inserted with the request BEFORE its send: state, ownership `createdHere | reused`, manifest of resources, the attempt), `AdsSpendCommitment` (money reserved by a create or counted by a turn-on, per budget resource). Retention: the 25-month job of the write history also deletes finished create requests (steps and commitments cascade).
- **Accept** (`acceptAdsCreate`): the request, its steps and its reservations are claimed in ONE commit, which is also the outbox. The same key answers with the stored request, another input with it is `idempotencyKeyReused`. A frozen workspace, the write admission (emergency switch, store down, 20 calls a minute) and the spend guard refuse before anything is stored. Nothing is sent by the caller.
- **Dispatch**: queue `adsCreate` (own worker queue, `ADS_CREATE_CONCURRENCY`, default 2). The accept hands the request to the queue; the schedule `adsCreateDispatch` (every minute) hands over every request that was never dispatched, whose queue add failed, or whose next look is due. A job carries the dispatch generation: a late redelivery of an older job does nothing.
- **Worker run** (`runAdsCreateRequest`): takes the request lease (a second job, an older generation or a request not due does nothing); re-checks the workspace and the connection (adapter `checkAccess`); then works the steps in order. Every write of the run is fenced by the lease and the purge fence; a lost lease stops the run. An `intent` step is moved to `sent` BEFORE the send, the answer is stored forward only. `ADS_WRITES_DISABLED` or a store that cannot answer stops the sends (the request waits); reads still run.
- **Recovery never sends again after silence.** A step left `sent` or `unknown` is only READ: the vendor is searched for the marker `[cbx:<requestId>.<step>.<attempt>]` that the create writes at the end of the vendor name (all attempts of the step). One match of a complete read is adopted; several are `ambiguous` (shown to a person, never resolved by us); no match, an incomplete read or an error leave the step `unknown` (polling with growing waits for 24 hours, then `needsAttention`). A step is sent again only after a DEFINITE refusal (the vendor answered before creating anything): a retryable one up to 5 times with a new marker, a final one waits for `ads.resumeCreate`. `notFoundYet` (two empty reads and ten minutes) is a screen hint only.
- **Cleanup** (`ads.removeCreatedParts`): takes the lease (a worker mid-send blocks it), durably moves the request to `stopped` (no worker or resume creates more), re-checks access and deletes, newest first, only resources with ownership `createdHere`; a `reused` resource is never touched, an `inUse` one is kept, a part never confirmed is reported `unresolved`. A part's reservation is released only for a part proven removed.
- **Public API**: `ads.getCreateRequest` (read), `ads.resumeCreate`, `ads.removeCreatedParts` (manage). There is no public create procedure yet (no adapter).
- **Activation guard** (`ads-entity-management/activation.ts`): every path that turns an ad object on calls `guardActivation` before anything is claimed or sent and `settleActivation` after: the single and bulk `ads.updateEntityStatus` and the wizard's publish (`guardPublish`: the ad set's budget as Meta shows it now, the larger of that and the stored one; the stored one alone while Meta cannot resolve a just-created ad set). It resolves the budgets the call switches on (a campaign's own budget, else the switched-on ad sets'; an ad set's own unless its campaign holds the budget; a Google budget shared by several campaigns is one resource; an ad holds none), live for Meta (the targets and the ad sets a campaign turns on), from the inventory (seen within 24 hours) for the others, and judges them per currency under a per-workspace lock together with everything counted or reserved in the last 24 hours (each resource once, a create's reservation converted instead of charged again): over the enforced maximum (one resource, or the 24-hour total) the whole call is refused (`aboveMaximum`, `maximumUnverifiable`), over the warning ratio of the account's usual spend (the larger of the live total and the 7-day average; none without history) it needs `confirmSpend`. A refusal sends nothing. A definite per-object refusal puts the money back only when no other object of the call stands behind the same budget; a lost answer keeps it counted for 24 hours.
- **Raises of what is already on** (`ads.updateEntity` budget changes, and schedule changes that shorten the run of a lifetime budget, own or the campaign's) are held against the same 24-hour ledger when the object is switched on in the inventory: the preview and the apply ask the same question (`checkRaise`), the apply counts the larger amount under the spend lock before it sends (`countRaise`) and takes it back only on a definite refusal. A lowering, or a raise of an object that is off (judged when it is turned on), is not held against it. A spend cap is a total, not a daily rate, and is not part of the ledger.
- **Publish** judges what the publish switches on as a whole: the Meta campaign's own budget (campaign budget optimization), otherwise every ad set of the campaign that is on plus the wizard's ad set; a campaign the sync has not seen yet is judged by the wizard's ad set alone. **Cleanup** (`ads.removeCreatedParts`) has the gates of accepting a create (frozen workspace, write admission) and re-checks `ADS_WRITES_DISABLED` before each delete.
- **Fail closed when the spend cannot be checked (only while a maximum is set for the currency).** A raise takes "is it on" from the network's own answer in the live read of the change (`AdsEntityLive.configuredStatus`), else from a `counted` ledger row of the resource, else from an inventory row seen within 24 hours; when none can say it is `inventoryUnavailable`. A publish of a campaign that is known but stale or incomplete in the inventory is refused; a campaign never synced is read live from Meta (its budget is judged; an answer Meta cannot give is refused). The wizard records the three levels as `ACTIVE` in the inventory after a successful publish. Without a maximum the old behaviour stays (the warnings still apply).
- **Known limits (follow-ups)**: Google and TikTok budgets are judged from the inventory (at most 24 hours old), not read live; an ad turned on under an ad set that is already live adds no budget of its own (its parents' money was counted when they were turned on, and a parent switched on outside this product is baseline, not new money); the confirmation of a spend warning is the builder's existing turn-on and publish dialogs (they pass `confirmSpend`), a typed amount with the numbers is a UI follow-up for PR 1b; purge versus a vendor send already in flight can leave a paused orphan object; a blocked owner's request is re-dispatched every two minutes without effect; the people-and-tokens authority of the original actor is re-checked by each adapter's `checkAccess`, not by the ledger.

## Leads: features release (public API, recovery, export, erase, conversation leads, retention)

No screen yet (Stage 4 PR 2). Every operation is a public procedure first; the builder UI will call the same service functions (`packages/business/src/ads-lead/leads.ts`, `export.ts`, `recovery.ts`). Tokens are **workspace-wide** (no per-member contact scope yet). Reads need the `ads` scope, writes a full-access token; the routes that return a lead's answers or its CSV (`ads.getLead`, `ads.exportLeads`, `ads.downloadLeadExport`) also need the `contacts` scope (all-of, `requireAllTokenScopes`; a read-only token with both still reads; `x-mcp.scope` stays `ads`), because answers are contact personal data; the list holds no answers and `ads.getLeadExport` only a status, so `ads` is enough there; erasure and discarding a quarantined lead the `adsAdmin` scope.

| Procedure | What it does |
|---|---|
| `ads.listLeads` | Keyset pages (`cursor`), newest first by `submittedAt` (leads not yet read from the network last), filters status / state / source / form / contact / date / `isTest` (tests excluded by default). **Live view**, not a snapshot. 409 `adsLeadsBackfillPending` until `AdsLeadRollout.backfillDoneAt` is set. |
| `ads.getLead` | One lead with answers (personal data) and status history. |
| `ads.setLeadStatus`, `ads.setLeadValue` | One transaction: optional `expectedVersion` (409 `adsLeadStale`), `AdsLeadRequest` idempotency (`idempotencyKey`; other input = 422 `adsLeadIdempotencyKeyReused`), history row, `statusChanged` event (ids only). Value is an exact decimal plus ISO currency. |
| `ads.createLeadFromContact`, `ads.closeLead` | Conversation leads (`source = conversation`, network `none`, external id `conv:<sha256 of [contactId, conversationRef, touchKey, occurrence]>`). One open lead per (contact, inbox, touch); closing allows the next occurrence. Needs the engine on (receipts mode); validates inbox and touch against the contact; the touch's ad is snapshotted in `route.conversation`. |
| `ads.eraseLead`, `ads.eraseContactLeads` | Tombstone + scrub of every copy of the identity (same function the contact deletion runs); exports that may hold it are invalidated. Never stopped by `ADS_LEADS_DISABLED`. |
| `ads.exportLeads`, `ads.getLeadExport`, `ads.downloadLeadExport` | Scheduled job `adsLeadExport` writes the CSV (spool file, then CSV: headers and rows come from one pass; cells guarded by `escapeCsvCell`; UTF-8 BOM; no row cap). Each attempt records its own object key before uploading, so a takeover fences the old attempt and cleanup always finds the object. Kept 24 h, private; download links last 60 s (an erasure invalidates at once, an already issued link lives at most 60 s). |
| `ads.recoverLeads` | Reads the Pages' forms (archived included) under the **current** binding, windows of at most a day from a per-form watermark in `AdsLeadSyncState` (`lastSeenAt` = window in flight, halved when a run ends on its time budget), stores normal receipts (`recovered = true`; a quarantined row of the same lead becomes the receipt), advances the watermark only after every lead of the window is stored. Receipts mode only. Scheduled every 15 minutes; interactive calls have a 1-minute cooldown per Page. |

**Capability floors** (`AdsLeadRollout.capabilities`): the first export, conversation lead or retention run raises `processing` and `maintenance` to protocol 3 in its own transaction (rollout row `FOR UPDATE`, never taken after another lock). Older processes then refuse receipt processing; a refused `maintenance` aborts the whole contact-deletion transaction. Switching receipts on (`flipToReceipts`) only raises `processing` to 2.

**Retention** (`adsLeadRetention`, every 10 minutes, runs in every mode): answers and consent answers of leads older than 25 months (by `submittedAt`, else received/created time) are cleared; ids, status, value and the identity stay. Also deletes expired, invalidated and failed export files. The per-workspace retention setting is not built (it needs a column).

**Switch:** `ADS_LEADS_DISABLED=true` stops recovery (job and procedure), processing, events and the controller. It never stops storing a receipt, erasing, export cleanup or retention.

## Google lead form intake (leads PR 4b)

Google Ads delivers each lead form submission to a webhook the advertiser configures per form (verified at https://developers.google.com/google-ads/webhook/docs/implementation and `/faq`). We give the workspace one **address** per Google Ads account (`AdsLeadWebhookEndpoint`, one row per workspace and connected customer id): the URL is `/integrations/ads-leads/google/<publicId>` (`publicId` = 32 random bytes, base64url; `/integrations` is already a public prefix), the **key** is 32 random bytes shown once, kept as a SHA-256 hash, and compared in constant time (Web Crypto only, so nothing Node-only reaches the oRPC graph). Google echoes the key in the body as `google_key`; there is no signature or header. Rotating gives a new key; every older key keeps working for 24 hours each (`previousKeys`), so a second rotation does not cut the first one's grace short.

**Public API** (scope `ads`; create, rotate and delete need a full token): `ads.listLeadWebhookEndpoints`, `ads.createLeadWebhookEndpoint` (409 `adsLeadEndpointExists`, 409 `adsLeadGoogleNotConnected`; the account is the workspace's connection, never the caller's input), `ads.rotateLeadWebhookEndpointKey`, `ads.deleteLeadWebhookEndpoint`. The builder twins (`adsAPI.*LeadWebhookEndpoint*`) need the member permission `ads`; the screen is Ads > Leads > Google lead forms (URL and key with copy buttons, the key only right after it was made, "waiting for test data" until Google's "Send test data" arrives, then the test lead).

**Delivery contract** (`handleGoogleLeadRequest`): per-IP pre-auth limit, 256 KB body cap (413), unknown or malformed address 404, unreadable or not-a-lead body 400 and wrong key 403 (never echoing any input; refused deliveries are throttled per address with 429), authenticated flood 503 + `Retry-After` (never 429: Google does not retry a 4xx), then the **receipt is stored before 200 `{}`**; a storage failure, or the receipt engine being off, answers 503 so Google delivers again. A repeat of the same `lead_id` stores nothing more (`(workspaceId, network, leadgenId)` unique index). Google's int64 ids are quoted before `JSON.parse`, so ids above 2^53 stay exact. A disconnected Google Ads account does **not** stop storing (a 4xx would lose the lead for good); deleting the address does, and the receipt insert holds the address row `FOR SHARE`, so a delete cannot slip between the check and the insert.

**Processing** reuses the receipt engine (lease, scanner, `complete`, events) with the lead delivered whole: `answers` = `[{ name: label or column id, values, columnId }]`, `submittedAt` = `lead_submit_time`, ad key `adGroup~creative` only when Google names both (video and discovery), else the ad group and campaign ids only, `isTest` = `is_test`. A real lead is linked to an **existing** contact by phone (any stored format, E.164 from Google) else email; **no contact is created** (that would fix consent, names and inbox without the seller), so a lead nobody matches stays "no contact". The `leadReceived` trigger is announced once, with the account (`adAccountId`) so a trigger pinned to an ad account matches. A test lead is stored and shown with the Test tag but has no contact, trigger or event, and is left out of lists and counts. Receipt writers raise the processing floor to protocol 4 (`ADS_LEAD_GOOGLE_FLOOR`) before the first address is made, so an older worker cannot claim a Google receipt and end it as a failure.

**Not built:** recovery from `LeadFormSubmissionData` (its access level is not documented and the code cannot tell Basic access from Explorer), setting the webhook through the Google Ads API (`WebhookDelivery`), `lead_stage` and `lead_source` are not stored (`gcl_id` is, since the signals release: `FacebookLeadAdsLead.clickId`, kept when it is 10 to 512 characters), creating a contact from a Google lead.

## Lead status signals (leads PR 3)

A lead that becomes **qualified** or **converted** is told to the ad network of its ad, so the network finds more people like it. Only Google Ads sends today; Meta and TikTok have an adapter entry that answers "not available: needs ..." and makes no vendor call.

**Model.** `AdsLeadSignalDestination` (one row per workspace, network and ad account: which stages are sent and to which conversion action; its own table because it is keyed per account with a unique key and a foreign key, where `AdsSettings`-style documents are one per workspace) and `AdsLeadSignal` (the outbox and, once a sender takes it, the proof the stage was used). `AdsLeadSignal` has a partial unique index `(leadId, stage) WHERE state <> 'cancelled'`: a stage exists once per lead whatever the status does later. Frozen when the row is made: event time, value, currency, the click id, the destination (action, ad account, conversion account). Neither table is copied by templates; both are in the workspace purge (the signals before the leads they cascade from).

**Creation.** `recordLeadSignals` runs in the transaction of the status change, under the lead row lock, so concurrent flips of one lead run in turn: a move back (or to `lost`) cancels the waiting signals of the stages above it, a move forward keeps them, and a move to qualified or converted writes that stage's signal when the lead's ad account has it set up. A value-only change, a test lead, an erased lead, a conversation lead (its conversions go through Conversions and the order de-dup ledger) and a network that cannot send write nothing. A signal waits 60 seconds (`nextAttemptAt`) before a sender may take it.

**Sender.** The schedule job `adsLeadSignalSweep` (every minute) settles handed-off signals, then sends the due ones one ad account at a time (`withBlockedOwnerGuard`; `ADS_LEAD_SIGNALS_DISABLED=true` stops new hand-offs only). One attempt is one transaction holding the lead (share) and the signal (`FOR UPDATE SKIP LOCKED`; lock order lead then signal, the order a status change and an erasure also take): checks, admission class `signal` (`admitSignal`: its own counter per credential and workspace, apart from the read budgets, fail closed without Redis; a refusal moves `nextAttemptAt` and is never a failure), then the adapter's hand-off, and the new state, commit together. From the moment an attempt starts the stage is used up (`claimed` and later), so an undone status can no longer take the signal back. A seven-day-old signal is `expired`, never `failed`; the Google delivery guard enforces the same deadline on the conversion (`LEAD_SIGNAL_MAX_AGE_MS`), so a later retry from the Conversions screen cannot upload it either. A temporary problem (our store, a limit) backs off 5 s doubling to 1 h with jitter; the error table (`error-table.ts`) classifies each reason per network as `temporary`, `permanent` or `skip`, and a network or category it does not know is temporary.

**Google adapter** (live). The hand-off writes a `GoogleAdsConversionEvent` (`source = lead`, `channel = api`, `scopeId` = signal id) in the same transaction, with `transactionId` built from the signal id and the frozen conversion account and action (`buildTransactionId` mode `id`: Google's order id), so one signal is one conversion even if the hand-off is repeated; the upload job is queued after the commit. From there the existing pipeline owns delivery (Data Manager upload, the 6 hour click age, expiry guards, request status polling, redrive, the Conversions history); the signal mirrors the event (`processed` is `sent`, `failed` is `failed`, `skipped_expired` is `expired`, `skipped_no_account` is `failed: needsReconnect`) and `ads.retryLeadSignal` redrives a failed event (or the skipped one) under the same id, never a copy. The click is the lead's `gcl_id` (verified at https://developers.google.com/google-ads/webhook/docs/implementation: "Google click ID"); a lead without one is `skipped: noClickId`. Enhanced identifiers (hashed email or phone) are **not** sent: a Google lead never carries a granted consent state, and unknown consent never sends personal data. If the connected Google Ads account or its conversion account changes after the destination was saved, signals are refused (`accountChanged`) until it is saved again (`needsSaveAgain`).

**Rollout.** `ADS_LEAD_PROTOCOL` is 6 and the first saved destination raises the processing and maintenance floors to 6 (`ensureLeadSignalsFloor`), so an older process refuses to change a status or erase a lead; set destinations only after the builder and the worker run this release.

**Erasure** (`scrubForLeads`, in the erase, contact-deletion and retention paths): the click id is removed from the lead and its signals, waiting signals are cancelled, the Google conversion that was not given to Google yet is failed (`The lead was erased before this was sent`), and the click id of every Google conversion of the lead, including one being sent, is replaced by `erased-lead` (a request already on its way cannot be recalled). Retention does the same for the leads it redacts. The stage row stays as the proof the stage was used.

**Public API** (flat `ads.*`, scope `ads`; writes need a full token): `ads.listLeadSignals` (with `leadId` it also returns `setup`), `ads.retryLeadSignal`, `ads.listLeadSignalDestinations`, `ads.setLeadSignalDestination` (idempotent PUT; only later changes are sent), `ads.testLeadSignalDestination` (the existing `validateOnly` Data Manager check, with a click id or the latest lead's). Builder twins in `features/ads/api/lead-signals.ts`: signals need the same access as the leads they name (`hasLeadDataAccess`), the destinations follow Conversions (`conversions` to change). A signal is made under the destination row lock, taken before any signal lock, the order a change of the destination also takes.

**Screens.** Conversions > Destinations > Lead status (per account: the action of each stage, Save, one test per saved stage; Meta and TikTok say what they need) and the lead sheet (a chip per stage with its state, the sentence that says why it was not sent, Retry; "not set up" with a link when nothing is set).

**Not built / follow-ups:** Meta CRM events (needs the owner's CRM dataset answers) and TikTok CRM signals (needs the Lead Management scope), so the `new` stage has no sender and its hook at intake is not written; a separate stage table and an explicit resend for ambiguous Meta outcomes; "Send past leads"; the attention item for failing signals (it lives in the attention feature, not on this branch); admission and the kill switch apply when a signal is handed over, not again at each retry of the upload inside the Google pipeline (which keeps its own click and redrive limits); a database-level fence for a builder of the previous release that changes a status without recording a signal (set destinations only after every builder and worker runs this release); webhook and metrics for signals.

## Meta lead forms and the test lead (leads PR 4a)

The forms of a connected Facebook Page are **read live from Meta** and kept for a few minutes (`readCachedLeadForms`: stale-while-revalidate, a per-Page version counter bumped by every create, archive and test-lead change, so a read that was in flight is never stored over a change). No table. The Page token is the Messenger integration's own; nothing new is stored. All calls are in `integrations/messenger/src/apis/leadgen-forms.ts` (Graph `v23.0`, the integration's version); the shared logic is `apps/builder/src/features/ads/lib/lead-forms.ts`, called by the public procedures (`api/public-lead-forms.ts`, scope `ads`, writes need a full token) and their builder twins (`api/lead-forms.ts`, `ads` permission).

| Procedure | Meta call | Notes |
|---|---|---|
| `ads.listLeadForms` | `GET /<page>/leadgen_forms` (cursor to the end) | Every connected Page, or one `integrationId`; a Page that cannot be read carries `error` and does not hide the others. `refresh` skips the copy. |
| `ads.getLeadForm` | `GET /<form>` with `questions` | 404 `adsLeadFormNotFound`. |
| `ads.createLeadForm` | `POST /<page>/leadgen_forms` | **Sent once, retries off.** Refused first (409 `adsLeadFormNameExists`) when an active form of the same name exists, which also stops a twin after a lost answer. No Graph answer at all = 502 `adsLeadFormCreateUnconfirmed` (check the list). Page terms = 409 `adsLeadFormsTermsNotAccepted` (the message carries the link Meta gave); permission = 403 `adsLeadFormsReconnect`. |
| `ads.archiveLeadForm` | `POST` `status=ARCHIVED` | Repeating is harmless. |
| `ads.createLeadFormTestLead` | `POST /<form>/test_leads` | Needs the receipt engine on (409 `adsLeadReceiptsNotEnabled`). One per form: an existing one is refused first (409 `adsLeadTestLeadExists`). Retries off. |
| `ads.getLeadFormTestLead`, `ads.deleteLeadFormTestLead` | `GET /<form>/test_leads`, `DELETE /<lead>` | Delete accepts only a test lead of that form (ours by intent, or on Meta's list), never a real lead. |

**Test lead classification** (the receipt engine, `receipt-test-lead.ts`): `createLeadFormTestLead` writes an `AdsLeadTestIntent` row **before** asking Meta and fills its lead id from the answer, so a webhook that beats the answer is still recognised: a lead with no ad in its webhook, with an unanswered intent for its form younger than 5 minutes, waits (`testPending`, retried with backoff). A known test is kept with its answers (or without them when it was already deleted at Meta), tagged `isTest`, with **no** contact, mapping, counter, event or trigger. A lead with no unanswered match and no ad is checked against the form's own `test_leads` list (the Testing Tool), after its ad is read; a throttled, failing or refused list retries, only a list the edge does not support keeps it as a real lead. The intent stays after the test lead is deleted. A lead with an ad is never a test.

**Screens:** Ads > Leads > Forms (`ads` permission): list per Page with status and lead count, create wizard (questions from the standard set plus your own, privacy policy link, thank-you), archive with confirmation, "Send a test lead" (when one exists: delete and send a new one), and a "Test leads only" filter on the Leads tab.

**Verified in Meta's docs (2026-12-28):** form create parameters, the question types, thank-you page object, `GET /<page>/leadgen_forms` with `fields`, the form node's fields `status`, `leads_count`, `locale`, `created_time`, `privacy_policy_url`, `follow_up_action_url` (Graph reference "Lead Gen Data" v27) and the `test_leads` edge, archive by `POST /<form>` with `status=ARCHIVED` (the node's Updating section), the one-test-lead-per-form rule, test lead create on `/<form>/test_leads`, delete by lead id, create permissions (`ads_management`, `pages_manage_ads`, `pages_read_engagement`, `pages_show_list`, a Page token of someone who can advertise). **To check live:** the reference lists test-lead reading as unsupported on one edge but the testing guide says `GET /<form>/test_leads`; the Page-terms and test-lead-exists errors have no documented code (recognised from Meta's message, so an unrecognised message is a plain 422 or 502); `ads_management` is not in the Lead Ads re-authorisation scopes, so a form create may need a reconnect that asks for it; `privacy_policy` and `thank_you_page` are sent as JSON strings as Meta's examples do.
