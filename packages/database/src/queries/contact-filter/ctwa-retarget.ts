import {
  type AdsEligibleChannelType,
  channelTypes,
} from "@chatbotx.io/utils/channel"
import { type AnyColumn, eq, gte, lte, type SQL, sql } from "drizzle-orm"
import type { AdEligibleInboxChannel } from "../../repositories/contact-inbox/repository"
import {
  type AdsConversionChannel,
  adsConversionChannelSchema,
  adsConversionEventModel,
  contactConversionModel,
  contactInboxModel,
  conversionHistoryBackfillModel,
  integrationInstagramModel,
  integrationMessengerModel,
  integrationWhatsappModel,
} from "../../schema"
import {
  adCausedPredicate,
  adConversationPredicate,
  anyChannelAdConversationPredicate,
} from "../ad-referral"

// Table each ads-eligible channel's integration row lives in — the ONE map
// entry a future channel needs so `integrationInboxExists` below can resolve
// its EXISTS scope without a per-channel branch. A map of FACTORY functions
// (not a module-scope object of table references): dereferencing
// `integrationWhatsappModel`/`integrationMessengerModel`/
// `integrationInstagramModel` eagerly at import time crashes test suites
// whose `@chatbotx.io/database/schema` mock doesn't export all three —
// keeping each entry a function defers that dereference to call time, when
// only the branch actually taken resolves (same reasoning as
// `getConflictTarget` in the ads-conversion-event repository).
const integrationInboxModelFactoryByChannel = {
  whatsapp: () => integrationWhatsappModel,
  messenger: () => integrationMessengerModel,
  instagram: () => integrationInstagramModel,
} satisfies Record<
  AdEligibleInboxChannel,
  () =>
    | typeof integrationWhatsappModel
    | typeof integrationMessengerModel
    | typeof integrationInstagramModel
>

type IntegrationInboxModel = ReturnType<
  (typeof integrationInboxModelFactoryByChannel)[AdEligibleInboxChannel]
>

/**
 * Correlated `EXISTS` scope shared by every channel branch of
 * `buildConversationsPredicate`: an integration owns exactly one inbox, so
 * this matches `contactInbox.inboxId = integration.inboxId AND id = X`
 * (optionally also scoped to `workspaceId`, when the caller has it).
 */
function integrationInboxExists(
  model: IntegrationInboxModel,
  integrationId: string,
  workspaceId?: string,
): SQL {
  const scope = workspaceId
    ? sql`${model.id} = ${integrationId} AND ${model.workspaceId} = ${workspaceId} AND ${model.inboxId} = ${contactInboxModel.inboxId}`
    : sql`${model.id} = ${integrationId} AND ${model.inboxId} = ${contactInboxModel.inboxId}`
  return sql`EXISTS (SELECT 1 FROM ${model} WHERE ${scope})`
}

export const ctwaRetargetSegments = [
  "conversations",
  "leads",
  "purchases",
] as const
export type CtwaRetargetSegment = (typeof ctwaRetargetSegments)[number]

export type CtwaSegmentPredicateInput = {
  segment: CtwaRetargetSegment
  adId?: string | null
  since: Date
  until: Date
  /**
   * Optional workspace scope. Defensive + enables the workspace-prefixed
   * `AdsConversionEvent`/`Contact` indexes — callers that already scope the
   * outer query by workspace (e.g. the generic contact filter, where the
   * outer `Contact` row is already workspace-scoped) may omit it.
   */
  workspaceId?: string
  /**
   * Optional WhatsApp integration scope. REQUIRED for parity with the Facebook
   * custom-audience path: without it a contact whose CTWA activity/conversion
   * lives on integration B would still match a retarget scoped to integration
   * A (the contact only needs *some* qualifying inbox/event). Scopes
   * conversations to the integration's inbox and leads/purchases to
   * `AdsConversionEvent.integrationWhatsappId`. Safe against a foreign id — the
   * predicate is workspace-scoped, so a mismatched integration simply matches
   * nothing.
   */
  integrationWhatsappId?: string | null
  /**
   * Channel scoping (Phase 2 generalization). Three cases:
   *  - explicit channel: fully scoped to it (`ctwaClid` for whatsapp, the
   *    ad-referral predicate + `ContactInbox.channel` for
   *    messenger/instagram — there is no `ctwaClid` equivalent for
   *    CTM/CTID);
   *  - omitted WITH exactly one of `integrationWhatsappId` /
   *    `integrationMessengerId` / `integrationInstagramId`: legacy caller for
   *    that channel — scoped identically to passing the matching explicit
   *    `channel` (every pre-generalization WhatsApp caller keeps working
   *    unchanged, and a messenger/instagram integration id alone is enough to
   *    scope both the `conversations` and `leads`/`purchases` branches — see
   *    `buildConversationsPredicate`'s `isWhatsapp`/`isMessenger`/
   *    `isInstagram`);
   *  - omitted with NO integration id: ANY channel (the saved
   *    contact-filter contract of `ctwaRetargetConditionSchema`) —
   *    `ctwaClid` OR ad-referral conversations, unfiltered-channel events.
   */
  channel?: AdsConversionChannel
  integrationMessengerId?: string | null
  integrationInstagramId?: string | null
}

const conversionEventTypeBySegment = {
  leads: "lead",
  purchases: "purchase",
} satisfies Record<
  Exclude<CtwaRetargetSegment, "conversations">,
  "lead" | "purchase"
>

const combineAnd = (predicates: SQL[]): SQL =>
  predicates
    .slice(1)
    .reduce(
      (combined, predicate) => sql`${combined} AND ${predicate}`,
      predicates[0],
    )

/**
 * Single source of truth for "is this contact/row within CTWA segment S in
 * [since, until]" — the exact same predicate set used by the Facebook
 * custom-audience export (`adsConversionEventRepository.listExportSegmentRows`)
 * and the `ctwaRetarget` contact-filter condition, so a WhatsApp retarget
 * broadcast resolves the identical recipients as the Facebook path.
 *
 * `conversations` keys on `ContactInbox.referral->>'ctwaClid'` +
 * `firstInteractionAt` (NOT event `occurredAt`); `leads`/`purchases` key on
 * ONE ad-caused `AdsConversionEvent` row (`eventType` + `occurredAt` [+ `adId`]).
 *
 * Returns a bare boolean predicate over the relevant table(s) — callers own
 * the FROM/JOIN (a direct WHERE for a query already selecting from those
 * tables, or the body of a correlated `EXISTS` subquery).
 */
export function buildCtwaSegmentPredicate(
  input: CtwaSegmentPredicateInput,
): SQL {
  if (input.segment === "conversations") {
    return buildConversationsPredicate(input)
  }

  const eventType = conversionEventTypeBySegment[input.segment]
  const predicates: SQL[] = [
    adCausedPredicate(adsConversionEventModel),
    eq(adsConversionEventModel.eventType, eventType),
    gte(adsConversionEventModel.occurredAt, input.since),
    lte(adsConversionEventModel.occurredAt, input.until),
  ]
  if (input.adId) {
    predicates.push(eq(adsConversionEventModel.adId, input.adId))
  }
  if (input.workspaceId) {
    predicates.push(eq(adsConversionEventModel.workspaceId, input.workspaceId))
  }
  if (input.channel) {
    predicates.push(eq(adsConversionEventModel.channel, input.channel))
  } else if (input.integrationWhatsappId) {
    // "channel omitted = that channel's behavior" must hold for the events
    // branch too: a legacy caller (integration id, no channel) would
    // otherwise match same-adId events from any channel. Callers that omit
    // every integration id AND `channel` stay unfiltered on purpose — the
    // saved contact-filter contract is "any channel" when no narrowing is
    // chosen (see ctwaRetargetConditionSchema).
    predicates.push(
      eq(adsConversionEventModel.channel, channelTypes.enum.whatsapp),
    )
  } else if (input.integrationMessengerId) {
    predicates.push(
      eq(adsConversionEventModel.channel, channelTypes.enum.messenger),
    )
  } else if (input.integrationInstagramId) {
    predicates.push(
      eq(adsConversionEventModel.channel, channelTypes.enum.instagram),
    )
  }
  if (input.integrationWhatsappId) {
    predicates.push(
      eq(
        adsConversionEventModel.integrationWhatsappId,
        input.integrationWhatsappId,
      ),
    )
  }
  if (input.integrationMessengerId) {
    predicates.push(
      eq(
        adsConversionEventModel.integrationMessengerId,
        input.integrationMessengerId,
      ),
    )
  }
  if (input.integrationInstagramId) {
    predicates.push(
      eq(
        adsConversionEventModel.integrationInstagramId,
        input.integrationInstagramId,
      ),
    )
  }
  return combineAnd(predicates)
}

/**
 * `conversations` segment for `buildCtwaSegmentPredicate`. Explicit
 * `"whatsapp"` (or the legacy channel-omitted + `integrationWhatsappId`
 * caller) keeps the original `ctwaClid`-keyed predicate byte-for-byte;
 * `messenger`/`instagram` use the ad-referral predicate (no `ctwaClid`
 * equivalent exists); both channel and integration omitted means ANY
 * channel — see the `channel` input doc above.
 */
function buildConversationsPredicate(input: CtwaSegmentPredicateInput): SQL {
  // `facebook` (workspace-wide Lead Ads) has conversion EVENTS but no
  // contact-scoped ad conversation: no ContactInbox carries a `ctwaClid` or an
  // ADS referral for it. Falling through to the `scopedChannel === null`
  // branch below would return every whatsapp/messenger/instagram contact for
  // a request that explicitly asked for facebook. Mirrors the narrowing at
  // `packages/database/src/queries/contact-filter/index.ts:97-101`.
  if (input.channel === adsConversionChannelSchema.enum.facebook) {
    return sql`FALSE`
  }
  // Channel semantics must mirror the leads/purchases branch above so a
  // saved filter/segment counts a consistent population across segments:
  //  - explicit "whatsapp"/"messenger"/"instagram" (or channel omitted +
  //    exactly that channel's integration id): scoped to that channel —
  //    ctwaClid-keyed for whatsapp, ad-referral + ContactInbox.channel for
  //    messenger/instagram — byte-for-byte the pre-generalization predicate
  //    for the whatsapp case, and the events branch's per-integration-id
  //    filter (`buildCtwaSegmentPredicate` above) for messenger/instagram;
  //  - BOTH channel and every integration id omitted: ANY channel — the saved
  //    contact-filter contract (ctwaRetargetConditionSchema) — via the shared
  //    ctwaClid-OR-ad-referral predicate, matching the events branch which
  //    applies no channel filter in that case.
  // The channel this segment is scoped to, or `null` for "any channel". A
  // legacy caller passes no `channel`, only one integration id — that still
  // resolves to that integration's channel, hence the fallback below rather
  // than a bare `input.channel`.
  const isWhatsapp =
    input.channel === channelTypes.enum.whatsapp ||
    (!input.channel && Boolean(input.integrationWhatsappId))
  const isMessenger =
    input.channel === channelTypes.enum.messenger ||
    (!input.channel && Boolean(input.integrationMessengerId))
  const isInstagram =
    input.channel === channelTypes.enum.instagram ||
    (!input.channel && Boolean(input.integrationInstagramId))
  const scopedChannel: AdsEligibleChannelType | null = (() => {
    if (isWhatsapp) {
      return channelTypes.enum.whatsapp
    }
    if (isMessenger) {
      return channelTypes.enum.messenger
    }
    if (isInstagram) {
      return channelTypes.enum.instagram
    }
    return null
  })()
  const referralPredicate = (): SQL =>
    scopedChannel
      ? adConversationPredicate(scopedChannel)
      : anyChannelAdConversationPredicate()
  const predicates: SQL[] = [
    referralPredicate(),
    gte(contactInboxModel.firstInteractionAt, input.since),
    lte(contactInboxModel.firstInteractionAt, input.until),
  ]
  if (input.adId) {
    predicates.push(sql`${contactInboxModel.referral}->>'adId' = ${input.adId}`)
  }
  // Channel scoping is REQUIRED (not just an optimization) for
  // messenger/instagram: both share one ad-referral predicate (`referral.adId`
  // + `source === "ADS"`), and `ContactInbox.channel` is the only column
  // distinguishing an Instagram-via-Messenger inbox from a genuine Messenger
  // one. WhatsApp needs none — `referral.ctwaClid` exists on no other channel.
  // Added independent of any integration id narrowing below.
  if (scopedChannel && scopedChannel !== channelTypes.enum.whatsapp) {
    predicates.push(sql`${contactInboxModel.channel} = ${scopedChannel}`)
  }
  // NOTE: no `Contact.workspaceId` predicate here. In the filter EXISTS the
  // subquery must NOT re-join `Contact` (an unaliased self-join would make
  // `ContactInbox.contactId = "Contact"."id"` bind to the inner row and
  // break the outer correlation). Workspace scoping comes from the outer
  // contact query (`buildContactWhere`/`buildContactInboxContactFilterSQL`
  // are workspace-scoped); the export path adds `Contact.workspaceId`
  // itself since it selects from `Contact` directly.
  //
  // Correlated existence checks instead of JOINs so this stays a bare
  // predicate usable by both the export SELECT and the filter EXISTS body.
  // An integration owns exactly one inbox, so each matches
  // `contactInbox.inboxId = integration.inboxId AND id = X`.
  if (isWhatsapp && input.integrationWhatsappId) {
    predicates.push(
      integrationInboxExists(
        integrationInboxModelFactoryByChannel.whatsapp(),
        input.integrationWhatsappId,
        input.workspaceId,
      ),
    )
  } else if (isMessenger && input.integrationMessengerId) {
    predicates.push(
      integrationInboxExists(
        integrationInboxModelFactoryByChannel.messenger(),
        input.integrationMessengerId,
        input.workspaceId,
      ),
    )
  } else if (isInstagram && input.integrationInstagramId) {
    predicates.push(
      integrationInboxExists(
        integrationInboxModelFactoryByChannel.instagram(),
        input.integrationInstagramId,
        input.workspaceId,
      ),
    )
  }
  return combineAnd(predicates)
}

/** The UTC day key (`YYYY-MM-DD`) of an instant: the filters' date keys are UTC days. */
const utcDay = (date: Date): string => date.toISOString().slice(0, 10)

/**
 * {@link buildCtwaSegmentPredicate}'s `leads`/`purchases` branch over the
 * per-contact summary (`ContactConversion`): the same event type, UTC-day range,
 * ad, channel and integration rules. A date range is exact because the filters
 * take UTC day keys (see {@link ctwaRetargetDateRange}), which is the summary's
 * own granularity.
 */
export function buildSummaryEventPredicate(
  input: CtwaSegmentPredicateInput & {
    segment: Exclude<CtwaRetargetSegment, "conversations">
  },
): SQL {
  const predicates: SQL[] = [
    adCausedPredicate(contactConversionModel),
    eq(
      contactConversionModel.eventType,
      conversionEventTypeBySegment[input.segment],
    ),
    gte(contactConversionModel.occurredDate, utcDay(input.since)),
    lte(contactConversionModel.occurredDate, utcDay(input.until)),
  ]
  if (input.adId) {
    predicates.push(eq(contactConversionModel.adId, input.adId))
  }
  const integrations = [
    ["whatsapp", input.integrationWhatsappId],
    ["messenger", input.integrationMessengerId],
    ["instagram", input.integrationInstagramId],
  ] as const
  // A legacy caller passes an integration id and no channel: that implies it.
  const impliedChannel = input.channel ?? integrations.find(([, id]) => id)?.[0]
  if (impliedChannel) {
    predicates.push(eq(contactConversionModel.channel, impliedChannel))
  }
  for (const [, integrationId] of integrations) {
    if (integrationId) {
      predicates.push(eq(contactConversionModel.integrationId, integrationId))
    }
  }
  return combineAnd(predicates)
}

/**
 * `SELECT 1 WHERE` body for "this contact has an Auto send conversion that
 * matches": the per-contact summary once the history backfill is done (a
 * primary-key probe per contact), the working table before that (decided by one
 * uncorrelated lookup per query, so a deploy-order mistake never hides a
 * conversion). `summary` and `legacy` are the row predicates over each table, or
 * undefined for "any row". Lifetime, every status: as the working-table read.
 */
export function buildAdsConversionContactExists(input: {
  contactId: AnyColumn
  workspaceId: SQL
  summary?: SQL
  legacy?: SQL
}): SQL {
  const ready = sql`COALESCE((SELECT ${conversionHistoryBackfillModel.doneAt} IS NOT NULL FROM ${conversionHistoryBackfillModel} WHERE ${conversionHistoryBackfillModel.store} = 'adsConversion'), FALSE)`
  const summaryRows = sql`SELECT 1 FROM ${contactConversionModel} WHERE ${contactConversionModel.workspaceId} = ${input.workspaceId} AND ${contactConversionModel.contactId} = ${input.contactId}${input.summary ? sql` AND ${input.summary}` : sql``} LIMIT 1 OFFSET 0`
  const legacyRows = sql`SELECT 1 FROM ${adsConversionEventModel} INNER JOIN ${contactInboxModel} ON ${contactInboxModel.id} = ${adsConversionEventModel.contactInboxId} WHERE ${contactInboxModel.contactId} = ${input.contactId}${input.legacy ? sql` AND ${input.legacy}` : sql``}`

  // Not an OR, and `LIMIT 1 OFFSET 0` on the summary probe: either lets the
  // planner turn the EXISTS into a hashed subplan, which reads the whole summary
  // table (every workspace) once per query. This keeps one index probe per
  // contact, bounded by the workspace's own contacts (measured: 200k contacts,
  // 2.25 buffers per probe, another workspace's rows never read).
  return sql`SELECT 1 WHERE CASE WHEN ${ready} THEN EXISTS (${summaryRows}) ELSE EXISTS (${legacyRows}) END`
}

/**
 * Correlated `EXISTS` body around {@link buildCtwaSegmentPredicate} for the
 * generic contact filter: `SELECT 1 FROM … [JOIN …] WHERE <segment row's
 * contact> = contactIdColumn AND <predicate>`. Callers wrap this in
 * `EXISTS (...)` (see `existsWhere` in `./exists`). Leads and purchases read the
 * per-contact summary by its primary key; `workspaceIdColumn` is the outer contact's workspace (used when the input
 * carries none).
 */
export function buildCtwaSegmentContactExists(
  input: CtwaSegmentPredicateInput,
  contactIdColumn: AnyColumn,
  workspaceIdColumn: AnyColumn,
): SQL {
  const { segment } = input
  if (segment === "conversations") {
    return sql`SELECT 1 FROM ${contactInboxModel} WHERE ${contactInboxModel.contactId} = ${contactIdColumn} AND ${buildCtwaSegmentPredicate(input)}`
  }
  const workspaceId = input.workspaceId
    ? sql`${input.workspaceId}::bigint`
    : sql`${workspaceIdColumn}`

  return buildAdsConversionContactExists({
    contactId: contactIdColumn,
    workspaceId,
    summary: buildSummaryEventPredicate({ ...input, segment }),
    legacy: buildCtwaSegmentPredicate(input),
  })
}

/**
 * `since`/`until` on the `ctwaRetarget` filter condition are `YYYY-MM-DD`
 * date keys (not timezone-aware); resolve them to UTC day boundaries.
 *
 * DELIBERATELY STILL UTC-ANCHORED (documented seam, not an oversight): the
 * Ads Analytics "Retarget → Send WhatsApp broadcast" deep link
 * (`buildWhatsappRetargetHref`) hands this function the SAME `from`/`to`
 * date keys as the dashboard's own `parseAnalyticsDateRange`, which now
 * anchors to the VIEWER's timezone. This function was not
 * threaded the same way: `ctwaRetargetDateRange` sits behind the generic
 * contact-filter condition dispatcher (`buildWhereFromCondition` in
 * `queries/contact-filter/index.ts`), shared by every filter type across
 * segments, broadcasts, and audiences — not analytics-specific. The
 * `ctwaRetarget` condition is also JSON-serialized into a URL and can be
 * persisted as a saved filter; baking in a snapshot of "the viewer's
 * timezone at link-build time" would silently go stale if evaluated later or
 * by a different viewer, a correctness question the live analytics dashboard
 * doesn't have. Closing this seam requires deciding that question plus
 * touching `ctwaRetargetConditionSchema`
 * (`apps/builder/src/features/contact-filter/schemas/ctwa-retarget-filter.ts`),
 * `buildWhatsappRetargetHref`, and the generic dispatcher — out of scope
 * here; left UTC-anchored, same as before this migration.
 */
export function ctwaRetargetDateRange(
  since: string,
  until: string,
): { since: Date; until: Date } {
  return {
    since: new Date(`${since}T00:00:00.000Z`),
    until: new Date(`${until}T23:59:59.999Z`),
  }
}
