# Ads operations (ad sync runbook)

Covers the Stage 2 inventory sync (`packages/business/src/ads-sync`, queue `adsSync`, hosted in the `low` worker). Feature behaviour: `docs/ads.md` ("Ad sync").

## Switches (env)

- `ADS_SYNC_ENABLED` (default `true`): the emergency kill switch. False, the minute scanner queues nothing, a queued job does nothing and `ads.syncAdAccount` answers `adsSyncDisabled`.
- Networks: a workspace syncs a network when it resolves the network's credential the way connect and reports do: its credential owner's own one (a reseller tenant's owner, else the workspace owner), else the platform one (`/admin/platform-credentials`). The adapter map names the credential type (Messenger for Meta Ads, Google Ads, TikTok Ads). Presence is cached (an hour when found, a minute when missing) and cleared by every credential save or removal. The minute scanner only skips work when no credential of any network exists anywhere; discovery, passes, "Sync now" and health check the workspace. A workspace whose credential goes away gets its rows parked (no next time) by its next pass or discovery, and the hourly maintenance cancels the jobs left waiting for them.
- No account cap: the budget planner (`ads-sync/cost-model.ts`) gives each active account a cadence while the network's request budget lasts, most recently used first; the rest wait for budget (`health: waiting`).
- `ADS_SYNC_CONCURRENCY` (worker, default 2): parallel jobs; the admission budget, not concurrency, paces provider calls.

## What runs

- `adsSyncScan` (every minute, lock `ads-sync-scan`): queues workspaces due for discovery (every 6 h, or at once after a rediscovery request) and inventory rows that are due, queued rows whose job was lost and running rows whose owner stopped heartbeating (15 min). It does not seed discovery rows: the hourly maintenance does, and so does every rediscovery request for its own workspace. It also counts, per network and **effective credential**, the workspaces syncing through it (`ads:sync:consumers:<network>:<credentialId>`, kept 3 minutes; one grouped query per network): the count the planners read when a pass sets its account's next cadence. Workspaces on another credential (a reseller's own app, a customer's own Google developer token) never share that budget; `AdvertisingAccount.credentialId` says which credential an account is read with. It is written by discovery, corrected by any pass that finds the workspace now reads through another credential, and moved in bulk when an owner's or the platform's credential of the network is saved or removed: the target is computed in SQL from `PlatformCredential` (never from a cache), up to 10 batches of 1,000 inline; rows another transaction holds are skipped, and whatever is skipped or past the cap is continued by the hourly maintenance sweep, so a change always converges within the hour. Both credentials' stored counts are then dropped so the next plan counts again, and a workspace with a moved account that waits with no cadence gets a rediscovery (a pass never replans such an account). An account whose queue job cannot be added is logged (`Ads sync queue job could not be added`) and its pass is queued again on expiry; the rest of the batch continues.
- `adsSyncMaintenance` (hourly at minute 40, lock `ads-sync-maintenance`): seeds and prunes discovery rows, moves accounts still on a credential their workspace no longer resolves, deletes sync jobs older than 7 days and objects tombstoned for more than 90 days, in bounded batches (details below).

## What to watch

- Jobs by state and lag: `GET /v1/ads/sync-health` (`ads.getSyncHealth`) per workspace: `delayed` (a due or requested pass that has not started for 10 minutes, a running pass without a heartbeat for 10 minutes, or a last success more than two periods old), `failing` with `lastErrorCategory`, `passStatus` (`queued` / `running` / `postponed`) and `waitReason` (`budget`, `providerThrottled`, `storeUnavailable`), `lastAttemptAt`, `lastHeartbeatAt`; per network `networkStatuses[].syncStatus` (`on`, `switchedOff`, `noCredential`) and the account listing (`discovery`: status, last attempt and completion, failure category, next attempt); BullMQ counts of the `adsSync` queue. Health shows `delayed` at 10 minutes while the scanner takes a stalled run over only at 15, so a slow page is not cut short; stopping the `low` worker for 10 minutes therefore shows `delayed` on Connections (refreshed every minute while idle) and recovers on its own once it is back.
- Provider calls and throttle %: `ads:throttle:*` gates and the admission counters `ads:sync:budget:*` (Meta, TikTok) and `ads:google:read-quota:*` (Google); a `throttled` category is "later", not a failure.
- Budget use per credential: class ceilings inventory 50%, correction 45%, insights 40%, accelerated 35%, backfill 25% of each network's budget; interactive reads may use all of it. Numbers: `out/plan/ads-stage-2-sync-alerts-plan.md` section 4.4.

## Redis outage

Bulk sync fails closed: every request is refused as `storeUnavailable` and sync pauses for Google, Meta and TikTok until Redis is back (rows are retried by the scanner). Interactive report reads keep today's behaviour. Budget planning keeps working from the last fleet count each worker saw; a worker that never saw one retries later instead of counting the whole fleet itself (only the scanner, or the one worker holding the fill lock, runs that count).

## Ownership parity

`adsSyncService.getOwnershipParity(workspaceId)` compares `AdsAdOwnership` (still the reader) with the inventory per network (Meta and TikTok): ad keys matched, only in ownership, only in inventory, with a different account or a different campaign, and the campaign fallback a fact without an ad key uses (each campaign ownership names with its account: known for the same account, `campaignOnlyOwnership`, `campaignDifferentAccount`). Run it on canary workspaces before any reader is switched in a later change; Google has no ownership rows.

## Status mapping

Google and TikTok status mapping (`status-map.ts`) comes from the docs and is not checked on a real account; check real payloads before relying on `rejected` or `inReview` for those networks.


## How a pass is queued, taken and fenced
- The minute scanner (`adsSyncScan`) queues a due account under a **queue token** and adds one job whose id is made of it: a duplicate job, a late retry or a manual request for the same pass is the same job, and a job whose token is spent claims nothing. A queued pass whose job never claimed it is queued again with the same token after 10 minutes: a vanished job is added again, and a job BullMQ keeps as failed or completed (all attempts failed before the claim, e.g. while the database was down) is retried with its attempts reset, since an add under its id would be ignored; a running pass that stopped heartbeating for 15 minutes is queued under a NEW token, so the stalled worker's write, settlement, lost-access marks and job changes are all refused.
- Discovery is per workspace: every authorization row of a workspace moves together under one token, and each write holds those rows and checks the token.
- A closed gate (budget, kill switch, Redis down) postpones the run (`later`): the account is asked again at the retry time, the waiting jobs stay queued and nothing counts as a failure.
- A cut listing (more than the read bounds) keeps what was read, does not advance `lastSyncedAt` and reads `incomplete` in `ads.getSyncHealth`.

## Maintenance and metrics (`adsSyncMaintenance`, hourly)
Seeds the discovery rows of new connections and removes those of removed ones, drains old jobs (7 days), long-tombstoned objects (90 days) and deleted accounts in bounded batches for up to 20 minutes, then logs `Ads sync fleet metrics` (rows idle / queued / running / parked, due now and how late the oldest is, failing, never synced, stale) and warns when accounts are stale or never synced. It also logs `Ads inventory differs from the ownership table` for a sample of 20 recently synced workspaces (the parity check). A new connection is discovered within the hour.

## Health reads

`ads.getSyncHealth` returns at most `accountsPerNetwork` accounts per network (default 100, at most 500; active first, recently used first; `networkStatuses[].accountsTruncated` says when there are more; `ads.listSyncHealthAccounts` reads every account of a network a page at a time, by id, and is what Connections' "Show all" uses past the cap) and only their sync states. Each builder process shares one workspace's rows for 3 seconds (simultaneous polls wait for one read; a sync request, a cancel or a rediscovery of that process drops it); health itself (delayed, cooldown) is derived from the rows at each read.

## Workspace purge

Every insert path of the inventory and discovery tables holds the workspace purge fence (`workspaceRepository.lockWorkspaceForChildWrite`, a key share on the `Workspace` row taken before the rows it writes): a discovery write, an inventory pass, a "Sync now" job, a rediscovery request and the discovery seeding. Once `purgeStartedAt` is set they write nothing (a pass is dropped, a request answers as not syncable or no connection), so a purge that already drained a table is never refilled. Covered by `packages/database/__tests__/integration/advertising-inventory-sync-control.test.ts` (writers racing a purge on another connection).

## Support procedures

- **"My account is not syncing"**: read `ads.getSyncHealth`. `networkStatuses[].syncStatus` `noCredential` means the workspace resolves no credential for the network (its tenant owner's own app or the platform's; `/admin/platform-credentials`); `switchedOff` means `ADS_SYNC_ENABLED=false`. An account with `waitReason: budget` and no `cadenceMinutes` waits for room in the credential's budget (most recently used accounts first): nothing is broken, it syncs when there is room. `providerThrottled` and `storeUnavailable` are postponements that retry on their own (`nextSyncAt`).
- **Discovery failed** (`discovery.status: failed`): every failure is recorded on the network's discovery rows, also one that names no connection (a temporary error, a missing permission, a closed gate with its `waitReason`) and a Meta listing in which some connections' lists could not be read now (the lists that did come back are written; the network stays `failed` with `transient`, or `throttled` when only closed gates held them), and the listing is tried again within the hour (a closed gate: when it reopens, at least a minute later).  `reconnectRequired` / `notConnected` need the seller to reconnect; `permission` means a permission was not granted (reconnect and allow every requested permission); `throttled` and `transient` retry on their own at `nextAttemptAt` (an hour after a failure). After the fix, `ads.rediscoverAdAccounts` (or the "Check for ad accounts" button) lists again at once.
- **Token revoked / reconnect**: the next pass or listing marks the access paths `lost` (`lifecycle: accessLost`, `reconnectRequired`); Connections keeps showing the account with "reconnect". A connect or reconnect (Meta Ads, TikTok, a Click-to-Message connection, Google Ads whether it finishes in the account picker or on its own) asks for a rediscovery by itself, with no cooldown, so access comes back within a couple of minutes.
- **Account selection changed** (`ads.updateSettings` with `adAccounts`): a rediscovery is asked for at once and replans which accounts sync; unselected accounts become `notSelected` and keep their data. A TikTok rediscovery lists the token's advertisers afresh (`oauth2/advertiser/get`, admitted like every request) and stores the list, so an advertiser shared with the token since the connect appears. The list is stored in the discovery's own claimed transaction and only while the grant it was read with is still the workspace's (same connection, same stored authorization): a reconnect, or a disconnect and connect, during the listing makes the whole result stale, nothing of it is written, and the new grant's own rediscovery lists again.
- **Stuck queue** (`passStatus: queued` with `health: delayed`): check that the `low` worker runs and the `adsSync` queue has workers; the scanner re-adds a lost queue job after 10 minutes and takes over a silent running pass after 15. With the schedule worker stopped nothing is queued at all: every due account reads `delayed` after 10 minutes.
- **Large account** (`health: incomplete`, `lastErrorCategory: tooLarge`): the listing was cut at the read bounds; what was read is kept, `lastSyncedAt` does not move and nothing is tombstoned. Nothing to repair on our side today; reports keep reading the network directly.
- **Rediscovery requests**: a person's request has a 5 minute cooldown per workspace (`adsRediscoveryCooldown` with `retryAfterSeconds`); a request that lands while a listing runs makes it run once more right after (`AdvertisingAuthorizationDiscovery.lastRequestedAt`).

## Needs attention (`adsAttentionScan`, every 2 minutes)

- Emergency off: `ADS_ATTENTION_ENABLED=false` stops the writers and the health scanner (no item opens or resolves), the
  change drains (inventory run, scanner) and the attention part of account deletion (a deleted account's row waits);
  on by default.
- Log lines: "Ads attention health scan finished" (`checked`, `deferred`, `failed`), "Ads attention maintenance
  finished" (`deletedItems`, `deletedEvents`); "Ads attention health check failed; retried later" and "Ads attention
  changes were not applied; the health scanner applies them" carry only ids.
- Metrics: the hourly "Ads sync fleet metrics" line carries `attention` (`openItems`, `pendingChanges`,
  `oldestPendingChangeAgeSeconds`, `dueHealthChecks`, `undispatchedEvents`; null with a warning when they could not be
  read). Due health work and waiting changes should drain within a few runs; a growing `oldestPendingChangeAgeSeconds`
  means the scanner does not run or its gates stay busy.
- Support: an item's history is its outbox rows (`AdsAttentionEvent`), each with `reasonCode` and `source` (which writer
  saw it). Scanner log lines carry `workspaceId`, `network` and `adAccountKey`; "skipped" counts accounts of workspaces
  being purged.
- Upgrade from PR 1 (tables already populated): the `ads_attention` migration only creates the new tables and adds
  three nullable columns to `AdvertisingSyncState` (catalog change, no rewrite or scan); the two billing indexes on
  `AdvertisingAd` are built `CONCURRENTLY` in their own re-runnable migration (`ads_attention_billing_indexes`; an
  invalid index left by a failed build is dropped and rebuilt). There is no backfill: existing accounts get their
  attention rows and failure evidence from their next sync or discovery write (at most about 6 hours).
- Rules and timing: `docs/ads.md`, "Needs attention".

## Needs attention webhooks (`adsAttentionWebhookDispatch`, every 15 seconds)

- Emergency pause: `ADS_ATTENTION_WEBHOOKS_ENABLED=false` (on by default, read with `parseEnvBool`, independent of
  `ADS_ATTENTION_ENABLED`). Paused, nothing is handed off or sealed: the outbox, open storm windows and their members
  wait; deliveries already recorded keep their normal delivery and 6-hour expiry. Set it back (or remove it) to drain
  the backlog under the normal limits (20 openings alone per webhook, account and window).
- One run (lock `ads-attention-webhook-dispatch`, 10 s budget): seals ended windows (3 s), then visits workspaces with
  due outbox rows in id order from a Redis cursor (fairness only; lost = restart from the first), up to 20 rows per
  visit, one transaction per row (statement 5 s, lock 2 s, transaction 10 s). A frozen workspace (blocked owner,
  scheduled deletion) has its due rows pushed back 5 minutes (no attempt spent) and its windows left unsealed; a purging
  one is skipped (the purge drains everything).
- Failures: a row that fails keeps `lastErrorCode` (`statementTimeout`, `lockTimeout`, `handOffFailed`) and retries
  after 5 s doubling to 1 hour; it is never dropped. "Handing an attention transition to webhooks failed; it is
  retried" carries `workspaceId` and `eventId` only.
- Log line per run that did anything: "Ads attention webhook dispatch finished" (`recorded`, `deliveries`,
  `summarized`, `noSubscribers`, `waiting`, `failed`, `frozenWorkspaces`, `sealed`, `emptyWindows`).
- Metrics (hourly fleet line, `attention`): `undispatchedEvents`, `oldestUndispatchedEventAgeSeconds`,
  `overdueSummaryWindows` (unsealed 2 minutes past their end). Alert when the oldest undispatched row is older than
  10 minutes or overdue windows stay above 0 for 2 runs, unless the pause switch is set.
- Support: an outbox row's `dispatchOutcome` (`recorded` / `noSubscribers`) and `dispatchedAt` say what happened; the
  webhook's delivery history shows the deliveries (`event` filter `attention_*`); a summary's members are
  `AdsAttentionWebhookSummaryMember` (`webhooks.listAttentionSummaryEvents`). Retention: summaries and members 30 days
  after they were sealed (unsealed ones never, however long the pause), dispatched outbox rows 7 days.
- Upgrade: two migrations, in order: `ads_attention_webhook_event_types` (three `ALTER TYPE ... ADD VALUE`, must commit
  before any writer uses them) and `ads_attention_webhook_dispatch` (two tables, three nullable columns and one partial
  index on `AdsAttentionEvent`, which is unreleased). Rows already in the outbox before the upgrade have no recipients
  (`recipientWebhookIds` defaults to empty) and end as `noSubscribers`.

