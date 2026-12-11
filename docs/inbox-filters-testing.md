# Inbox filters: how to test them

Every layer that covers the conversation-list filters (`docs/inbox-filters.md`), the command for each, and the few checks only a person can make. A layer that was not run is reported as not run, never as passed.

| Layer | What it proves | Needs |
|---|---|---|
| Unit (Vitest) | filter schema, URL state, cursors, toolbar, Tags, funnel and its sections, store | nothing |
| Database (`test:db`) | every filter against real rows, reply state, ordering, markers | PostgreSQL from `.env` |
| API end to end (`scripts/inbox-filters-e2e.mjs`) | the public API, CLI and a member-scoped caller against a running stack | builder, worker, three tokens |
| Browser end to end (Playwright) | the toolbar and popovers in a real browser: URL, back/forward, slow loads, realtime, keyboard, accessibility, screenshots | builder, worker, realtime, PostgreSQL, Redis |
| Human | whether it looks right | a browser |

## Unit

```bash
VITEST_MAX_WORKERS=2 pnpm --filter builder exec vitest run <file>
pnpm --filter @chatbotx.io/business exec vitest run __tests__/conversation-inbox-list.test.ts
pnpm --filter @chatbotx.io/database exec vitest run __tests__/conversation-inbox-list-where.test.ts
```

Playwright specs are named `*.e2e.ts` and are not collected by Vitest (its include pattern is `*.{test,spec}.{ts,tsx}`).

## Database

```bash
pnpm --filter @chatbotx.io/business test:db
pnpm --filter @chatbotx.io/database test:db
```

## API end to end

See the header of `scripts/inbox-filters-e2e.mjs` for the three tokens it needs (`CHATBOTX_API_URL`, `INBOX_E2E_TOKEN`, `INBOX_E2E_CHANNEL_TOKEN`, `INBOX_E2E_MEMBER_TOKEN`). The worker must be running.

## Reviews

Review data is written through the business services, never through a worker handler. `ensureReviewThreads` (`apps/builder/e2e/fixtures/setup.ts`) writes, on the "E2E Pages" Messenger inbox (no integration row): the `Review` rows (`reviewService.upsertFromEvent` / `ensureForComment` / `markDeleted`), the reviewer and commenter contacts, one `review:<id>` conversation per person, and the review message and comments as incoming comments (`messageService.createOrUpdate` with a fixed time, so a rerun finds them again, then `conversationService.recordInboundActivity` and the public `/unread` call). Nothing is enqueued, the ingestion switch is not read and nothing calls Meta. The rows (`REVIEWS` in `e2e/fixtures/environment.ts`): a positive review with two commenter threads, a negative one, one without a recommendation, one known by a comment only (details not received), one first seen through an edit (details, no review message, no thread) and a removed one. The specs and `scripts/inbox-filters-e2e.mjs` prove the requests and the UI against these rows, not the writers; the writers are covered by `apps/worker/__tests__/integration/review-comment.chain.test.ts` and the replies by `review-reply.chain.test.ts` (`pnpm --filter worker test:db review-reply.chain`, one run at a time).

### Review specs (`e2e/reviews.e2e.ts`)

The specs open the review threads the fixture wrote and prove the UI and the requests it makes, not the writers: the Reviews item and its options (list, URL, mutual exclusion with Comments and Messages (a provider AI option included), back / forward, a link with only a recommendation, Unreplied, the row labels, the empty state, the keyboard), the header per state (positive, negative, no recommendation, a commenter's thread, details not received with "First seen", removed; an axe scan of the header), the message actions and the composer. **Nothing is ever sent, liked or hidden:** Like and Hide have no confirmation and enqueue a channel job at once, so the specs only inspect that they are offered; the Delete confirmation dialog is opened and cancelled; the composer is typed into and cleared but Send is never pressed (a send would enqueue `sendChannelMessage`, which cannot be delivered without Meta). The Like / Hide / Delete callbacks and the composer states a fixture cannot make (a disconnected Page, a review the server no longer has, the skeleton) are covered by the component tests `review-message-list`, `review-message-item`, `review-message-input`, `review-header`, `review-thread` and the live header refresh by `chat-realtime.test.tsx`. Baselines (`visual.e2e.ts`, 320 / 768 / 1024 / 1440), added in this change and generated with `E2E_UPDATE_BASELINES=1`: `reviews-menu`, `toolbar-active-reviews`, `review-header`, `review-header-details-missing`, `review-header-deleted` and `review-composer-deleted`; the row of thirteen icons changes `toolbar`, `toolbar-active` and `toolbar-active-bot`. The later move of the Bot item into Messages (twelve icons, a Handled by icon in the header) is listed below.

## Browser end to end (Playwright)

Everything is in `apps/builder`: `playwright.config.ts`, the specs and `e2e/inbox.ts` (the few helpers they share), `e2e/fixtures/` (setup and teardown), `e2e/auth.setup.ts` (signs in once).

### What the suite creates

`pnpm --filter builder e2e:setup` writes to the database the environment points at, through `packages/business` services and the public API (never `db`; the only exceptions are two repository reads / writes the services do not offer: the E2E user lookup and the fixture posts). Everything is namespaced "E2E" and nothing else is read or changed:

- a user `e2e-inbox@chatbotx-e2e.example.test` (verified; the password is described below) and its workspace "E2E Inbox Filters", with one API channel inbox and a workspace token named `e2e-fixtures`;
- tags `e2e-alpha` and `e2e-beta`, one product and one order;
- nine direct conversations (Hana, Eve, Ada, Cleo, Ben, Dan, Live, Ivy, Zed) in the states listed in `e2e/fixtures/environment.ts`, created by sending inbound messages through the API channel so the worker processes them;
- a Messenger inbox "E2E Pages" with two posts and one comment thread under each (Fay, Gus). The provider creates these in production; here they are written through services;
- the marker states the filters read, set every run: Hana's contact has the phone number `PHONE_NUMBER` and nobody else has one (written with `contactService.updateWithInfo`, provenance `providerSynced`; the filter reads `Contact.phoneNumber`, not a message), and Ivy's contact has no email (`null`) and Zed's an empty one (`""`), the two "No email" contacts (every other contact keeps its identifying email); conversations are found by the contact's name, not its email, so these two can lose theirs; Cleo's bot is paused as a member (public API `disable-bot`, "Bot off") and Ada's by a flow (`conversationService.handOffIfBotEnabled`, reason `flow`, "Transferred to human": the public API only pauses as a member, and a real flow needs a bot and a trigger); Fay's post was live and her thread is marked as an order and was privately answered, Gus's post was not live and his thread is not marked (`updateFlowStepState` with `sourcePostLiveState`, `mark-order` / `unmark-order`, `tryMarkPrivateReply`: the provider records the live state and the private reply in production).
- the source states the Source tabs read: two Meta ads, pages, a campaign parameter and a private reply recorded for Eve, Cleo and Ada through the activity services (see "Source tabs" below);

Setup is idempotent: run twice, it reuses the user, workspace, channel, tags, product and order and puts every mutable state (read, unread, assignee, tags) back. The specs avoid opening direct conversations; one opens a comment thread, which marks it read, and the next setup marks it unread again.

**The password.** There is no default password anywhere in the repository. Every setup run sets the E2E user's password to a fresh random value (192 random bits from Node `crypto`); no variable can set a known one. It is written only to the git-ignored `apps/builder/playwright/.auth/fixtures.json`, which the sign-in setup project reads; it is never printed. Setting it on every run means a stale or scrambled password never blocks a run. The password is set through better-auth's internal adapter (the one the product's password reset uses).

`pnpm --filter builder e2e:teardown` leaves no usable login. It disconnects the fixtures' API channel and deletes the fixtures' token, schedules the E2E workspace for deletion with the product's own deletion path (the worker purges it after the grace period and the database cascades its contents), replaces the E2E user's password with a random value that is stored nowhere, revokes the user's sessions, and removes the browser session file and the ids file. The E2E user row stays (account deletion is a separate, mailed flow), but nobody can sign in as it until the next setup sets a new password. A session cookie already issued may still be accepted for up to five minutes (better-auth's cookie cache). Nothing outside the E2E workspace and user is touched.

Re-running: setup after teardown cancels the workspace's scheduled deletion and reuses it (found by owner; the dedicated user only ever has one), creates a new API channel and token, and sets a new password. Setup twice in a row reuses everything and brings the mutable states back. Teardown twice, or without a setup, does nothing the second time. If the worker has already purged the workspace after the grace period, setup creates a new one.

### Environment

| Variable | Default | Meaning |
|---|---|---|
| `E2E_BASE_URL` | `http://localhost:3123` | Origin of the builder. Must be `localhost` or `127.0.0.1`: the suite signs in with a throwaway password. |
| `E2E_REALTIME_HEALTH_URL` | `http://localhost:1999/health` | Where the config checks the realtime gateway. |
| `E2E_UPDATE_BASELINES` | unset | `1` creates screenshot baselines (below). |

### Start the stack

Authentication only trusts the origin the builder is configured with (`packages/auth/src/server.ts`, `trustedOrigins`). A `.env` that points at a tunnel therefore refuses a sign-in from `localhost`. Override the three variables in the process environment of every server you start (variables already in the environment win over `.env` for `dotenv-cli` without `-o`); `.env` itself stays unchanged:

```bash
export E2E_BASE_URL=http://localhost:3123
export BETTER_AUTH_URL=$E2E_BASE_URL NEXT_PUBLIC_BUILDER_URL=$E2E_BASE_URL NEXT_PUBLIC_BROKER_URL=$E2E_BASE_URL
export NEXT_PUBLIC_EDITION=community FORCE_PUBLIC_HTTPS=false

docker compose up -d postgres redis            # if not already running
pnpm --filter builder dev                      # builder, port 3123
pnpm --filter worker dev                       # inbound API messages are processed here
pnpm --filter realtime dev                     # live updates (port 1999)
```

(`.env.example` already uses `http://localhost:3123` and `NEXT_PUBLIC_EDITION=community` for these.)

The suite needs the **community edition** on builder, worker and the fixture scripts. On the cloud edition a new user has no entitlement (the private quota worker publishes it): its first workspace consumption writes a quota row without a status, which blocks the owner, and the worker silently drops the workspace's inbound messages (`withBlockedOwnerGuard`). The fixture scripts refuse to run unless `NEXT_PUBLIC_EDITION=community`.

`FORCE_PUBLIC_HTTPS` must be `false` for the builder (`.env.example` has it off): when it is on, the realtime socket URL is `wss://localhost:3123/ws/...`, which a plain-http localhost cannot serve, and live list updates never arrive.

### Run

```bash
pnpm --filter builder e2e:setup                # fixtures
pnpm --filter builder test:e2e                 # the suite, one worker
pnpm --filter builder test:e2e:ui              # the Playwright UI
pnpm --filter builder e2e:teardown
```

First time on a machine: `pnpm --filter builder exec playwright install chromium`.

### Screenshots

Screenshots depend on the operating system's fonts, so baselines are per platform in `apps/builder/e2e/__screenshots__/<platform>/chromium/...` (`process.platform`). Without a folder for the current platform the 96 screenshot tests (24 per viewport, 4 viewports) are reported as skipped (never as passed) and the rest of the suite runs. Create or refresh them with:

```bash
E2E_UPDATE_BASELINES=1 pnpm --filter builder test:e2e e2e/visual.e2e.ts --update-snapshots
```

Review the images before committing them.

The CI job runs on Linux and therefore skips screenshot assertions until `e2e/__screenshots__/linux` is committed. To create it, run the `E2E (Chromium)` job once with `E2E_UPDATE_BASELINES=1` and the `--update-snapshots` flag (edit the "Run the Playwright suite" step in a throwaway branch), download the `playwright-e2e` artifact's screenshots, and commit them under that folder. Never copy macOS baselines to Linux.

### CI

The `e2e` job in `.github/workflows/ci.yml` runs Chromium on pull requests only (`release.yml` calls `ci.yml` and publishes only when it did not fail, so a flaky browser run must not block a release): it installs Chromium, starts PostgreSQL and Redis with Docker Compose, applies the migrations to that throwaway database, starts builder, worker and realtime, waits for them, creates the fixtures, runs the suite, always runs the teardown, and uploads the report, screenshots, traces and server logs when it fails. Firefox and WebKit are not part of it; run them before a release with `--project` once projects for them exist.

### Accessibility scan scope

The axe scan (`e2e/keyboard-a11y.e2e.ts`) runs all WCAG 2.0/2.1 A and AA rules, with the Tags, Messages menu, Handled by menu, funnel or Source popover open, on the conversation list pane (its toolbar and rows) and the open `[role="dialog"]`. Each included selector must match before the scan runs. A whole-page scan also reports problems that predate the filters and sit outside them, so they are excluded by selector (`.exclude(...)`, no rule is switched off) until they are fixed in their own change:

- the header above the toolbar (the pane's first child) holds the search box, the Handled by icon, Create contact and the funnel (only its unnamed icon buttons, i.e. Create contact, are excluded, by the selector `> div:first-child > button:not([aria-label])`; the Handled by icon and the funnel have names and stay in the scan);
- low colour contrast of the relative times ("24m") in the conversation rows (`.text-neutral-400`);
- 15 `nested-interactive` findings on the app sidebar's buttons (the sidebar is outside the pane).

When one of them is fixed, drop its entry from `PRE_EXISTING_OFFENDERS` in that spec.

### Marker filters (`marker-filters.e2e.ts`)

The Comments and Messages submenus (Messages: All and the three provider AI options, the click on the icon, an old `aiState=paused` link: Messages lit with All selected, still filtering, and dropped when an option is picked) and the header's Handled by menu (All / Bot / Human, the URL, back / forward, keyboard, independence from the Messages options, a `botCategory=human` link), the Phone and Email menus (default selected while off, a click on the icon, both options, switching and turning off, an old `hasPhone=false` link, `hasEmail=false` surviving a reload and back / forward, Phone and Email together; Phone and Email read the contact, so their rows are asserted in full) and the order-mark menu item. No spec covers a member without the `emailAndPhone` permission (the fixture user is the owner); the unit test of the toolbar and of `normalizeInboxUrlFilters` cover it. The matching rows are covered by the database tests. The order-mark spec marks and unmarks Gus's thread and puts it back in a `finally` (through the "More options" menu; the thread shows the "Order created" badge while marked). The Messages menu is checked for its four options in order (All, AI handling, AI turned off, AI handed over). A private reply, a livestream and a paused bot cannot be created by the real providers here; the fixture writes them through services as above, so the specs prove the UI and the request, not the writers. The Messages options read the provider's routing state on the contact's inbox, which the routing webhooks write and cannot run here: `ensureProviderAiThreads` writes, before the direct conversations (so the rows stay the oldest), five contacts through the guarded writer the webhooks use, `aiOff` on an "E2E Routing WhatsApp" inbox (only a WhatsApp take-back records the agent-off reason; Messenger never does) and the others on the "E2E Pages" Messenger inbox (setup deletes the Messenger `aiOff` contact an earlier run seeded, and the specs assert each provider row is listed exactly once) (`PROVIDER_AI_THREADS` in `environment.ts`): `aiOn` (AI handling), `aiOff` (AI turned off), `aiBack` (AI handed over), `aiGuess` (an AI role only inferred) and `aiOld` (a standby that expired 30 hours ago); the last two must appear under no option. Their bots are on, so Handled by Bot lists `aiOn` and Human does not, which is how the specs prove that the option and Handled by combine by AND.

### Date popover (`date-filter.e2e.ts`)

Presets as a draft until "Filter", the calendar range, Updated (the default) and Created (a separate spec applies it with Today), a shared link made in another timezone (the hint names that zone until the range or hours are edited), the hour window set with the keyboard, the 92-day explanation, Clear, "All conversations", the applied range on reopening, back and forward, a shared link (and hours the list would refuse), keyboard open and close, and the popover at 320 px (one month, inside the screen) and 1280 px (two months). The browser runs in UTC (`playwright.config.ts`), so every `from`, `to` and `timezone` is predictable. The fixture conversations are created when the fixtures are set up, and the specs expect that to be today and in the current month (the CI job does so): "Last 60 days", "Today" and the calendar day list them, "Last month" lists nothing. The hour window is checked in the URL and for a list that is not an error, not for rows, because which hour the fixture was created in depends on when it ran. No fixture was added: the date filter reads `firstCustomerMessageAt` and `lastActivityAt`, which the existing conversations have. The preset maths, the day boundaries across daylight-saving changes (New York, Berlin), the limits and the URL rules are Vitest (`date-range-presets.test.ts`, `conversation-filter-url.test.ts`, `date-filter.test.tsx`). The visual baselines `date-<width>.png` pin the browser clock to 10 December 2026 so the calendar month does not change.

### Source tabs (`source-tabs.e2e.ts`)

The Ads and Website tabs and Messages from comments: pick, "Filter", the URL and the rows; "A or B" and "A and B"; "Contains" and "Originated from"; the platform switch dropping the ad picked; Clear then "Filter"; back and forward; a page search by the start of the address; pages and a parameter as one set; the chips; a shared link with ads next to a Comments option; the notes that say what applying turns off; the Ads and Website "Filter" applying both tabs; the tabs with the arrow keys, Home and End, and Escape returning to the icon. The fixture records, through the services the worker's writers call (a provider cannot be run, and the API channel carries neither an ad nor a page), two Meta ads for Eve and Cleo (`ads.one` and `ads.two` of `environment.ts`, each with its own fixed time one minute apart so the rows of the list always come in the same order), a visit of Eve to the pricing and the home pages with a `utm_campaign` parameter and of Cleo to the home page (`webTouchService.resolve` and `contactActivityService.record`), and a private reply from post one to Ada (`recordPrivateReplySource`). They are idempotent, so a second setup changes nothing. Nobody has both ads and only Eve visited both pages, so "A and B" and "A or B" list different rows. The origin is not recorded for anyone, so "Originated from" lists nothing and the specs prove the switch reaches the URL and the request, not the origin writer (the database tests cover that). The visual cases are `source-ads`, `source-website` and `source-messages` at the four widths; the Posts tab baseline `source-<width>.png` changed with the tab bar and the mode switch, so its baselines are regenerated with the new ones (`E2E_UPDATE_BASELINES=1`).

### Tasks (`tasks.e2e.ts`)

The Tasks submenu (All is on by default and never in the URL; Open and Closed in the URL), a click on the icon (unlit: only opens the menu; lit: back to All), a link that spells `resolution=all` out, keyboard use of the menu, a new customer message reopening a completed task (the Closed list loses the row through the realtime message event, the default list has it again), and the "Complete task" wording of the conversation menu. No fixture was added: the specs complete the existing `live` contact through the public API (`conversations.archive`) and give it back (`conversations.unarchive`, plus the reply and read the realtime spec also uses) in a `finally`; `findConversation` lists with `resolution=all` so a conversation left completed by an interrupted run is still found, and the next `e2e:setup` unarchives every completed conversation of the fixture workspace before it checks the contacts. The visual case is the "Tasks menu" screenshot at the four widths; its baselines are created with `E2E_UPDATE_BASELINES=1` like the others.

The reopen rule itself (what reopens, what does not, the concurrent reopen) is proven once, where it lives: `packages/business/src/conversation/__tests__/conversation.service.test.ts` (rule and conditional write) and `packages/business/__tests__/integration/conversation-inbox-state-changed.test.ts` (real PostgreSQL: the stamp advances, concurrent reopens write once, a message dated before the archive and an open conversation change nothing, the reply and SLA window is left alone). The worker (`received-message.test.ts`) and the webchat action (`create-webchat-message-action.test.ts`) prove only their wiring: a new contact message goes through the rule before it is announced, a redelivery, an echo and an activity row do not.

### Not covered by the suite

The Unreplied submenu opening on hover (the specs open it with the keyboard), assignee teams (the fixture has no team), searching tags and posts, the Live now / Past live chips of Source, and the "All conversations (showing N)" tooltip. For the date popover: a timezone other than UTC and a daylight-saving day in the browser (the unit tests cover both), the rows an hour window keeps, and the preset buttons at a fixed clock other than the visual baselines. The Comments and Messages submenus opening on hover (the specs use the keyboard), a member without the `emailAndPhone` permission (the fixture has no such member, and adding one needs a second signed-in user: a seeder change plus a second stored session in `auth.setup.ts`, which is new auth plumbing; the hidden Phone and Email icons, the missing empty slot and the dropped `hasPhone` are covered by the unit tests and by the manual checklist below), the pending and refused states of the order-mark menu item (unit tests), the Origin of an ad or a page (no fixture records one: the origin is written from a contact's first message, which here carries neither), Google ad platforms (the fixture records Meta ads only), the 10-value limit of "A and B" and the 50-value limit of "A or B" (the fixture has two ads and two pages; the unit tests fill the draft past both limits), and the complete-task flows belong to later changes.

### List paging (`list-paging.e2e.ts`)

A list that does not fill the screen: the spec serves the fixture list as two pages (the first with two rows and a next cursor, the second failing once) by rewriting the list request's answers, and checks in a real browser what the component tests can only mock: the list asks for the next page without a scroll, exactly once; a failed page shows the error with Retry in the list's footer and is not asked again by itself; the applied filter stays in the URL; Retry loads the page and nothing more is asked once the cursor is gone. A second test calls the public `GET /v1/conversations/website-sources` and expects the listing, not a "conversation not found": the route must match ahead of `/v1/conversations/{id}`.

### Known behaviour of the fixtures

- Teardown disconnects the API channel and schedules the workspace for deletion; the user stays (nobody can sign in: the password is replaced and the sessions are revoked, although a browser that holds a session cookie together with its signed `session_data` cache cookie keeps working until that cache expires). A later `e2e:setup` cancels the deletion and creates a new channel. A contact belongs to one inbox, so setup deletes the contacts (and with them their conversations) of every API channel but the current one, through the public API, and ingests the direct conversations again on the new channel. This also cleans a workspace that holds leftovers from older cycles. The list renders its rows in a virtualised window (about seven rows at the suite's viewport), so the specs do depend on its length: without that cleanup each cycle would add another "E2E Live" row (the realtime spec writes as that contact on the new channel) and push the oldest fixture contacts out of the window. The screenshots show the toolbar, the menu and the popovers, never rows.
- Creating a contact on a Messenger inbox adds a direct conversation (`packages/business/src/contact/create-with-inbox.ts`), so the two comment authors (Fay and Gus) also have a direct row: each has two rows in the full list and one in each kind, which is what the Comments / Messages spec counts.
- Setup refuses to continue when the E2E user owns a workspace whose name is not the fixture's, and setup and teardown change only the workspace with the fixture's name.

## Checks only a person can make

- The toolbar, its popovers and the empty state look right at 320, 768, 1024 and 1440 px, in the light and the dark theme, against the approved design (the screenshots prove it did not change, not that it is right).
- Tooltips, hover and focus states, and the Unreplied hover menu feel natural with a real mouse and with a touch screen.
- A menu icon (Comments, Messages, Phone, Email, Unreplied, Tasks) shows one layer on hover (the menu, no name tooltip before it), moving along neighbouring icons switches menus without a gap, and Tab onto it shows the name tooltip, which goes away once the menu opens.
- A screen reader reads the "Quick filters" group, the Unreplied menu, Source, Tags and the funnel sensibly (the automated scan checks rules, not wording).
- A member without the `emailAndPhone` permission sees ten icons (the twelve but Phone and Email), no gap where they were, and the remaining icons still spread evenly.
- The wording of every label in the other 20 languages, including the long ones in the icon names ("Phone: No phone number") and the funnel's sections.
- The icon row at pane widths of 20 to 30 percent of the window: equal spacing when wide, icons shrinking to 24 px when narrower, sideways scrolling with the edge fade below that (the row of twelve icons fits from a 1312 px window with the sidebar collapsed and 1520 px expanded at the default pane), neighbouring lit icons still reading as separate buttons with no gap between them, a Tab onto a half-hidden icon scrolling it clear of the fade, no clipped icon; on a touch screen; in a right-to-left language; in both themes; with long translations; the Tags and funnel badges are not clipped by the scroller or the header.
- The open conversation under a filter: with a conversation open (or `?conversationId=` on a reload), apply a filter it does not match: the thread, header, composer and contact panel stay and the URL keeps `conversationId`, but the list has no row for it (and shows the empty state when nothing matches). Open a conversation that is unread, apply Unread, read it: that listed row stays in place with its normal look (selected highlight only, not dimmed). The first part is covered by `toolbar.e2e.ts` ("the open conversation stays in the thread but is not a row of a list it does not match", with the already-read Ben and the Unread filter); the kept-row part has no spec. The component tests (`conversation-list.test.tsx`, `conversation-list-filters.test.tsx`) and the store tests (`chat-store.test.ts`, `get-inbox-initial-state.test.ts`) pin the rule.

## Baselines changed by the Messages / Handled by rework

Regenerate with `E2E_UPDATE_BASELINES=1` (not run here), at 320 / 768 / 1024 / 1440 on darwin:

- changed: `toolbar`, `toolbar-active` and every other shot of the toolbar row (one icon fewer, Messages is a menu item), `toolbar-active-reviews`, `comments-menu` and `reviews-menu` only if their row position moved;
- removed (the Bot item is gone): `toolbar-active-bot-*` and `bot-menu-*`;
- new: `toolbar-active-messages-ai-*`, `messages-menu-*`, `header-handled-by-*` and `handled-by-menu-*`;
- the header in any full-pane shot (the Handled by icon beside the search box).
