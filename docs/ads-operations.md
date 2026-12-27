# Ads operations (ad sync runbook)

Covers the Stage 2 inventory sync (`packages/business/src/ads-sync`, queue `adsSync`, hosted in the `low` worker). Feature behaviour: `docs/ads.md` ("Ad sync").

## Switches (env)

- `ADS_SYNC_ENABLED` (default `true`): the emergency kill switch. False, the minute scanner queues nothing, a queued job does nothing and `ads.syncAdAccount` answers `adsSyncDisabled`.
- `ADS_INSIGHTS_ENABLED` / `ADS_HOURLY_INSIGHTS_ENABLED` (default `true`): emergency switches of the stored daily and hourly provider numbers (below). False, those passes are retired without reading; the inventory sync keeps running.
- `ADS_INSIGHTS_READ_ENABLED` (default `true`): emergency switch of the report cutover (below) alone. False, every Meta report reads Meta as before and a report snapshot built from stored days is not served again (the read mode is in the snapshot key); the stored rows keep syncing.
- `ADS_CHANGE_FEED_ENABLED` (default `true`): emergency off switch of the Google `change_status` accelerator (below). Off, the scanner queues no poll and a queued poll does nothing; the scheduled inventory passes are unaffected.
- Networks: a workspace syncs a network when it resolves the network's credential the way connect and reports do: its credential owner's own one (a reseller tenant's owner, else the workspace owner), else the platform one (`/admin/platform-credentials`). The adapter map names the credential type (Messenger for Meta Ads, Google Ads, TikTok Ads). Presence is cached (an hour when found, a minute when missing) and cleared by every credential save or removal. The minute scanner only skips work when no credential of any network exists anywhere; discovery, passes, "Sync now" and health check the workspace. A workspace whose credential goes away gets its rows parked (no next time) by its next pass or discovery, and the hourly maintenance cancels the jobs left waiting for them.
- No account cap: the budget planner (`ads-sync/cost-model.ts`) gives each active account a cadence while the network's request budget lasts, most recently used first; the rest wait for budget (`health: waiting`).
- `ADS_WRITES_DISABLED` (default `false`, so writes are on): the emergency switch of every ad write (`ads.updateEntityStatus` today). True, a new write claims and sends nothing (every id `providerUnavailable`); a retry of a key already answered still returns its stored answer; reads, reports, the sync and the recovery job are not stopped.
- `ADS_SYNC_CONCURRENCY` (worker, default 2): parallel jobs; the admission budget, not concurrency, paces provider calls.

## What runs

- `adsSyncScan` (every minute, lock `ads-sync-scan`): queues workspaces due for discovery (every 6 h, or at once after a rediscovery request) and inventory rows that are due, queued rows whose job was lost and running rows whose owner stopped heartbeating (15 min). It does not seed discovery rows: the hourly maintenance does, and so does every rediscovery request for its own workspace. It also counts, per network and **effective credential**, the workspaces syncing through it (`ads:sync:consumers:<network>:<credentialId>`, kept 3 minutes; one grouped query per network): the count the planners read when a pass sets its account's next cadence. Workspaces on another credential (a reseller's own app, a customer's own Google developer token) never share that budget; `AdvertisingAccount.credentialId` says which credential an account is read with. It is written by discovery, corrected by any pass that finds the workspace now reads through another credential, and moved in bulk when an owner's or the platform's credential of the network is saved or removed: the target is computed in SQL from `PlatformCredential` (never from a cache), up to 10 batches of 1,000 inline; rows another transaction holds are skipped, and whatever is skipped or past the cap is continued by the hourly maintenance sweep, so a change always converges within the hour. Both credentials' stored counts are then dropped so the next plan counts again, and a workspace with a moved account that waits with no cadence gets a rediscovery (a pass never replans such an account). An account whose queue job cannot be added is logged (`Ads sync queue job could not be added`) and its pass is queued again on expiry; the rest of the batch continues.
- **Google `change_status` accelerator** (`ads-sync/change-feed/`, table `AdvertisingChangeFeed`, job type `changes`): the same scanner queues, per Google account with a clean inventory pass, a poll that asks Google which campaigns, ad groups, ads and budgets changed in a time window, then reads ONLY those (and what depends on them) again through the normal admission (class `accelerated`) and writes them in one transaction. The scheduled inventory pass stays the source of truth: with the accelerator off, failing or over its limits nothing is lost beyond the scheduled latency.
  - **Windows and watermark**: each poll asks `[completedThrough - 5 min, now - 3 min)` (Google shows a change up to 3 minutes late); `completedThrough` is ours (UTC) and moves only after the window was written or a full pass was asked to cover it. Postponed, refused or failed polls leave it.
  - **Limits**: `change_status` answers at most 10,000 rows; a full list is halved up to 3 times (at most 15 lists), a list still full, a poll over 40 requests or 20,000 resources, a child without its parent, a resource the window named that its targeted read did not return (absence is never read as removal), or a watermark older than 80 days ask for a **reconcile**: `AdvertisingChangeFeed.reconcileAfterGeneration` = the inventory generation read before the window; the account's scheduled pass is made due and the demand clears only when a COMPLETE pass above that generation ended cleanly, and the latest claimed pass is the one that succeeded (a partial pass, or a later pass lost or retired unfinished, leaves it; an account over 10,000 entities per level never gets a complete one, so its demand stays and the accelerator keeps working).
  - **Never beside a full pass**: the write locks the inventory row and is refused while the pass is running or when its generation moved since the poll's first request (the poll tries again in 2 minutes). A resource Google reports `REMOVED` is marked `deleted` by itself; its children are read again, never cascaded.
  - **Cost** (measured, `__tests__/ads-sync-google-changes.test.ts`): an idle poll is 1 SearchStream operation and no entity rows; a changed ad is 4 operations (list, ad, ad group, campaign) and 4 rows against a full pass's 3 operations and every row of the account (561 on an average account, 22,000 on a large one). Operations are the quota unit, so a poll is NOT cheaper than a pass in operations; it is cheaper in rows and much faster to notice. The interval is adaptive: 10 minutes after a poll that found changes, doubling to 240 after empty ones, and no polling when the interval would reach the account's scheduled cadence (it waits for the pass and starts fast again). Polls spend their own slice of the Google cap (10%: Basic 1,200 a day per credential, 120 per workspace) and scheduled inventory is planned against the rest (the slice goes back to scheduled inventory while `ADS_CHANGE_FEED_ENABLED=false`).
  - **Failures** never become permanent: a closed gate or throttle is "later" with its reason; a connection problem is recorded and looked at again in an hour; anything else backs off 5 to 60 minutes. Support reads the row (`lastPolledAt`, `completedThrough`, `lastChangeAt`, `lastErrorCategory`, `waitReason`, `reconcileAfterGeneration`); the public sync health still means "last full pass".
- `adsSyncMaintenance` (hourly at minute 40, lock `ads-sync-maintenance`): seeds and prunes discovery rows, seeds the change feed of Google accounts whose first inventory pass is clean, moves accounts still on a credential their workspace no longer resolves, deletes sync jobs older than 7 days and objects tombstoned for more than 90 days, in bounded batches (details below).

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

## Write history and recovery (`adsChangeRecovery` every minute, `adsChangeRetention` daily)

- `AdsChangeRequest` (one per write call) and `AdsChange` (one per object) are written by `ads.updateEntityStatus`; see "Durable request and history" in `docs/ads.md`. A request `sending` for more than 10 minutes is taken by `adsChangeRecovery` (20 a run, `FOR UPDATE SKIP LOCKED`); it only reads and never sends. A request taken 5 times whose objects still cannot be read ends with those rows `unknown` (`readBackFailed`).
- Support: "my change shows unverified" -> `ads.listChanges --objectId <id>`: `unknown` + `writeUnconfirmed` means a read still showed the old value (it may land later; look at the network's own tool before trying again); `sendAttempted` that stays means the recovery job has not read it yet (or the network cannot be read: check the connection). `recovered` means a later read found the target.
- `adsChangeRetention` deletes answered requests older than 25 months (100 a batch, 20 batches a run, their changes cascade). A key older than that is no longer remembered.
- Workspace purge: both tables are drained (`AdsChange` before `AdsChangeRequest`) and every writer holds the purge fence.
- Spend guard rails: `ads.setSpendGuardRails` (superAdmin / `adsAdmin`) writes `AdsSettings.spendWarningRatio` and `spendMaximums`; every save is an audit entry. A seller says "my budget change was refused with aboveMaximum": read the workspace's maximums (`ads.getSpendGuardRails`); nobody can confirm past it, a superAdmin must raise or remove the currency's maximum. The maximum only guards edits made through `ads.updateEntity` (the Campaigns tab, the API, agents); a budget set while creating an ad in the ad wizards is not checked against it (follow-up). `stale` means the object was changed elsewhere after the preview: preview again.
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


## Stored provider insights (daily and hourly)

Written by the `insightsDaily` and `insightsHourly` sync-state rows of every active account (same scanner, queue and admission as the inventory). Nothing reads them yet: reports keep using the live path and the Redis snapshots until the cutover (next PR).

- **Tables**: `AdvertisingInsightDaily` (TimescaleDB hypertable, 30-day chunks, compressed after 35 days, dropped after 25 months) and `AdvertisingInsightHourly` (7-day chunks, compressed after 35 days, dropped after 90 days), one row per ad and local day or hour (Google hourly: per ad group). Spend and every count are exact; NULL means the network did not send the number, 0 means it sent 0. Reach is stored per day only and is never added up.
- **Coverage** (`AdvertisingInsightCoverage`): per account, grain, level and metric-set version, ONE contiguous interval that every committed chunk read to its end; a chunk and the interval move in one transaction. Hourly coverage stops at the start of the current local hour. A day inside the interval with no row had no delivery; a day outside is unknown. A reader must also cut the interval to the live retention floor (the timescale policies drop whole chunks on their own).
- **Windows**: a first daily read loads 30 days newest first (a run stopped midway is finished by the next one); a routine pass re-reads 3 days; once a day the correction window (Meta 28, Google 30, TikTok 28 days); an absence is bridged up to 30 days (hourly 7), a longer one restarts the interval. Hourly: yesterday and today every run.
- **Replacement**: a read replaces its window; an ad the network no longer returns is removed, an older read never overwrites a newer one (`dataAsOf`), a worker that lost its claim writes nothing.
- **Budget**: insights share the credential's counter with the inventory (class ceilings are stopping thresholds, not allocations), so a workspace plans insights with the `insights` share minus what its inventory plan spends. Daily numbers get their floor (a run every 7 days) before any hourly line gets a cadence; the most recently used accounts get the faster cadences. A line without a cadence waits and is planned again at the next discovery.
- **Support**: no health endpoint yet for these rows (part of the cutover PR). In the database, `AdvertisingSyncState` rows with `kind` `insightsDaily` / `insightsHourly` carry `lastSuccessAt`, `lastErrorCategory`, `waitReason`; `AdvertisingInsightCoverage` carries the interval, `dataAsOf` and `lastCorrectionAt`. `accounts.capabilities.hourlyInsights` is set to `available` by a successful hourly read; nothing sets `unavailable` by itself (an `invalidRequest` is generic): an operator may set it by hand to stop hourly reads of one account. Retention is the timescale policies; check `timescaledb_information.job_stats` for failed compression or retention jobs, as for the message tables.
- **Metric set 1 gaps**: Google has no purchase-category numbers, link clicks, messaging, leads or reach (a second query is needed); hourly has no reach or frequency.

## Reports read the stored days (Meta)

- The ad performance report (and the attributed ads ad level and the Overview chart built from it) reads `AdvertisingInsightDaily` instead of Meta when the account has a daily `ad` coverage of the current metric set, cut in the account's zone, whose interval (after the 25-month retention cut) holds every day of the requested range. Otherwise that account keeps the live read, whole: an account is never half stored. Inactive accounts (`accessLost`, `notSelected`, `deleted`, removed) are always read live.
- Delivery numbers (spend, impressions, clicks, link clicks, conversations started, leads, purchases, purchase value, comments) are the sums of the stored days; ratios are recomputed from them. Reach and frequency are range-unique and stay live: `readAdReach` and `readAccountReach` (`ads:report:reach-ads:*`, `reach-account:*`, 10 minutes, one single-flight read per account and range for every report and page). A temporary failure or a too large read leaves reach null with `insights.reach.source: unavailable` (the report is then fresh for 60 seconds); a lost permission is the report's answer (`reconnectRequired`, `adAccountNotFound`).
- The report cache key carries the read plan (`<account>:s|l`, or `off`): a snapshot built from stored days is never served after the switch is off or the coverage is gone, and a live snapshot never hides new coverage.
- "Updated at" is `insights.delivery.dataAsOf`: the days of the last three are as fresh as the newest chunk's read time; older days the networks may still correct (30 days) are as fresh as `lastCorrectionAt` (never completed: unknown, so delayed); older days are final only if a correction ran after they had left that window (a sync that stopped earlier left them as first read: late, with the time of the last correction). A correction that never completed is unknown: `dataAsOf` null and `isDelayed` true (the page shows a notice with no time). `insights.isDelayed` is true when that read is older than two scheduled passes (at least one hour, six hours with no schedule yet; 48 hours for the correction pass).
- `ads.getSyncHealth` accounts carry `insights` (the `insightsDaily` pass's health, last success, next due) next to the inventory fields.
- Look at it: `SELECT * FROM "AdvertisingInsightCoverage" WHERE "advertisingAccountId" = ...` for what a report can claim; the report's `insights` object for what it did.
- Measured on the scratch database (4 accounts x 200 ads x 760 days, 608,000 rows): one account's 30 days per ad 2.4 ms (24 of 26 chunks excluded), 25 months per ad 48 ms uncompressed and 20 ms compressed, 25 months per day (chart) 27 ms and 26 ms; the index `AdvertisingInsightDaily_account_bucket_idx` serves every plan.
- Schedule/bid support: a seller says "I cannot change the start time": `alreadyStarted` (our own rule, Meta's docs are silent) means it began. "Bid cannot be changed": `bidNotApplicable` = the ad set has no bid cap/cost cap (or the strategy is lowest cost). `tooSoon` on the second time of a schedule is Meta's 30-second slot: check again after the wait. History "We will check" = row `sendAttempted` still open for the recovery job; "Could not confirm" = final `unknown`: read the object in the network.
