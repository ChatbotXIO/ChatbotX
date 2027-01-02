export const HEAVY_WORKSPACE_TABLES = [
  "CustomerIssueEvent",
  "CustomerCommitment",
  "CustomerIssueOccurrence",
  "CustomerIssue",
  "ConversationAnalysis",
  "ConversationEpisode",
  "ErrorLog",
  "AuditLog",
  "InboundWebhookRequest",
  "CommentAutomationEvent",
  "CommentAutomationReply",
  "CommentModerationLog",
  "TriggerStat",
  "FlowNodeStat",
  "MagicLinkStat",
  "RefLinkStat",
  "MetaCapiEvent",
  "AdsConversionEvent",
  "GoogleAdsConversionEvent",
  "TiktokConversionEvent",
  // Ordinary rollup tables of the conversion history (the raw rows are a
  // hypertable, purged below): keyset-drained like the tables above.
  "ConversionDailyStat",
  "ConversionStatDirty",
  "ConversionStatClaim",
  // Replay keys of the Meta events (up to 92 days of keyed sends and import rows).
  "ConversionIdempotencyKey",
  // The order de-dup ledger: one row per (destination, order, event), drained
  // before the orders it cascades from.
  "ConversionOrderOccurrence",
  // Per-contact conversion summary: cascades from Contact too, but is drained
  // here in bounded keyset slices before the contacts go.
  "ContactConversion",
  // Parent of the two conversion tables (SET NULL), so it drains after them.
  "ContactReferralEvent",
  // Transient (deleted once its touch is logged, expired after 24 hours); drained
  // here so a purge never leans on the final cascade.
  "PendingAdClick",
  // Typed-in ad costs (no count cap) cascade from their tracking link: drained
  // first, then the links (up to 500 per workspace), so the final cascade
  // deletes neither.
  "AdsCostEntry",
  "AdsTrackingLink",
  // Saved Campaigns views have no count cap (shared ones come from the API),
  // so they drain here in bounded keyset slices instead of the final cascade.
  "AdsSavedView",
  // Hidden network advice has no count cap either: drained in bounded slices.
  "AdsDismissedAdvice",
  // Staged changes waiting for a second person have no count cap either: drained in bounded slices.
  "AdsStagedChange",
  // Write history (Stage 3): changes before the requests they belong to.
  "AdsChange",
  "AdsChangeRequest",
  // Create ledger (Stage 5 PR 1a): commitments and steps before their request.
  "AdsSpendCommitment",
  "AdsCreateStep",
  "AdsCreateRequest",
  // Attention items, their outbox, pending changes and per-account state
  // (Stage 2 PR 2): one row per account or object problem, per transition,
  // per pending verdict and per account; no table points at them. The
  // webhook storm summaries first: members before their summary (CASCADE).
  "AdsAttentionWebhookSummaryMember",
  "AdsAttentionWebhookSummary",
  "AdsAttentionEvent",
  "AdsAttentionChange",
  "AdsAttentionItem",
  "AdsAttentionAccount",
  // The ad inventory (Stage 2): ads, ad sets, campaigns, then the per-account
  // rows and the accounts; each leads with `workspaceId` and drains child
  // before parent so the final cascade deletes nothing large.
  "AdvertisingAd",
  "AdvertisingAdSet",
  "AdvertisingCampaign",
  "AdvertisingSyncJob",
  // Which days of the stored insights can be trusted: per account, before the account.
  "AdvertisingInsightCoverage",
  "AdvertisingSyncState",
  "AdvertisingChangeFeed",
  "AdvertisingAccountAccess",
  "AdvertisingAccount",
  "AdvertisingAuthorizationDiscovery",
  // Lead engine: the children of a lead (they cascade from it), then the leads. A lead of the
  // receipt engine has no automation, so the automation cascade never reaches it; the
  // identity and tombstone tables have no foreign key and drain after the leads (below).
  "AdsLeadMappingOp",
  "AdsLeadEvent",
  "AdsLeadStatusChange",
  "AdsLeadSignal",
  "AdsLeadSignalDestination",
  "AdsLeadRequest",
  "AdsLeadSyncState",
  "AdsLeadTestIntent",
  "AdsLeadExport",
  "FacebookLeadAdsLead",
  "LeaderboardAuditLog",
  "LeaderboardParticipant",
  // One short link per (tool, contact inbox | contact) a flow ever sent.
  "ShortLink",
  "AIConversationEmbedding",
  "AIEmbedding",
  // Items before their run; mappings can reach tens of thousands per page.
  "ContactSyncRunItem",
  "ContactSyncRun",
  "ContactSyncMapping",
  "TriggerExecution",
  "FlowRun",
  "FlowVersion",
  "ContactOnSmartDelay",
  // The feed ledger before the posts it points at (its post link is SET NULL):
  // one row per feed item, the one feed table that grows without bound.
  "SocialPostFeedItem",
  // The recurring-post ledger first, then its series (the ledger's post link is
  // SET NULL, the series' is CASCADE), before the posts themselves.
  "SocialPostRecurrenceOccurrence",
  "SocialPostRecurrence",
  // AI content plans: up to 30 lines each and never trimmed. Lines before their
  // plan (CASCADE), both before the posts (a line's post link is SET NULL), so
  // the post drain below sets no line to null one by one.
  "SocialPostPlanItem",
  "SocialPostPlan",
  // The dependents of a publish destination that cascade from it (feed members,
  // target-set members, the posting schedule, the AI profile): drained in bounded batches before
  // the targets and the binding, so the binding's own delete cascades nothing large.
  "SocialPostFeedDestination",
  "SocialPostTargetSetDestination",
  "PublishDestinationSchedule",
  "PublishDestinationProfile",
  // Target media cascades from its target; targets drain before their
  // destination (RESTRICT) and before the post (CASCADE).
  // Parts cascade from their target too and drain first: a long thread is the
  // one child table that can hold many rows per target.
  "SocialPostTargetPart",
  "SocialPostTargetMedia",
  "SocialPostTarget",
  // The binding itself, after the targets that RESTRICT it and its dependents.
  "PublishDestination",
  // After their targets, before the post itself: files and, last, the posts.
  // (The topic links drain earlier, in `PARTITIONED_WORKSPACE_TABLES`, joined
  // through their post: that table has no `workspaceId` of its own.)
  "SocialPostMedia",
  // Up to 10,000 per workspace; the post link is SET NULL, so order is free,
  // but draining them here keeps the final cascade small.
  "SocialPost",
  // Provider reviews: one row per review the provider reported, with no FK
  // to the conversations that anchor on it. Bounded batches by `workspaceId`
  // through `Review_workspaceId_createdAt_id_idx`; both FKs are indexed.
  "Review",
  // Every post of every connected page is synced (backfill), so this is a
  // high-volume table. Its topic links drain earlier (partitioned stage); the
  // targets that point at it (SET NULL) drained above, so no per-row SET NULL.
  "ChannelPost",
  // Standing multi-channel connect links: the connected-account history and the
  // single-use attempts (one per Connect click) drain before their bundle, so
  // the bundle's delete cascades nothing large. ConnectLink also carries the
  // legacy single-provider links.
  "ConnectLinkBundleAccount",
  "ConnectLink",
  "ConnectLinkBundle",
  // Every AI image or video ever asked for, never trimmed; no table points at it.
  "AiMediaJob",
  // Child of Conversation (cascade), so it drains before it.
  "MessageTranslation",
  // Child of Conversation (cascade), so it drains before it.
  "ConversationParticipant",
  "Conversation",
  "Contact",
] as const

export const PARTITIONED_WORKSPACE_TABLES = [
  {
    // No `workspaceId` column: selected through the post, and drained before the
    // heavy stage deletes the posts.
    primaryKey: ["socialPostId", "postTopicId"],
    selector: "socialPostWorkspace",
    table: "SocialPostToPostTopic",
  },
  {
    // Same shape as the social-post links: no `workspaceId`, selected through
    // the channel post (which has one and is drained in the heavy stage).
    primaryKey: ["channelPostId", "postTopicId"],
    selector: "channelPostWorkspace",
    table: "ChannelPostToPostTopic",
  },
  {
    primaryKey: ["broadcastId", "contactId"],
    selector: "broadcastWorkspace",
    table: "ContactOnBroadcast",
  },
  {
    primaryKey: ["id", "workspaceId"],
    selector: "workspace",
    table: "SequenceDispatch",
  },
  {
    // Append-only pipeline history with no contact FK: drained here so the
    // final workspace delete does not cascade millions of rows at once.
    primaryKey: ["id", "workspaceId"],
    selector: "workspace",
    table: "PipelineItemActivity",
  },
  {
    // No FKs: drained here so the final workspace delete has nothing to scan.
    primaryKey: [
      "workspaceId",
      "sourceType",
      "sourceId",
      "infoType",
      "contactId",
    ],
    selector: "workspace",
    table: "ContactInfoCapture",
  },
  {
    // No FKs: drained here so the final workspace delete has nothing to scan.
    primaryKey: [
      "workspaceId",
      "outcomeType",
      "outcomeKey",
      "attributionVersion",
    ],
    selector: "workspace",
    table: "AdvertisingAttributionFact",
  },
  {
    // No FKs: a workspace's page and campaign-parameter dictionary. Nothing
    // in it points back at the workspace's other rows, so it drains in any order.
    primaryKey: ["workspaceId", "id"],
    selector: "workspace",
    table: "ContactActivityTextReference",
  },
  {
    primaryKey: ["workspaceId", "hourBucket", "contactInboxId"],
    selector: "workspace",
    table: "ContactActiveHourly",
  },
  {
    primaryKey: ["workspaceId", "periodStart", "contactInboxId"],
    selector: "workspace",
    table: "ContactActiveMonthly",
  },
  {
    // Post-metric snapshots: no FKs, monthly partitions, drained by workspace
    // before the final delete (the posts they describe are never hard-deleted).
    primaryKey: ["workspaceId", "day", "channelPostId"],
    selector: "workspace",
    table: "ChannelPostMetricDaily",
  },
] as const

export const WORKSPACE_ANALYTICS_HYPERTABLES = [
  "AnalyticsAgentResponseEvent",
  "AnalyticsBotMessageEvent",
  "AnalyticsContactEvent",
  "AnalyticsConversationEvent",
  "AnalyticsMessageEvent",
  // Conversion history (13 months, `occurredAt` like the analytics tables).
  "ConversionEvent",
  // Outbound webhook deliveries (3 days, no FKs, `createdAt` partition key).
  "WebhookDelivery",
  // Provider insights (daily 25 months, hourly 90 days, no FKs, `bucketStart` partition key).
  "AdvertisingInsightDaily",
  "AdvertisingInsightHourly",
] as const
export const NO_FK_WORKSPACE_TABLES = [
  {
    stage: "ctid",
    table: "CoexistSyncRun",
  },
  {
    stage: "contactActivity",
    table: "ContactActivity",
  },
  {
    stage: "contactActivity",
    table: "ContactKeywordMessage",
  },
  {
    stage: "contactActivity",
    table: "ContactState",
  },
  {
    stage: "ctid",
    table: "FlowAnalyticsSession",
  },
  {
    stage: "partitioned",
    table: "ContactInfoCapture",
  },
  {
    stage: "partitioned",
    table: "AdvertisingAttributionFact",
  },
  {
    stage: "partitioned",
    table: "ContactActivityTextReference",
  },
  {
    stage: "partitioned",
    table: "ContactActiveHourly",
  },
  {
    stage: "partitioned",
    table: "ContactActiveMonthly",
  },
  {
    stage: "partitioned",
    table: "ChannelPostMetricDaily",
  },
  {
    stage: "ctid",
    table: "MessageCleanup",
  },
  { stage: "contactInboxPost", table: "ContactInboxPost" },
  // No foreign key: the proof that a lead was erased must outlive the lead rows, an automation
  // delete and a contact delete. Drained after the leads (the lead delete trigger writes identities).
  { stage: "ctid", table: "AdsLeadIdentity" },
  { stage: "ctid", table: "AdsLeadErasure" },
  {
    stage: "leaderboard",
    table: "LeaderboardScoreEvent",
  },
  { stage: "hypertable", table: "Message" },
  { stage: "hypertable", table: "Attachment" },
  // Plain table (one row per conversation) kept by a Message trigger; drained
  // after the hypertable above so no trigger can recreate a row mid-purge.
  { stage: "ctid", table: "ConversationMessageFloor" },
  { stage: "retainedBilling", table: "WorkspaceMac" },
  {
    stage: "retainedBilling",
    table: "WorkspaceBotMessageUsage",
  },
  {
    stage: "retainedBilling",
    table: "WorkspaceDeletionRecord",
  },
  // AI Platform usage rollup (cost and credits charged per day). Owner-keyed
  // billing evidence, no FK; trimmed only by the 400-day age purge.
  {
    stage: "retainedBilling",
    table: "PlatformAiUsageDaily",
  },
  {
    stage: "retainedBilling",
    table: "PlatformAiCharge",
  },
  // Not billing: "retained" is the point — the trail of who deleted a workspace
  // must outlive it, so this table is never drained (same stage as the above).
  {
    stage: "retainedBilling",
    table: "ResourceDeletionLog",
  },
] as const

export type HeavyWorkspaceTable = (typeof HEAVY_WORKSPACE_TABLES)[number]
export type PartitionedWorkspaceTable =
  (typeof PARTITIONED_WORKSPACE_TABLES)[number]
export type WorkspaceAnalyticsHypertable =
  (typeof WORKSPACE_ANALYTICS_HYPERTABLES)[number]
export type NoFkWorkspaceTable =
  (typeof NO_FK_WORKSPACE_TABLES)[number]["table"]
export type WorkspacePurgeTable =
  | HeavyWorkspaceTable
  | NoFkWorkspaceTable
  | PartitionedWorkspaceTable["table"]
  | WorkspaceAnalyticsHypertable
