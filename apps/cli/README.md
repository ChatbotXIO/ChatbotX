# ChatbotX CLI

CLI for interacting with the ChatbotX API.

Commands are automatically generated from the ChatbotX public API spec — no manual update needed when new APIs are added.

CLI writes execute directly; MCP-only human approval (`x-mcp.hitlPolicy` and `_confirm`) does not gate CLI commands.

---

## Installation

```bash
npm install -g chatbotx
# or
pnpm install -g chatbotx
```

---

## Setup

### 1. Set API Configuration

Before running any command, save your API key and URL:

```bash
chatbotx config set --apiKey <yourApiKey> --apiUrl <yourApiUrl>
```

- `--apiKey` — Workspace API key (found in ChatbotX Settings → Developer → API Keys)
- `--apiUrl` — Base API URL of your instance, e.g. `https://app.chatbotx.io/api`

You can also set them individually:

```bash
chatbotx config set --apiKey <yourApiKey>
chatbotx config set --apiUrl https://app.chatbotx.io/api
```

Or via environment variables:

```bash
export CHATBOTX_API_KEY=your_api_key
export CHATBOTX_API_URL=https://app.chatbotx.io/api
```

For local dev with a self-signed certificate:

```bash
chatbotx config set --allowSelfSignedCert true
# or
export CHATBOTX_ALLOW_SELF_SIGNED_CERT=true
```

### 2. Global Options

Available on every command:

| Option | Description |
|---|---|
| `--apiKey` | Override API key for this run |
| `--apiUrl` | Override API URL for this run |
| `--workspace` | Workspace id sent as `x-workspace-id` (also `CHATBOTX_WORKSPACE_ID`, or `config set --workspace`). Needed when the API key is an account API token (`cbx_acc_…`) acting inside one workspace |
| `--allowSelfSignedCert` | Disable TLS cert validation |
| `--refresh-spec` | Force re-fetch the OpenAPI spec (clears cache) |

---

## Commands

### `config`

```bash
chatbotx config set --apiKey <key> --apiUrl <url>
```

---

### `members`

```bash
chatbotx members list                                # List workspace members
                                                     # [--page --perPage --sort --keyword]
chatbotx members get <memberId>                      # Get workspace member
```

---

### `channels` (dead — do not use)

`channelsPublicRouter` (`/v1/channels/api/*`) is gated by a channel token, not a workspace token, so `isWorkspaceTokenOperation` filters every one of its operations out of the CLI. There is no `chatbotx channels` command; running one silently no-ops (exit 0, no error). Use `chatbotx inboxes list` instead — verified live against a running instance (`chatbotx channels --help` shows no `channels` group at all; `chatbotx inboxes --help` shows `list`).

```bash
chatbotx inboxes list                                # List connected inboxes
```

---

### `me` / `realtime` (mobile app only — not in the CLI)

`/v1/me`, `/v1/me/workspaces`, `/v1/me/device-tokens`, `/v1/me/password`, `/v1/me/web-handoff` and `/v1/realtime/connect-token` act as a signed-in workspace member and need a native mobile app access token (`mobileAppToken` scheme, from `POST /api/auth/mobile/token`). A workspace token has no member identity, so `MOBILE_APP_TOKEN_ONLY_PATHS` (`apps/builder/src/lib/orpc/public-spec.ts`) marks them mobile-only and `isWorkspaceTokenOperation` filters them out of the CLI: there is no `chatbotx me` or `chatbotx realtime` group. Any new mobile-only path must be added to that set, or it surfaces here as a command that always 401s.

---

### `teams`

```bash
chatbotx teams list                                  # List teams
chatbotx teams get <id>                              # Get team
chatbotx teams create --name <name>                  # Create team
chatbotx teams update <id> --name <name>              # Update team
chatbotx teams delete <id>                            # Delete team
chatbotx teams member add <id> --userIds <userIds>    # Add members to team
chatbotx teams member delete <id> --userIds <userIds> # Remove members from team
```

---

### `working-hours` (scope `inbox`)

Weekly schedules used to measure agent reply time within working hours. Intervals are in the workspace timezone: `weekday` 0=Sunday..6=Saturday, `startMinute`/`endMinute` are minutes since midnight, end-exclusive (`24:00` = 1440). A member belongs to at most one schedule. Get user ids from `chatbotx members list`. See `docs/working-hours.md`.

```bash
chatbotx working-hours list                          # List schedules
                                                     # [--page --perPage]
chatbotx working-hours get <id>                      # Get schedule (intervals + memberUserIds)
chatbotx working-hours create --name <name>          # Create schedule
                                                     # [--intervals <json>]  JSON array of {weekday,startMinute,endMinute}
                                                     # [--userIds <json>]    JSON array of user id strings
chatbotx working-hours update <id>                   # [--name] [--intervals <json>] — JSON array of {weekday,startMinute,endMinute}; fully replaces
                                                     # [--dateOverrides <json>] — JSON array of {date,name?,ranges}; fully replaces this schedule's date overrides
                                                     #   (ranges [] = closed all day; a date override wins over a workspace holiday)
chatbotx working-hours delete <id>                   # Delete schedule (members go back to wall-clock timing)
chatbotx working-hours members update <id> --userIds <json>   # JSON array of user id strings; fully replaces members, moves users from other schedules
chatbotx working-hours-holidays list                 # Workspace-wide holidays: dates that replace every schedule's weekly hours
chatbotx working-hours-holidays create --date <YYYY-MM-DD> --ranges <json>   # [--name]; ranges [] = closed all day, else [{startMinute,endMinute}]
chatbotx working-hours-holidays update <id>          # [--name] [--ranges <json>]; the date cannot change (delete + create)
chatbotx working-hours-holidays delete <id>          # Delete a holiday
```

### `response-sla` (scope `inbox`)

How long a customer message may wait for a human reply, counted in the assigned agent's working hours (clock time for unassigned conversations and agents without a schedule). Filter the inbox with `chatbotx conversations list --tags slaBreaching` / `slaBreached`; the share of replies that met it is in `chatbotx analytics human-agent-stats` (`responseSlaMetPercent`). See `docs/working-hours.md`.

```bash
chatbotx response-sla get                            # The policy, or null when none is set
chatbotx response-sla update --firstResponseTargetSeconds <n> --nextResponseTargetSeconds <n|null> --enabled <true|false>  # enabled defaults to true
                                                     # [--breachingThresholdPercent <1-99>] — full replacement; targets are 60..2592000 seconds
chatbotx response-sla delete                         # Stop tracking; open deadlines are cleared
```

---

### `tags`

```bash
chatbotx tags list                                   # Get all tags [--name --folderId --sort]
chatbotx tags create --name <name>                   # Create tag [--folderId --color '#RRGGBB' --position <n>]
chatbotx tags get <idOrName>                         # Get tag
chatbotx tags update <id>                            # Update tag: give at least one of --name, --color '#RRGGBB' (sets it; omit to keep it), --position <n> (display order; later tags shift), --folderId (move it)
chatbotx tags delete <id>                            # Delete tag
```

---

### `custom-fields`

```bash
chatbotx custom-fields list                          # Get all custom fields [--name --folderId --sort]
chatbotx custom-fields create --name <name> --type <type>  # [--description --folderId]
chatbotx custom-fields get <idOrName>                # Get custom field
chatbotx custom-fields update <id> --name <name>     # [--description --folderId]
chatbotx custom-fields delete <id>
```

---

### `bot-fields`

```bash
chatbotx bot-fields list                             # Get all bot fields [--name --folderId --sort]
chatbotx bot-fields create --name <name> --type <type> --value <value> --description <description>
                                                     # [--folderId]
chatbotx bot-fields update --fields <fields>         # Set multiple bot field values, by id or name
                                                     # fields: JSON array of {id,value} or {name,value}
chatbotx bot-fields get <idOrName>                   # Get bot field
chatbotx bot-fields edit <idOrName>                  # [--name --type --description --folderId --value]  PATCH: omitted fields stay
chatbotx bot-fields set <idOrName> --value <value>   # Set one bot field value (PUT /v1/bot-fields/{idOrName})
chatbotx bot-fields delete <idOrName>                # Delete the bot field (definition and value)
chatbotx bot-fields reset <idOrName>                 # Clear one bot field value, keep the field
chatbotx bot-fields operations <idOrName> --operation <operation> --value <value>
                                                     # Same operations as the contact batch, by field type (atomic for increase/decrease/append/prepend)
chatbotx bot-fields bulk-reset --ids <ids>           # Clear up to 100 bot field values by id
```

---

### `contacts`

The `<identifier>` parameter (`packages/business/src/contact/utils.ts` `parseContactIdentifier`, called via `contactService.resolveIdByIdentifier`) requires one of these prefixes — a bare value or unrecognized prefix throws `404 Invalid identifier format`:

| Format | Example | Lookup by |
|--------|---------|-----------|
| `id:<value>` | `id:123456789` | Contact ID |
| `email:<value>` | `email:user@example.com` | Email address |
| `phone:<value>` | `phone:+84708123123` | Phone number |

```bash
# Basic CRUD
chatbotx contacts list                               # [--page --perPage --sort --keyword --contactFilter]
chatbotx contacts search                             # Same filter as `list`, in the request body: use it for long `contactFilter`s (`in`/`notIn` with up to 500 ids per condition) [--page --perPage --sort --keyword --contactFilter --withCount]
chatbotx contacts create --email <email>             # [--phoneNumber --sourceUserId --contactId --firstName --lastName --fullName]  (--fullName is shown as given, instead of first + last; WhatsApp: a phone number, a BSUID in --sourceUserId, or both)
chatbotx contacts count                              # Count matching filter [--page --perPage --sort --keyword --contactFilter]
chatbotx contacts get <identifier>
chatbotx contacts update <identifier>                # [--fullName <name>] (max 200, "" clears; shown instead of first + last); other standard and custom fields have no flags (use the public API)
chatbotx contacts delete <identifier>
chatbotx contacts upsert add <identifier>            # Insert or update by identifier [--firstName --lastName --fullName --email --phoneNumber --avatar --gender]
chatbotx contacts import --fileId <fileId> --channel <channel> --inboxId <inboxId>
                                                     # [--timezone --countryCode]
chatbotx contacts block <identifier>
chatbotx contacts unblock <identifier>
chatbotx contacts filter-fields                      # Field/operator reference for --contactFilter
                                                     # [--surface flowCondition] also lists flow-only fields (isWithinWorkingHours)
                                                     # `pipelineItems` = pipelines + stages and the shapes of `pipelineItem` conditions
                                                     # `contactId` and the channel id fields (whatsappId, whatsappBsuid, messengerPsid, instagramIgsid, ...) list `valueShapes` and, for channel ids, an `identifier` block (channel, normalization, example)
chatbotx contacts ad-referrals <identifier>           # Ads the contact came from [--perPage --cursor]
chatbotx contacts touchpoints <identifier>            # How the contact came in and the tools they took part in, newest first [--perPage --cursor --kinds poll,minigame]
chatbotx contacts broadcasts list <identifier>        # Broadcasts sent to the contact, newest first [--perPage --cursor --search]
chatbotx contacts meta-capi-event add <identifier>    --eventName Purchase --value 19.99 [--currency USD --orderId ORD-1 --inboxId --idempotencyKey]
                                                     # Send a Meta Conversions API signal for the contact (LeadSubmitted: --email or --phone); returns the final status (sent / failed + failureReason); no retry
                                                     # Also: --event purchase|lead (friendly name, instead of --eventName), --orderNumber, --occurredAt (at most 7 days back),
                                                     # --dryRun (check only), --testEventCode (real send to Meta, also shown in Test events; may affect ad measurement). Dry runs and test sends count toward the 5 calls / 10 s limit
chatbotx meta-capi-events get <id>                    # Stored outcome of that event: status, failureReason, sentAt

# Find contacts by id: `contactId` and each channel's id field take exact matches only
# (eq, ne, in, notIn; channel ids also isEmpty, isNotEmpty). Ids are matched after normalization
# (a WhatsApp ID keeps its digits), only against a contact's current id; `in`/`notIn` take up to 500 values.
# ne, notIn and isEmpty also match contacts that have no id on that channel.
chatbotx contacts list --contactFilter '{"operator":"and","conditions":[{"field":"whatsappId","operator":"eq","value":"+84 912 345 678"}]}'
chatbotx contacts list --contactFilter '{"operator":"and","conditions":[{"field":"whatsappBsuid","operator":"in","value":["US.13491208655302741918"]}]}'
chatbotx contacts list --contactFilter '{"operator":"and","conditions":[{"field":"contactId","operator":"eq","value":"123456789"}]}'
# A long `in` list: use `search` with the same --contactFilter (the total is included; pass --withCount false to skip it)
chatbotx contacts search --contactFilter '{"operator":"and","conditions":[{"field":"messengerPsid","operator":"in","value":["psid-1","psid-2"]}]}'

# Discover IDs accepted by contactFilter.commentedOnPost
chatbotx channel-posts list                           # [--limit --search --inboxId --cursor]
chatbotx channel-posts options-by-ids --ids <ids>     # Resolve saved-filter post labels
chatbotx channel-posts list-managed                    # [--channels --inboxIds --authorIds --contentTypes --liveStatus --topicIds --publishedFrom --publishedTo --search --hasComments --shareableOnly --sort --limit --cursor] scope `posts`
chatbotx channel-posts get-managed <id>
chatbotx channel-posts update-managed <id>              # --topicIds replaces the post's topics
chatbotx channel-posts bulk-update-managed --ids <ids>  # [--addTopicIds --removeTopicIds], up to 100 posts, all or nothing
chatbotx channel-posts refresh-managed <id>             # Re-read one post from its channel now; returns the outcome and the updated post
chatbotx channel-posts refresh-metrics --ids <ids>      # Ask fresh counts of up to 50 posts (background, one channel read per inbox)
chatbotx channel-posts get-metrics <id>                 # [--from --to] Daily cumulative total and signed gain of one post (local days, default last 30, at most 366); null = never reported; scope `posts`
chatbotx post-analytics summary                         # [--channels --inboxIds --destinationIds --contentTypes --topicIds --from --to] Gains per metric vs the previous period, posts published, `coverage`
chatbotx post-analytics timeseries                      # [same filters --metric --groupBy none|channel|inbox] Daily gain per local day
chatbotx post-analytics top-posts                       # [same filters --metric --rankBy gained|total --limit] Up to 50 posts
chatbotx post-analytics best-times                      # [--channels --inboxIds --destinationIds --contentTypes --topicIds] Weekday x hour slots; `insufficientData` below 3 posts per slot / 20 overall
chatbotx social-posts get-metrics <id>                         # [--from --to] Metrics per destination of a composed post
chatbotx channel-posts list-authors                   # [--channels --inboxIds] Up to 100 post authors with post counts; pass an id as `list-managed --authorIds`
chatbotx channel-posts list-connections              # Every post channel (messenger, instagram, threads, tiktok) with its inboxes and state `connected|needsReauthorization|disconnected`; an unconnected channel has no inboxes
chatbotx channel-posts list-comments <id>             # [--search --hasPhone --limit --cursor] Comments of one post, newest first
chatbotx channel-posts merge-comments --postIds <ids> # [--search --hasPhone --limit --cursor] Comments of up to 20 posts as one list
chatbotx channel-posts like-comment <id> <commentId> --createdAt <iso> --liked true|false   # Not on Instagram or Threads (409)
chatbotx channel-posts delete-comment <id> <commentId> --createdAt <iso>                    # Not on Threads (409); cannot be undone
chatbotx channel-posts export-comments --postIds <ids> --kind comments|phones|emails   # Returns the CSV in the response; 20000-comment cap (`truncated`)
chatbotx channel-posts export-comments --kind rows [--filters '{"channels":["messenger"],"sort":"newest"}']   # The post list itself, one row per post; 5000-post cap
chatbotx channel-posts start-comment-export --postIds <ids> --kind comments|phones|emails   # Background read of every comment from the channel (no 20000 cap); returns `fileId` (202)
chatbotx channel-posts get-comment-export <fileId>      # Status, rows read, `truncated`, `failureReason` and, once `uploaded`, a 5-minute `downloadUrl`
chatbotx channel-posts sync                             # [--inboxIds] Start syncing posts from the channels; first run loads history
chatbotx channel-posts sync-status                      # [--inboxIds] Where each inbox's post sync stands, last error, re-authorise hint
chatbotx post-topics list|create|update|delete          # Topics that group posts; scope `posts`
chatbotx post-snippets list|create|get|update|delete     # Reusable post text (kind signature, hashtags, text), up to 100; scope `posts`; give a signature id as `signatureId` to `social-posts create` to append it once to the new post's text
chatbotx post-snippets set-default --body '{"snippetId":"123"}'   # The signature new posts start with (`null` clears it; a snippet that is not a signature is 422); the composer preselects it and `create-draft-post` / plan drafts append it unless `signatureId: null` is sent; never added on update, to recurring copies or to feed posts (a feed has its own `signatureId`)
chatbotx post-target-sets list|create|get|update|delete # Saved selections of 1-30 destinations, up to 50, each with its current state (ready, needsReconnect, permissionMissing, inboxDisconnected); scope `posts`
chatbotx social-posts write-with-ai --body '{"mode":"write","brief":"Announce our weekend sale","idempotencyKey":"sale-draft-1","destinationIds":["123"],"hashtags":true,"emoji":true,"variants":2}'   # Suggested post text, nothing saved or published; modes write, rewrite, shorten, expand, tone, fit, firstComment (one short comment under the given `text`), hashtags (only hashtags); the result has `variants` (1 to 3 options, or one per network with `"perNetwork":true` and `providers`/`destinationIds` on two networks), `hashtags` and `text` (= first variant); options hashtags, emoji, callToAction + callToActionText (up to 80 characters); pass `integrationId` + `model` (provider name such as `openai`, or an OpenAI-compatible integration id) to pick the AI model, else the server chooses (the workspace's saved choice for `write`, see `get-ai-choices`, else the default: the Inbox translation model while its integration is still connected, else the first connected AI, else 409 `aiNotConnected` with a `fix`); `previous` (up to 12 earlier texts, oldest first; the last 3 are used) asks for a version that differs from them, use it for Try again; `focus: "opening"` (with mode `rewrite`) returns the whole `text` with only its first sentence rewritten, the rest unchanged; idempotencyKey required (replayed 10 min); 30/min (429 `aiRateLimited`, retry shortly) and 500/day (429 `aiDailyLimitReached`, retry tomorrow) per workspace; one paid model call (a second only when the answer cannot be read, repeats `previous`, or a `rewrite` without `instruction` keeps the text's sentences); with `destinationIds` an edit follows the first destination's page voice and owner instructions
# Posts AI quick start: 1) create an API token with the `posts` scope and set `CHATBOTX_API_KEY`; 2) `chatbotx social-posts ai-status` (what is connected, what to do next); 3) `chatbotx social-posts create-draft-post --body '{"prompt":"..."}'` (a saved draft; it never schedules or publishes)
chatbotx social-posts ai-status   # Run this first: is an AI connected and what can it do (`ai.canWrite`, `canDrawImages`, `canMakeVideo`, `canSpeak`, `canSearchWeb`), which destinations can publish and why one cannot, `limits` (what this server allows: AI calls per minute and day, AI videos per day, longest video, most scenes), `pageProfile` (`building`, `thin`, `failed` (call `rebuild-page-profile`) or `ready`) and `nextSteps` with a link or a procedure each; free, nothing saved
chatbotx social-posts create-draft-post --body '{"prompt":"giới thiệu cà phê muối, đăng tối nay"}'   # One sentence to a SAVED DRAFT: everything is optional (`prompt` omitted = the AI chooses the topic as `auto-draft` does, three paid model calls; 422 `needsBusinessDescription` when the page has too little to choose from; `destinations` ids, names or channel names, omitted = the destinations of the most recent post that are still ready, else every ready one; `when` ISO 8601 with a zone, only the draft's planned time; `media` `product` (default: the product's own image, free, never an AI image), `auto` (that, else a PAID AI image; only when the seller asked for one) or `none`); returns `socialPostId`, `variants`, `mediaFileIds`, `mediaJobId` (the AI image attached later, with `media: "auto"` only), `productId` (the shop product the post is about, when the AI named one; null when an existing draft is returned for your `idempotencyKey`), `suggestedTime`, `missing` (what the seller still has to do, plain sentences: a price left as `[PRICE]`, media a channel needs) and `nextActions`; never schedules or publishes (schedule with `social-posts update --scheduledAt`, publish with `social-posts publish`); `idempotencyKey` and `integrationId` + `model` optional, `aiUsed` says which AI was chosen; an identical call within 10 minutes returns the same draft, two at once make one; 422 `destinationAmbiguous` / `destinationUnmatched` list the valid choices; 409 `aiNotConnected` has a `fix`; paid model calls; scope `posts`
chatbotx social-posts create-draft-post --body '{"prompt":"giới thiệu cà phê muối","language":"ja"}'   # A post for another country: `language` (a BCP-47 code such as `ja` or `pt-BR`) is optional on `create-draft-post`, `write-with-ai`, `suggest-ideas`, `suggest-openings`, `draft-from-idea`, `auto-draft`, `suggest-carousel`, `write-video-prompt`, `create-media` (`image`, `video`), `create-plan` and `create-ai-series` / `update-ai-series` (`null` goes back to the page's); omitted, the AI writes in the page's language (`get-page-profile` `language`), unless the sentence asks for one ("in English"). The draft keeps it (`aiStudio.language`); `get-page-profile` `languages` and `ai-status` `pageLanguages` list the languages the page's posts use
chatbotx social-posts get-ai-choices   # Which AI each Posts job uses now (`write`, `image`, `voice`, `video`), why (`source`: `saved` or `default`) and what it can be changed to (`options`: only connected integrations that can do the job, each with models; `voice` lists voices); `replaced` shows a saved choice whose integration is gone; also in `ai-status` as `aiInUse`; free, nothing saved
chatbotx social-posts update-ai-choices --body '{"task":"image","integrationId":"gemini","model":"gemini-3.1-flash-image"}'   # Choose the AI for ONE job from now on, for the whole workspace (the app, the API and agents share it); 404 for an integration that is not connected, 422 for one that cannot do the job, a model that is not its own, or a voice outside the list (`voice` task: add `"voice":"nova"`); `onlyIfUnset` never overwrites a saved choice; a single call can still override with `integrationId` + `model`; scope `posts`
chatbotx social-posts suggest-ideas --body '{"from":{"text":"salted coffee, new this week"}}'   # Exactly 5 post ideas (each with a `source` and a `brief`), or `needsBusinessDescription: true` with no ideas and no model call when the page has nothing to build from (ask the seller what they sell, call again with `from.text`); `excludeTitles` gets 5 different ones; paid model call with the workspace's own AI integration, nothing saved; `idempotencyKey` and `integrationId` + `model` are optional (an identical call within 10 minutes returns the earlier result; with no AI sent the server uses the workspace's saved choice for `write` (`get-ai-choices`), else the default: the Inbox translation model (only while its integration is still connected and enabled), else the first connected AI, else 409 `aiNotConnected` with a `fix`); 30/min (429 `aiRateLimited`, retry shortly) and 500/day (429 `aiDailyLimitReached`, retry tomorrow) per workspace; scope `posts`
chatbotx social-posts suggest-openings --body '{"idea":{...one item of ideas...}}'   # Exactly 3 opening lines for an idea, or for the seller's own sentence with `{"prompt":"..."}` instead (exactly one of the two, 422 otherwise); pass the chosen line to `draft-from-idea` or `create-draft-post` as `opening`; `previous` gets different ones; same AI choice, key and limits as `suggest-ideas`
chatbotx social-posts create-draft-post --body '{"prompt":"cà phê muối","opening":"Mặn mà mà vẫn ngọt?","format":"thread","threadPieces":4}'   # With a `prompt` only: `opening` is the first sentence of every text word for word; `format` `short`, `long` or `thread` (`threadPieces` 2 to 10, default 3: Threads gets the first piece as the post and the rest as replies, every other network one post with the pieces joined); `signatureId` (omitted = the default signature, `null` = none)
chatbotx social-posts research --body '{"query":"xu hướng cà phê muối"}'   # Only when the seller asks for fresh web information: up to 6 `findings`, each tied to `sources` a connected AI's own web search read (OpenAI, Claude or Gemini, also when another AI writes; with none it is 409 `researchUnavailable`, nothing paid); kept 24 hours: pass `researchId` (and the kept `sourceIds`) to `create-draft-post`, whose result lists the `sources`; findings back general sentences only, never a price, stock, address or promotion
chatbotx social-posts ask-assistant --body '{"messages":[{"role":"user","text":"Tuần này có bài nào đã lên lịch?"}]}'   # The posts assistant: send the visible conversation (1 to 20 turns, 20,000 characters; nothing is stored); it reads destinations and posts, may save up to 3 drafts (`draftIds`) and returns `proposals` (a time or a new text) it did NOT apply: apply one only after the seller agrees, with `social-posts update` and `onlyIfUnchangedSince` = its `updatedAt`; it never publishes, schedules, edits or deletes
chatbotx social-posts draft-from-idea --body '{"idea":{...},"opening":"Cold, creamy, a little salty.","destinations":["instagram"]}'   # One text per channel of `destinations` (ids, page names or channel names; omitted is every ready destination), in each channel's style and limit, plus `missingFacts` (`[NAME]` placeholders left in the text, never invented); optional `format` `short` or `long`; `opening` is optional (omitted: the AI writes its own hook); nothing saved: pass the texts to `social-posts create`; same AI choice, key and limits as `suggest-ideas`
chatbotx social-posts suggest-times [--destination facebook]   # Up to 3 posting times with a `reason` and a `basis` (`history` or `general`); free, nothing scheduled
chatbotx social-posts review-draft --body '{"text":"Salted coffee, [PRICE] this week","targets":[{"destinationId":"123"}]}'   # What would stop the post: `missingFact`, `tooLong`, `mediaRequired`, `channelUnsupported`, each with its `destinationId`; free, nothing saved
chatbotx social-posts auto-draft --body '{"destinations":["facebook"]}'   # Optional `format` `short` or `long`. The AI picks an idea and an opening and writes one text per channel in one call (ideas never come from the shop's catalog), with the first suggested `time` and `missingFacts`; when a destination takes video and no image it also returns `scenes` (3 to 6 suggested video scenes, one more model call; pass them to `create-media`); nothing saved; same AI choice, key and limits as `suggest-ideas`
chatbotx social-posts get-page-profile --destinationId 123   # What the AI understands about one page: `sells`, `voice`, `contact` (each with `value`, `sources`, `editedByUser`), `commonQuestions`, the seller's standing `instructions`, `builtAt` and `status` (`building`: being read for the first time, try again shortly; `thin`: too little to learn from, ask the seller what they sell and send it with `update-page-profile`; `failed`: call `rebuild-page-profile`; `ready`); this call makes no model call itself, but a missing, 7-day-old or failed profile is queued for a background read with the workspace's AI; 404 for a destination of another workspace; free, nothing saved; scope `posts`
chatbotx social-posts update-page-profile --body '{"destinationId":"123","fields":{"sells":"Salted coffee and pastries"},"instructions":["No emoji"]}'   # Correct what the AI understands: each field sent (`sells`, `voice`, `contact`, up to 500 characters) becomes the seller's own and a re-read never replaces it; `instructions` is the WHOLE list of standing notes (at most 20, each at most 120 characters, replaces the current list; `[]` clears it); send at least one of the two, else 422; no model call; 404 for a destination of another workspace; scope `posts`
chatbotx social-posts rebuild-page-profile --body '{"destinationId":"123"}'   # Read the page again in the background (202, `queued: true`; poll `get-page-profile`); edited fields are kept; a read already waiting or running counts as this one, so two calls queue one; 429 `pageProfileRebuildTooSoon` (with a `fix`) when the profile was read less than 10 minutes ago; a paid model call by the worker, refused after the trial expired; 404 for a destination of another workspace; scope `posts`
chatbotx social-posts suggest-carousel --body '{"text":"Salted coffee, [PRICE] this week","photoCount":0}'   # 4 to 8 slides (`headline` up to 60 characters, optional `body` up to 140) for a post text, the `kind` used (`sales`, `educational`, `story`, `fromPhotos`; send `kind` to force one, `fromPhotos` only with `photoCount` 2 or more, then exactly one slide per photo), a `reason` and `missingFacts` (a price or date left as `[NAME]` is a gap, never invented); creates no job and saves nothing, pass the slides to `create-media` with `"kind":"carousel"`; one paid model call (two at most, when the first answer is unusable) with the workspace's own AI integration; same AI choice, key and limits as `suggest-ideas`; scope `posts`
chatbotx social-posts write-video-prompt --body '{"text":"Salted coffee is here, cold and creamy","hasStartImage":true}'   # The shot description an AI video is filmed from (one text call to your AI provider; saves nothing, costs nothing at the video provider); edit it, then pass it as `prompt` to `create-media` with `"kind":"aiVideo"`
chatbotx social-posts list-occasions   # The shop's own dates (at most 50) and `upcoming`: every day AI may write about in the next 90 days (international days, the workspace country's days when it has a list, and the own dates; `date` is YYYY-MM-DD in the workspace's time zone); free, no model call
chatbotx social-posts save-occasion --body '{"name":"Shop anniversary","month":3,"day":5}'   # Add an own date, or change one with `id`; `repeatsYearly` defaults to true, with false send the `year`; 422 for a day the month does not have, 409 `ownDatesLimitReached` at 50; free; scope `posts`
chatbotx social-posts delete-occasion <id>              # Delete one own date; deleting a missing one is not an error; the built-in days cannot be deleted
chatbotx social-posts create-plan --body '{"days":30,"postsPerWeek":3}'   # (optional `startDate` YYYY-MM-DD in the first destination's zone, counted in; omitted starts now so today's remaining times are used; a past day is 422 `planStartInPast`; the plan has `plannedCount`, `requestedCount` and `shortfallReason` `fewFreeDays` when the page's posting times leave fewer free days than asked for) A content plan for the next 7 or 30 days: one line per post with a local `date` and `time` (in the plan's `timezone`, at the first destination's posting schedule, 11:00 when it has none, never at a time already queued), a `format` (`image`, `carousel`, `video`) and an `idea`; a line on an occasion day has `needsInput` to answer; `needsBusinessDescription: true` and no plan when the page has nothing to build from; saves the plan and its lines but drafts, schedules and publishes nothing; paid model call with the workspace's own AI integration, cut off after 2 minutes; an identical call within 10 minutes returns the first plan, a new `idempotencyKey` makes a new one; same AI choice and limits as `suggest-ideas`; scope `posts`
chatbotx social-posts list-plans [--limit 20] [--cursor <nextCursor>]   # The workspace's plans newest first, without their lines, with `status` and `stalled`; `nextCursor` is null on the last page; free
chatbotx social-posts get-plan <id>                     # The plan and all its lines with their `status` (`planned`, `skipped`, `drafting`, `drafted`, `failed`), `stalled` (the worker writing the drafts stopped: call `start-plan-drafts` again) and the `socialPostId` of each draft (null again if the draft was deleted); free
chatbotx social-posts skip-plan-item <id> <itemId>      # Leave one `planned` or `failed` line out; 409 `planItemNotEditable` when a worker holds it or it was drafted; no model call
chatbotx social-posts restore-plan-item <id> <itemId>   # Take a `skipped` line back (`planned` again); 409 `planItemNotEditable` for any other line; no model call
chatbotx social-posts replace-plan-item <id> <itemId>   # Another idea for the same date, time and format, saved on the line; two replaces in a row both run, send the same `idempotencyKey` to retry a lost response; same AI choice and limits as `suggest-ideas`
chatbotx social-posts start-plan-drafts <id>            # Mark the plan `drafting` so one draft is written per `planned` line (409 `aiNotConnected` with a `fix` and nothing starts when no AI is connected; lines that failed for a system cause are written again) (a `ready` plan, or a `done` one with a `planned` line again); one plan per workspace at a time (409 `planDraftsInProgress`), a `stalled` one is released by this call; drafts only, nothing is scheduled or published
chatbotx social-posts create-media --body '{"kind":"video","scenes":[{"text":"Salted coffee is here"},{"text":"Cold, creamy, a little salty"},{"text":"Try it this weekend"}],"voice":false}'   # Queue an AI image (`"kind":"image"` with the post `text`, optional `direction` (hints up to 300 characters the AI folds into its own prompt), optional `prompt` (the whole description; skips the AI prompt and wins over `direction` if both are sent), optional `style` `studio`, `lifestyle`, `flatLay`, `minimal` or `seasonal`, `aspect` 1:1, 4:5 or 9:16; an image the AI refuses on safety grounds fails with `contentRejected`, listing the provider's categories in `errorDetail` when it names any: change the prompt or the picture, it is not retried) or a slideshow video (only when `ai-status` `ai.canMakeVideo` is true, else 501 `mediaKindUnavailable`; 3 to 6 `scenes`, each a sentence up to 120 characters and an optional library image `mediaFileId` or a public image `url` the server downloads for free and uses as a temporary copy removed when the job ends; `attachToSocialPostId` attaches the finished file to a draft even if nobody has it open; `voice` reads it aloud with OpenAI or ElevenLabs, in the workspace's saved voice or the one named in `voiceName` (an OpenAI voice name, or an ElevenLabs `voiceId` from `chatbotx elevenlabs list-voices`; a failed voice-over leaves the video silent and `progress.voiceSkippedReason` of `get-media` says why); `aspect` `9:16` (default, 1080x1920), `1:1` (1080x1080) or `4:5` (1080x1350, Instagram feed); `transitions` and `captions` (both default true) fade between scenes and show each sentence on the picture (with a voice-over, while it is spoken); at most `limits.maxScenes` scenes of `ai-status`, 6 by default); returns an `id`, nothing is saved to a post; one video and three image jobs at a time (409 `mediaJobInProgress`, with a `fix`); the same call repeated within 10 minutes returns the same job, send a new `idempotencyKey` for a new result; scope `posts`  Also `"kind":"carousel"`: 2 to 8 `slides` (each a `headline` up to 60 characters, an optional `body` up to 140 and a background: a library `mediaFileId` or a public image `url` imported for free, like a video scene; a slide with neither gets a paid AI image labelled as AI), one 1080x1350 image per slide in `resultFileIds`, one carousel at a time per workspace; get the slides from `suggest-carousel` AI video: `"kind":"aiVideo"` with `prompt`, optional `startMediaFileId` or `startImageUrl` (a public image address imported for free; never both), `seconds` (default 5), `aspect` (default `9:16`), `audio`, `resolution` (`480p`, `720p` or `1080p`, as `ai-status` `ai.aiVideo.model.resolutions` allows; default `720p`), `watermark` (default false; both default to the video choice of Posts AI in use, see `chatbotx social-posts get-ai-choices` / `update-ai-choices`), `referenceMediaFileIds` / `referenceImageUrls` (reference-to-video: up to `ai.aiVideo.model.maxReferenceImages`, never together with a start image), and `"confirmedCost":true` (required: it is charged to your own Seedance account, longer videos cost more, making it again is charged again). Connect Seedance first (`chatbotx connections create`, provider `seedance`); `social-posts ai-status` `ai.aiVideo` tells whether it can be made and which lengths and frames the model allows. One at a time per workspace (409 `mediaJobInProgress`), `limits.aiVideosPerDay` a day (429 `aiVideoDailyLimit`), 409 `aiVideoNotConnected`; a failed job has an `errorCode` such as `resultUnknown` (may have been charged), `videoTimeout` (still waiting at the provider after 60 minutes), `videoFailed`, `videoModelNotOpen`, `videoAccountOverdue`, `videoQuotaExceeded`, `videoRealFaceRejected`, `videoContentRejected`, `videoStartImageInvalid` (the start picture must be 300 to 6000 px per side, ratio 0.4 to 2.5, under 30 MB), `videoDownloadFailed`
chatbotx social-posts get-media <id>                    # Status (queued, running, ready, failed, canceled), progress (`done` of `total`; `voiceSkipped: true` when a video asked to have a voice-over was made without sound) and, when ready, the library file ids in `resultFileIds` and the same files with their `url`, `name`, `mimeType` and `aiGenerated` in `resultFiles`; a job no worker is finishing reads as failed with `workerUnavailable`
chatbotx social-posts cancel-media <id>                 # Cancel a queued or running AI media job; cannot be undone; a finished job is returned unchanged; allowed after the trial expired
chatbotx social-posts create-ai-series --body '{"topic":"weekly coffee tips","schedule":{"kind":"weekdays","weekdays":[1,3,5],"time":"09:00"}}'   # Start a series: about 24 hours before each slot the AI writes a post as a draft that WAITS for a person; nothing is published or scheduled by the series. `schedule` is `daily`, `weekdays` (0 = Sunday) or `dates` (1 to 60, no monthly kind); `destinations` omitted = the latest post's ready destinations, else every ready one; `timezone` omitted = the workspace's; returns `id` and the next 3 slots in `nextRuns`; 409 `aiNotConnected` and `aiSeriesLimitReached` (10 at once) come with a `fix`; `idempotencyKey` makes a repeat return the same series, and reusing it with a different topic, schedule, time zone or explicit destinations is 409 `socialPostKeyConflict`; scope `posts`
chatbotx social-posts list-ai-series [--limit 20] [--cursor <nextCursor>]   # The workspace's AI series newest first, ended ones included, with topic, schedule, destinations, `state` and `upcoming`
chatbotx social-posts get-ai-series <id>                # One series with its `state` (`active`, `paused`, `ended`) and next slots
chatbotx social-posts update-ai-series <id> --body '{"topic":"new topic"}'   # Change `topic`, `schedule` or `destinations` (the complete new set) of a series that has not ended; omitted fields are kept; 409 `aiSeriesEnded` after the end
chatbotx social-posts pause-ai-series <id>              # Stop preparing posts; slots that pass meanwhile are not made up; posts already prepared keep waiting; allowed when the plan has expired
chatbotx social-posts resume-ai-series <id>             # Start a paused series again from its next slot after now
chatbotx social-posts end-ai-series <id>                # End the series for good; cannot be undone (an ended series cannot be reopened); posts already prepared are kept; ending an ended series returns its state; allowed when the plan has expired
chatbotx social-posts list-ai-series-runs <id> [--limit 30] [--cursor <nextCursor>]   # What happened to each slot, newest first: `outcome` `prepared` (a post waits for approval), `approved`, `rejected`, `expired`, `prepareFailed` (`errorCode`) or `missed`, with `socialPostId` and `needsMedia`
chatbotx social-posts list-awaiting-approval [--state pending|expired] [--limit 30] [--cursor <nextCursor>]   # `nextCursor` is one opaque string, send it back unchanged as `--cursor`; each post also has `factsChanged` (the product it names changed since it was written). The posts an AI series wrote that wait for a person, soonest planned time first, each with `approvalState` and `approvalSlotAt` (`pending`: the time is ahead, default; `expired`: it passed unapproved); read-only, there is no approve command: a person approves in the Posts page, and these posts answer 403 `needsHumanApproval` to schedule or publish by token; pages share no row
chatbotx social-posts create --body '{"text":"Sale starts today","targets":[{"destinationId":"123"}],"idempotencyKey":"sale-1"}'   # Create a draft (publish at once with `"publish":"now"`, or schedule with `"scheduledAt"` / `"queue":"next"`; `"plannedAt"` only remembers a time on the draft for the calendar, nothing is scheduled) for one or more destinations (a target gives either `destinationId` from `post-destinations list` or an `inboxId`); scope `posts`; `idempotencyKey` makes it safe to repeat
chatbotx social-posts list                           # Composed posts, newest first (filters: providers, destinationIds, inboxIds, statuses, bucket, topicIds, from, to, search)
chatbotx social-posts counts                         # [--providers --destinationIds --inboxIds] How many posts each state holds: drafts, scheduled, published, needsAttention, all; `list --bucket <state>` returns exactly those posts
chatbotx social-posts get <id>
chatbotx social-posts update <id> --body '{"text":"New text"}'   # Draft or scheduled posts only; `targets` replaces the destinations
chatbotx social-posts delete <id>                    # Deletes a draft; cancels a scheduled post (waiting destinations become cancelled, queue times freed). With `--removeFromChannels true` it instead takes the published destinations down from their networks (Facebook, Threads; Instagram has no delete and answers `unsupported`): per destination `queued` / `removed` / `unsupported` / `notPublished`, repeat-safe, refused (402) when the plan expired; `removedAt` or the destination error tells the result
chatbotx social-posts reschedule <id> --body '{"scheduledAt":"2026-12-01T09:00:00+07:00"}'   # Move waiting destinations (`targetId` for one): `scheduledAt` (ISO 8601 with offset, 2 min to 1 year ahead, optional `timezone`) | `queue` ("next" | "top") | `timezone` alone | `unschedule: true` (back to a draft); all or nothing, 409 when a destination is about to publish
chatbotx post-destinations list                          # Where a post can go: connected Facebook Page, Instagram and Threads inboxes (published with the inbox's own token) and TikTok accounts, grouped by network with `state` (ready | needsReconnect | permissionMissing | inboxDisconnected) and missing permissions (filters: providers, states); scope `posts`; a reconnect is done by a person in the app
chatbotx post-destinations get <id>
chatbotx post-destinations recheck-permissions            # [--ids <ids>] Re-read, in the background, the publishing permissions the platform reports for Facebook Pages and Instagram (Facebook Login) destinations (others are `skipped`; checked in the last 10 minutes = `fresh`); then read `post-destinations list`; scope `posts`
chatbotx post-destinations posting-schedule get <id>      # Weekly posting times (the queue) of a destination
chatbotx post-destinations posting-schedule update <id> --body '{"timezone":"Asia/Ho_Chi_Minh","slots":[...7 days...]}'   # Replace the times and re-seat the queue (all or nothing); reports moved and detached posts
chatbotx post-destinations publishing-settings get <id>   # TikTok: the creator's nickname, allowed privacy levels, disabled interactions and longest video (read live; `options.privacyLevel` must be one of them)
chatbotx post-destinations free-slots list <id> --limit 5  # The next free posting times (what `queue: "next"` would take)
chatbotx social-posts update <id> --body '{"targets":[{"destinationId":"123","options":{"coverMediaFileId":"<fileId>"}}]}'   # Video cover per destination: `thumbOffsetMs` (Instagram reel, frame in ms), `coverTimestampMs` (TikTok, frame in ms), `coverMediaFileId` (Instagram reel or Facebook feed video: a ready library image; Instagram needs JPEG up to 8 MB; wins over the frame on Instagram); TikTok refuses `coverMediaFileId` (`optionsInvalid`); a bad image is the issue `coverImageInvalid`
chatbotx social-posts update <id> --body '{"targets":[{"destinationId":"123","options":{"topicTag":"Summer sale","replyControl":"followers_only"}}]}'   # Threads settings on any type: `topicTag` (1-50 chars, no . or &) and `replyControl` (everyone | accounts_you_follow | followers_only | mentioned_only); Instagram image/carousel/reel take `collaborators` ("shop_a, shop_b", at most 3 usernames; not a story) and `paidPartnership` (true | false; only an account connected through a Facebook Page); an Instagram reel takes `trialReel` (off | MANUAL | SS_PERFORMANCE; not together with `collaborators`)
chatbotx social-posts update-ai-studio <id> --body '{"guided":null}'   # What the Posts AI screens keep about a DRAFT (`aiStudio` on the post): `guided` (guided-flow step and choices; set = listed under "In progress", `social-posts list --aiStudio guided`), `prompt`, `productId`, the media jobs it waits on (`mediaJobId`, `carouselJobId`, `videoJobId`, `aiVideoJobId`) and `aiFilled`; a key left out is kept, `null` removes it (`guided: null` + `expectGuidedSavedAt`, or a job id `null` + `expectJobIds`, removes it only if unchanged); 409 `socialPostNotDraft` when setting on a non-draft, 422 over 64 KB; cleared when the post is scheduled or published; does not change `updatedAt`; free, no model call
chatbotx social-posts duplicate <id>                 # A new draft with the same content, destinations, files and topics
chatbotx social-posts set-recurrence <id> --body '{"rule":{"frequency":"weekly","interval":1,"weekdays":[1],"timeOfDay":"09:00","timezone":"Asia/Ho_Chi_Minh","startsOn":"2026-12-01","end":{"kind":"never"}}}'   # Make a draft repeat: it becomes a template (never published itself) and a copy is scheduled at each run; or pass `recurrence` to `create`
chatbotx social-posts list-occurrences <id>          # [--limit --cursor] The runs of the series newest first: created (post id + status) | excluded | missed | skipped
chatbotx social-posts skip-occurrences <id> --body '{"dates":["2026-12-25"]}'      # Skip runs on local dates (`recurrence.upcoming[].date` of `get`) without pausing; undo with restore-occurrences
chatbotx social-posts restore-occurrences <id> --body '{"dates":["2026-12-25"]}'
chatbotx social-posts pause-recurrence <id>          # Stop making copies until resumed (runs during the pause are not made up); allowed when the plan expired
chatbotx social-posts resume-recurrence <id>
chatbotx social-posts end-recurrence <id>            # End the series for good; the copies already made stay
chatbotx social-posts publish <id>                 # Publish a draft now on every destination (each target goes pending, then published | failed | needsReview; poll `get`)
chatbotx social-posts retry-target <id> <targetId>  # Publish one failed or needsReview destination again; when its first post is out, resumes at the first part not published (optional `partId`), never reposting the head
chatbotx social-posts remove-target <id> <targetId>  # Take one published destination down from its network, leaving the others published (`social-posts delete <id> --removeFromChannels true` removes every destination)
chatbotx social-posts resolve-target <id> <targetId> --body '{"outcome":"published"}'   # Settle a needsReview destination: "published" (you saw it on the network) or "retry"; with parts it acts on the first part not published (`partId` optional)
# Threads destinations take `parts` and `firstComment`, Facebook and Instagram destinations take `firstComment` only (never on a story), in `create`/`update` targets, e.g. {"destinationId":"123","parts":[{"text":"2/"},{"text":"3/"}],"firstComment":{"text":"Link: ..."}}; `content-types` lists which networks support them
chatbotx social-posts validate --body '{...}'        # Every issue per destination (text length, files, formats, account status) without saving
chatbotx social-posts preview --body '{...}'         # The normalised content per destination with character counts and issues (add `"signatureId"` to see the text a create with that signature will store)
chatbotx social-posts content-types                  # What each network accepts: types, file limits, text limit, settings, daily limit
chatbotx social-accounts list                          # TikTok accounts connected for publishing with destinations, status, missing permissions (Facebook, Instagram and Threads publish with their inbox token: see `post-destinations list`); scope `posts`; connecting is done by a super admin in the app (a browser login)
chatbotx social-accounts get <id>
chatbotx social-accounts verify <id>                   # Prove the stored token still works; a rejected token sets `needsReauth`
chatbotx social-accounts sync-destinations <id>        # Re-read a TikTok login's destinations from the platform
chatbotx social-accounts disconnect <id>               # Remove a TikTok publishing login and its stored tokens

# Imports & exports
chatbotx contacts import-template                    # CSV template as text [--language]
chatbotx contacts imports-upload-url --fileName <name> --mimeType <mime> --fileSize <bytes>
                                                     # Returns fileId + presigned PUT URL
chatbotx contacts imports-files-headers <fileId>      # Column headers + suggestedColumnMap (spread into contacts import)
chatbotx contacts imports                            # [--page --perPage --status --keyword --sort]
chatbotx contacts find-by-imports <id>                # Get one import job
chatbotx contacts export --fields <fields>            # [--contactIds --exportAll --filter]
chatbotx contacts find-by-export-files <fileId>       # Poll export status/download URL
chatbotx contacts export-files                        # Past exports, kept 7 days [--perPage --cursor]

# Bulk
chatbotx contacts bulk-tags --contactIds <contactIds> --tags <tags>
chatbotx contacts bulk-tags-remove --contactIds <contactIds> --tags <tags>
chatbotx contacts bulk-delete --contactIds <contactIds>
chatbotx contacts bulk-sequences --contactIds <contactIds> --sequenceIds <sequenceIds>
chatbotx contacts bulk-sequences-remove --contactIds <contactIds> --sequenceIds <sequenceIds>
chatbotx contacts bulk-tags-by-stats --source <broadcast|sequenceStep|commentAutomation> --eventType <event> --tags <tags>  # + --broadcastId | --sequenceId --stepId | --automationId

# Tags
chatbotx contacts tags list <identifier>             # Get all tags on a contact
chatbotx contacts tags update <identifier> --tags <tags>  # Replace all tags on contact
chatbotx contacts tag add <identifier> --tagIds <tagIds>
chatbotx contacts tag delete <identifier> --tagIds <tagIds>
chatbotx contacts by-name add <identifier> --tags <tags>  # Add tags by name (creates missing ones)
chatbotx contacts by-name delete <identifier> --tags <tags>  # Remove tags by name (nothing is created)

# Custom fields
chatbotx contacts custom-fields list <identifier>    # Get all custom fields from contact
chatbotx contacts custom-fields update <identifier> --operations <operations>
                                                     # Batch by field type: set, append, prepend, increase, decrease, clear, formula,
                                                     # setNow, dateExpression, addMinutes, addHours, addDays (all-or-nothing)
chatbotx contacts custom-field get <identifier> <idOrName>
chatbotx contacts set-custom-field <identifier> <idOrName> --value <value>   # Set one custom field
chatbotx contacts custom-field delete <identifier> <idOrName>                # Clear ONE custom field
chatbotx contacts clear-all-custom-fields <identifier>                       # Clear EVERY custom field

# Notes
chatbotx contacts notes list <identifier>
chatbotx contacts notes update <identifier> <noteId> --text <text>
chatbotx contacts note add <identifier> --text <text>
chatbotx contacts note delete <identifier> <noteId>

# Sequences
chatbotx contacts sequences list <identifier>
chatbotx contacts sequences update <identifier> --sequenceIds <sequenceIds>  # Replace subscriptions
chatbotx contacts sequence add <identifier> --sequenceIds <sequenceIds>
chatbotx contacts sequence delete <identifier> --sequenceIds <sequenceIds>

# Channel identities
chatbotx contacts inboxes list <identifier>          # List per-channel contact-inbox connections
chatbotx contacts refresh-profile add <identifier>   # [--contactInboxId]  Re-read the profile from the channel; default: the most recently active channel that supports it. Also re-reads follow facts (Instagram, Zalo, Zalo personal) into `profileFacts`

# Messaging & Automation
chatbotx contacts messages list <identifier>         # [--perPage --cursor]  perPage default 20, max 50
chatbotx contacts message get <identifier> <messageId>
chatbotx contacts message send <identifier>          # [--text --files --mediaFile --mediaFileId --mediaFileIds
                                                     #  --products (JSON catalog products; ids from `products sendable`)
                                                     #  --channelPost (JSON {"channelPostId"}; id from `channel-posts list-managed --shareableOnly true`)
                                                     #  --attachments (JSON array, 1-10, in order, with or without --text: [{"uploadId"},{"mediaFileId"}]; uploads from `messages attachment-upload create`)
                                                     #  --flowId --nodeId --inboxId --clientId
                                                     #  --replyToMessageId --replyToMessageCreatedAt --isPrivateReply]
chatbotx contacts flow add <identifier> --flowId <flowId>  # [--inboxId]
chatbotx contacts auto-replie add <identifier> --keyword <keyword>  # [--inboxId] (group name is singular — CLI-generated, not a typo)

# Coupons
chatbotx contacts coupons list <identifier>          # List coupons issued to contact
```

---

### `conversation-intelligence`

Settings are workspace-wide; changing them requires `settings` scope and a full token. Enabling starts at the server activation boundary and never backfills old messages.

`orderedModels` selects the model for each provider. Connected providers participate in catalog order, with AI Platform first when available. The 20-entry limit includes Platform. Each analysis has up to three attempts. Moving or accepting all occurrences redirects the source issue to the target. A split must leave at least one occurrence on the source.

```bash
chatbotx conversation-intelligence settings
chatbotx conversation-intelligence models
chatbotx conversation-intelligence settings-update --body '{"expectedVersion":0,"enabled":false,"idleSeconds":600,"intents":[],"orderedModels":[],"reasoning":"low"}'
chatbotx conversation-intelligence disable --body '{"expectedVersion":1}'
```

Conversation operations require `inbox` scope. Read the current analysis/preview first; pass its episode and revisions when confirming a paid analysis request. Repeated requests share the automatic worker's lease and three-attempt budget; once all three attempts are spent, a new request starts another three. Evidence is returned only while the original message remains accessible and unchanged.

```bash
chatbotx conversations intelligence list --id <conversation-id>
chatbotx conversations analyze add --id <conversation-id> --body '{"episodeId":"<episode-id>","expectedSourceRevision":1,"expectedSettingsVersion":1}'
chatbotx conversations evidence get --id <conversation-id> --reference-id m1 --analysis-id <analysis-id>
```

History, issue operations and reports share the UI business services. Issue commands require the current version, an audit reason and a fresh `operationId` UUID; retry only the identical payload with that UUID. Verification requires source evidence. Reports need `analytics` scope and return 28 cards with workspace timezone and previous-period comparison; the range may start at most 2 years back.

```bash
chatbotx conversation-intelligence capabilities
chatbotx conversations history list --id <conversation-id>
chatbotx conversations versions list --id <conversation-id> --episode-id <episode-id>
chatbotx conversations analysis list --id <conversation-id> --analysis-id <analysis-id>
chatbotx conversations issues list --id <conversation-id>
chatbotx conversations issue get --id <conversation-id> --issue-id <issue-id>
chatbotx conversations events list --id <conversation-id> --issue-id <issue-id>
chatbotx conversations command add --id <conversation-id> --body '<issue-command-json>'
chatbotx conversation-intelligence reports --from 2026-12-01T00:00:00Z --to 2026-12-08T00:00:00Z
chatbotx conversation-intelligence reports --from 2026-12-01T00:00:00Z --to 2026-12-08T00:00:00Z --summary-only true
chatbotx conversation-intelligence reports-findings --from 2026-12-01T00:00:00Z --to 2026-12-08T00:00:00Z --limit 25 --sort latest
# Repeat with --cursor <nextCursor> until null, even after an empty page.
chatbotx conversation-intelligence reports-export --from 2026-12-01T00:00:00Z --to 2026-12-08T00:00:00Z
chatbotx conversation-intelligence reports-layout
chatbotx conversation-intelligence reports-layout-update --body '{"expectedVersion":0,"order":["O1","O2"],"hidden":["C7","C8"],"colors":{}}'
chatbotx conversation-intelligence reports-layout-reset --body '{"expectedVersion":1,"scope":"colors"}'
```

The report layout (card order, hidden cards, chart colours) is shared by everyone in the workspace; pass `version` from `reports-layout` as `expectedVersion`, and on a `layoutConflict` re-apply the change on top of the returned layout. Saving or resetting requires the `customizeConversationReports` member permission; `reports-export` requires `exportConversationReports`.

Use `sort=priority` on every issue page for urgent issues first. Current issues are open and unresolved. Resolved outcomes take precedence over manual state. Each card's `change` says how it compares with the previous period: percent, points (pp) for rates, new when up from zero, or unavailable (current-state cards). B4 includes contact and conversation IDs, finding code and title when available. CSV appends previous, change, changeKind and these four finding columns. Analysis details support MIXED sentiment, improvements and structured evaluation results (PASS, FAIL, NOT_APPLICABLE, INSUFFICIENT_EVIDENCE), finding codes and root causes. Historical results can omit the new fields.

Issue lists default to `section=all`. Page independently using `section=issues` with `before=nextCursor` and `section=commitments` with `commitmentsBefore=nextCommitmentsCursor` (500 standalone commitments per page). Continue until each cursor is null, including on empty pages. The optional Inbox field `intelligence.stale` flags a previously valid analysis after new messages or settings changes. Outcome and priority filters use that last valid result.

`conversations.list` additionally accepts `intelligenceOutcomes`, `intelligencePriorities`, and `needsAttention`; all groups combine with existing Inbox permissions and filters. `before` is the nextCursor from history/versions/issues/events. CSV export returns filename, contentType and content; current-state cards have no historical comparison. Reports reject datasets over 10,000 rows rather than return truncated totals.

Call summaries can opt into this model/reasoning policy with `useWorkspaceSettings: true` on `whatsappCalls.generateSummary`; omit `provider` in that mode. Existing provider-based calls retain their behavior.

### `conversations`

```bash
chatbotx conversations list                          # [--botCategory --assignedId --channel --keyword
                                                     #  --botEnabled --tags --contactFilter --cursor --perPage --sort --view
                                                     #  --kind --recommendation --replyState --order --resolution --inboxIds --tagIds --tagMatch --excludeTagIds
                                                     #  --untagged --assignedIds --hasOrder --orderStatuses --excludeOrderStatuses
                                                     #  --postIds --excludePostIds --postSourceMode
                                                     #  --adIds --adProviders --adMatch --adRelation
                                                     #  --websiteUrls --websiteParams --websiteMatch --websiteRelation
                                                     #  --hasPhone --hasEmail --orderMarked --privateReplyStatus --postLiveState --aiState --providerAiState
                                                     #  --dateField --from --to --hourFrom --hourTo --timezone]
                                                     # Open conversations by default; filters combine with AND; perPage default 20, max 500 (see docs/inbox-filters.md)
                                                     # --hasPhone / --hasEmail (the contact's phone / email field is present or empty) / --orderMarked true|false  --privateReplyStatus sent|notSent  --postLiveState live|notLive
                                                     # --aiState handling|paused|turnedOff|handedOver (not with --botCategory / --botEnabled)
                                                     # --providerAiState handling|turnedOff|handedOver (the channel provider's business AI on WhatsApp / Messenger; combines with --aiState, --botCategory, --botEnabled)
                                                     # --dateField created|updated needs --from and --to (ISO 8601 date-time with Z or an offset, to exclusive; updated spans at most 92 days);
                                                     #   an hour window needs --hourFrom, --hourTo (0-24) and --timezone (IANA name), at most 92 days
                                                     # --kind direct|comment|review  --recommendation positive|negative|unknown (review threads only; implies kind review)
                                                     # --replyState unreplied|readNoReply  --resolution open|closed|all
                                                     # --order waitingLongest needs --replyState; a --cursor only works with the --order it came from
                                                     # Id filters are repeated flags: --inboxIds <id> (ids from `inboxes list`), --tagIds <id> --tagIds <id> (ids from `tags list`),
                                                     #   --assignedIds u_<userId> --assignedIds t_<teamId> --assignedIds unassigned,
                                                     #   --postIds <id> (ids from `channel-posts list-managed`; up to 20)
                                                     # Source filters (direct conversations of customers who came from an ad / page / post):
                                                     #   --adIds <adId> (ids from `ads referral-ads`) or --adProviders meta|google, with --adMatch any|all (`all` takes at most 10 values) and --adRelation touch|origin;
                                                     #   --websiteUrls <page URL> and --websiteParams utm_campaign=<value> (values from `conversations website-sources`), with --websiteMatch any|all (`all` takes at most 10 values, pages and parameters together) and --websiteRelation touch|origin;
                                                     #   --postSourceMode privateReplyDm --postIds <id> = customers who received a private reply from the post
                                                     # --tags is a repeated flag: --tags slaBreaching --tags unread (a JSON array also works: --tags '["unread"]')
                                                     # --contactFilter is the JSON of the criteria object; invalid JSON is rejected (422)
                                                     # --status and --sort are deprecated: accepted and ignored
                                                     # --view compact drops ad attribution and thread-control metadata from contactInboxes (default full)
chatbotx conversations get <id>
chatbotx conversations participants list <id>   # [--perPage --cursor] members who replied, newest first (see docs/inbox-participants.md)
chatbotx conversations website-sources --referenceType webPage|webParam   # [--search --perPage --cursor] pages (`https://host/path`) or campaign parameters (`utm_source=value`) visitors came through, oldest recorded first; --search is an anchored prefix of the stored value (the scheme is optional, the case of the scheme and host does not matter, the path is matched exactly, a parameter name is case-insensitive, a Unicode host matches once complete); the values feed `conversations list --websiteUrls / --websiteParams` (see docs/inbox-filters.md)
chatbotx conversations assign add <id> --assignedId <assignedId>  # null clears the assignee
chatbotx conversations archive add <id>
chatbotx conversations unarchive add <id>
chatbotx conversations read add <id>
chatbotx conversations unread add <id>
chatbotx conversations follow add <id>
chatbotx conversations unfollow add <id>
chatbotx conversations enable-bot add <id>
chatbotx conversations disable-bot add <id>          # optional --body '{"botPauseDuration":{"unit":"hours","amount":2}}' (unit minutes|hours|days, or {"unit":"forever"}; max 365 days). Omitted = 24 hours and never shortens a pause already running
chatbotx conversations mark-order add <id>          # comment conversations only: mark as an order created (idempotent; 422 orderMarkNotSupported on any conversation that is not a post comment thread: direct, email or review); returns orderMarkedAt
chatbotx conversations unmark-order add <id>        # reverse mark-order (idempotent); returns orderMarkedAt: null
chatbotx conversations sync-message add <id>       # [--contactInboxId] re-read Messenger/Instagram history (90 days) and store missing messages; 409 while one runs

# Messages
chatbotx messages attachment-upload create --fileName <name> --mimeType <type> --size <bytes>  # Step 1 of sending a file (max 50 MB): returns uploadId, uploadUrl, contentType.
                                                     # Step 2: PUT the bytes to uploadUrl within 5 minutes with exactly that Content-Type. Step 3: send within 24 hours with `conversations message send <conversationId> --attachments '[{"uploadId":"<id>"}]'` or `contacts message send <identifier> --attachments ...` (422 attachmentUploadInvalid with data.uploadId/data.reason when it cannot be sent)
chatbotx conversations messages list <conversationId>  # [--perPage --cursor]  perPage default 20, max 50
chatbotx conversations message get <conversationId> <messageId> --createdAt <createdAt>
chatbotx conversations flow-response get <conversationId> <messageId> --createdAt <createdAt>  # WhatsApp Flow answers, labelled
                                                     # file answers: kind "files", each {status: stored (url, size) | failed (failureReason) | unprocessed (no stored copy)}
chatbotx conversations message send <conversationId>   # [--text --files --mediaFile --mediaFileId --mediaFileIds
                                                     #  --products (JSON catalog products; ids from `products sendable`)
                                                     #  --channelPost (JSON {"channelPostId"}; id from `channel-posts list-managed --shareableOnly true`)
                                                     #  --attachments (JSON array, 1-10, in order, with or without --text: [{"uploadId"},{"mediaFileId"}]; uploads from `messages attachment-upload create`)
                                                     #  --flowId --nodeId --inboxId --clientId
                                                     #  --replyToMessageId --replyToMessageCreatedAt --isPrivateReply]
chatbotx conversations messages update <conversationId> <messageId> --createdAt <createdAt> --newText <newText>
                                                     # [--newAttachmentPath --newAttachmentPublicUrl --newAttachmentMimeType
                                                     #  --newAttachmentName --newAttachmentSize --removeAttachment]
chatbotx conversations message delete <conversationId> <messageId> --createdAt <createdAt>
chatbotx conversations resend add <conversationId> <messageId> --createdAt <createdAt>  # Resend a failed message (409 if it did not fail or was delivered)
chatbotx conversations attribute add <conversationId> <messageId> --createdAt <createdAt>  # [--liked --hidden]

# Inbox translation (scope `inbox`; workspace switch and model: see `translation`)
chatbotx conversations translation list <conversationId>      # The customer's language, its source and the on/off state
chatbotx conversations translation update <conversationId>    # [--enabledOverride <true|false|null> --language <code>]
                                                     # --enabledOverride false stops translating this conversation, true turns it on in the Inbox while the bot is on duty; null clears it
                                                     # --language sets the customer's language by hand (never overwritten by detection)
chatbotx conversations translation request <conversationId> --messages <messages>
                                                     # [--retryFailed]  JSON array (max 20) of {"id","createdAt"} from `messages list`;
                                                     # queues customer text for translation, read it back in `messages list` -> `translation`
chatbotx conversations translation preview <conversationId> --text <text>
                                                     # Translate a draft into the customer's language without sending it
# `conversations message send --translate true` translates the text into the customer's language
# (waits up to 10 s; if it cannot be translated nothing is sent and it fails with `translationNotSent`);
# `--editedTranslation '{"text","targetLanguage"}'` sends a translation you already reviewed.

# Appointment booking link (scope `appointments`; `--send true` also needs `inbox`)
chatbotx conversations appointment-booking-link add <conversationId> --calendarId <calendarId>
                                                     # [--inboxId --send --bypassThreadControlLock]
                                                     # Returns {url, expiresAt (24 hours), calendar, messageId};
                                                     # --send true also sends it as a message with a booking button
```

---

### `translation` (scope `settings`; `settings get` also with `inbox`)

```bash
chatbotx translation settings get                    # enabled, integration + model, workspace language, status
chatbotx translation settings update --enabled <true|false> --modelConfig <modelConfig>
                                                     # modelConfig: JSON {"provider","model"} or {"kind":"openaiCompatible","integrationId","model"}, null clears
                                                     # Needs a connected, enabled AI integration; the workspace pays with its own key
chatbotx translation settings-test --modelConfig <modelConfig>  # [--sampleText] Translate a sample, report latency (warns on slow models)
```

Per-conversation commands live under `conversations translation` above.

---

### `broadcasts`

```bash
chatbotx broadcasts list
chatbotx broadcasts get <idOrName>                   # Get broadcast
chatbotx broadcasts audience list <idOrName>         # Get broadcast audience (contacts) [--page --perPage]
chatbotx broadcasts contacts list <id> --eventType <eventType>  # Recipients by event (message:sent, message:seen, ..., contactInfo:phoneCaptured / contactInfo:emailCaptured = contacts who left a phone / an email); returns total and conversationId
chatbotx broadcasts audience-preview                 # Count (total) and list a would-be audience before sending [--inboxIds --channels --contactFilter --page --perPage ...]
chatbotx broadcasts create --channel <channel> --subaction <subaction> --schedulesType <schedulesType>
                                                     # Cloud trial Messenger broadcasts: max 60/min and one active at a time
                                                     #   --schedulesAt <schedulesAt> --contactFilter <contactFilter>
                                                     #   [--flowId --templateId --integrationWhatsappId --integrationMessengerId
                                                     #    --templateParams --templateData --buttons --targets --inboxIds --saveAsDraft]
                                                     # templateParams: {"body.1":"Ann","header":"https://..."}; keys come
                                                     #   from `parameters` of the template's get route
                                                     # Either flowId or templateId required (not both); schedulesAt required
                                                     # when schedulesType is "future" and saveAsDraft is not true
chatbotx broadcasts update <id> --name <name>        # Rename only — use `draft update` to change the payload
chatbotx broadcasts draft update <id>                # Replace a draft's full payload — same fields as `create`
                                                     # (saveAsDraft false schedules it instead of saving as draft)
chatbotx broadcasts schedule add <id> --schedulesType <schedulesType>  # [--schedulesAt --sendRatePerMinute] move draft to scheduled
chatbotx broadcasts move-to-draft add <id>           # scheduled -> draft (404 unless status is scheduled); like stop and resume, 400 `broadcastStateChangeCooldown` within 5 seconds of the previous status change
chatbotx broadcasts stop add <id>                    # Stop a sending broadcast
chatbotx broadcasts resume add <id>                  # [--sendRatePerMinute] Resume a stopped (cancelled) broadcast
chatbotx broadcasts resend add <id>                  # Clone a sent/failed broadcast into a new scheduled one
chatbotx broadcasts duplicate add <id>               # Copy into a new draft, including targets/audience filter
chatbotx broadcasts delete <id>                      # Soft-delete (fails while status is sending)
chatbotx broadcasts preview-recurrence               # --recurrence <rule json> [--count]; next run times of a repeat rule
chatbotx broadcasts run-groups list <idOrName>       # Repeating broadcast's runs grouped by --groupBy day|week|month [--timezone --limit --cursor]
chatbotx broadcasts occurrences list <idOrName>      # Repeating broadcast's slots incl. skipped/missed and why [--from --to --limit --cursor]
chatbotx broadcasts skip-occurrence add <id>         # --dates YYYY-MM-DD,... and/or --occurrenceAts <ISO>,...; skip runs without pausing the series
chatbotx broadcasts restore-occurrence add <id>      # same flags; undo a skip (422 once a run started, nothing changes)
                                                     # Repeat: --schedulesType recurring --recurrence '{"frequency":"weekly","interval":1,
                                                     #   "weekdays":[1],"timeOfDay":"09:00","timezone":"Asia/Ho_Chi_Minh",
                                                     #   "startsOn":"2026-10-14","end":{"kind":"never"},"excludeDates":["2026-12-25"]}' (weekdays: 0 = Sunday)
```

---

### `flows`

```bash
chatbotx flows list                                  # [--page --perPage --active --enableInInbox --name --folderId --startType --integrationWhatsappId --sort]  active defaults to true
                                                     # --enableInInbox true → only flows that can be started from the inbox; each item returns enableInInbox
chatbotx flows get <id>                              # Includes its versions
chatbotx flows create --name <name>                  # [--folderId --spec --nodes --edges --publish]
                                                     # spec: flow-spec DSL (see `schemas flow-spec`); nodes/edges: raw
                                                     # graph (mutually exclusive with spec); publish: create the first
                                                     # version immediately
chatbotx flows update <id>                           # [--name --active --enableInInbox]
chatbotx flows delete <id>
chatbotx flows duplicate add <id>                    # Copy the draft into a new flow
chatbotx flows publish add <id>                      # [--spec | --nodes --edges]  create a version from the draft
chatbotx flows validate --spec <spec>                # Compile/validate a flow-spec DSL without publishing
chatbotx flows draft update <id>                     # [--spec | --nodes --edges]  overwrite the draft in place
chatbotx flows versions list <id>                    # List immutable published versions, newest first
chatbotx flows import --fileId <fileId>              # [--folderId]  queue async import of an uploaded flow-export file
chatbotx flows export list <id>                      # [--version published|draft]  portable export of the flow (published graph by default)
```

---

### `templates` / `template-installations` / `template-previews` / `template-store` (scope `templates`)

Publish a snapshot of resources as a share link, and install templates shared by others (same tenant only).

```bash
chatbotx templates list                              # [--cursor --limit]  templates this workspace published, with active install count; pass `nextCursor` back for the next page (max 100)
chatbotx templates get <id>                          # Template with its selection (never the snapshot)
chatbotx templates create --name <name> --selection <json> --defaultPermissions <json> --createInstallFolder <bool> --defaultAutoUpdate <bool>   # [--video <json>]  share-page video, e.g. --video '{"source":"<link or embed code>"}' (YouTube, Vimeo, Streamable, Cloudinary); omit keeps, --video null or an empty source clears; replaces the deprecated --youtubeVideoId
                                                     # selection: {"flows":{"mode":"ids","ids":["…"],"lockedIds":["…"]}} — list ids with `templates selectable-resources`
chatbotx templates update <id> ...                   # Same body as create (incl. --video); takes a new snapshot
chatbotx templates delete <id>                       # Copies already installed stay (their view-only locks are released)
chatbotx templates selectable-resources --category <category>  # [--keyword --cursor --limit]  ids for `selection`
chatbotx templates dependencies-preview --selection <json>  # Read only: what saving that selection takes along (includedDependencies, manifests of tags/custom fields/folders/...)
chatbotx templates locked-resources --resourceKind <kind> --resourceIds <json>  # Read only: which of those ids (<=200, from the kind's own list) are view-only template copies (editing is refused) and which cannot be deleted
chatbotx templates link <id>                         # Share link, enabled flag and expiry, plus templateId + templateKey (the pair a white-label owner enters to make it their default)
chatbotx templates share <id> --enabled <bool>       # [--expiresAt <ISO date-time> | null]  omit expiresAt to keep it
chatbotx templates rotate-share <id>                 # New link; every earlier link stops working
chatbotx templates analytics <id>                    # Installation counts by status and by template version (aggregates only)
chatbotx templates installers <id>                   # [--search --cursor --limit]  who installed it: workspace name, installs, oldest version, auto-update, installedAutomatically (a white-label default installed it; that workspace stays unnamed) (publisherRef is opaque)
chatbotx templates uninstall-preview <id> <installerId>  # What removing the template from that installer would do (counts by outcome, edited copies listed as `deletedModified`); only if they allowed it
chatbotx templates uninstall-installer <id> <installerId>  # Start removing it (202, runs in the background; follow `uninstallState` in `templates installers`): everything the install created is deleted, edited copies included; shared tags/fields/folders and items something else depends on are kept
chatbotx template-store list                         # [--categoryId --language --channel --keyword]  the template store of the token workspace's tenant: `categories` and `templates` (each with the `languages` it is made for; `--language` keeps those and the ones with none; and the `channels` it supports (empty = every channel); `--channel` keeps those listing it and the ones with none) with `shareToken` (feed it to `template-previews get` and `template-installations create`) and `shareUrl`; read only
chatbotx template-previews get <shareToken>          # Can this link be installed into the token's workspace? (installable / reason) + requiredInboxes / requiredChannels to bind + collisions / collisionSummary (what the install would reuse, create or rename here)
chatbotx template-installations create --shareToken <token>  # [--allowDuplicate --inboxBindings <json>]  queue an install → { installationId }; an already installed template is updated in place → { installationId, syncId } (use --allowDuplicate for a separate copy)
                                                     # inboxBindings: {"<templateInboxId>":"<yourInboxId>"} (ids from `template-previews get` / `inboxes list`); an unbound comment automation installs inactive
chatbotx template-installations list                 # [--status --activeOnly --cursor --limit]  each item has installSource: manual | tenantDefault (installed automatically by a white-label default)
chatbotx template-installations get <id>             # Status, errorCode, warnings; poll until completed / partial / failed
chatbotx template-installations resources list <id>  # [--cursor --limit]  what the install created or reused
chatbotx template-installations retry <id>           # Re-queue a failed install
chatbotx template-installations update <id> --autoUpdate <bool> --publisherUninstallGrant <bool>  # Follow later saves of the template; get shows updateAvailable
chatbotx template-installations sync <id>            # Bring the copy to the newest template version → { syncId }; edited copies are backed up first
chatbotx template-installations syncs <id>           # Sync history, newest first
chatbotx template-installations sync-detail <id> <syncId>  # Status, counts, warnings and backups (ids for restore-backup)
chatbotx template-installations uninstall-preview <id>  # What an uninstall would do (counts)
chatbotx template-installations uninstall <id>       # Start removing the template here (202, background): everything it created is deleted, edited copies included; follow `uninstallState` with `get`
chatbotx template-installations cancel-uninstall <id>  # Take back an uninstall that stopped part-way (partial / failed / skipped): waiting copies are given back and switched on again
chatbotx template-installations restore-backup <id> <backupId>  # Put back what a sync overwrote (flows restore into the draft only)
```

---

### `sequences`

```bash
chatbotx sequences list                              # [--page --perPage --sort]
chatbotx sequences get <id>                          # Includes its steps
chatbotx sequences create --name <name>              # [--folderId]  creates an empty sequence
chatbotx sequences update <id>                       # [--name --active]
chatbotx sequences delete <id>                       # Deletes the sequence and all of its steps
chatbotx sequences steps update <id> --order <order>  # Create (omit --stepId) or update (with --stepId) a step
                                                     # [--stepId --delayDays --delayMinutes --delayUnit
                                                     #  --specificDateTime --flowId --isActive --anytime
                                                     #  --sendTimeStart --sendTimeEnd --sendDays]
chatbotx sequences step delete <id> <stepId>         # Remove one step from the sequence
chatbotx sequences contacts list <id> <stepId> --eventType <eventType>  # Recipients by lifecycle event
                                                     # [--page --perPage]
```

---

### `saved-replies`

```bash
chatbotx saved-replies list
chatbotx saved-replies get <id>
chatbotx saved-replies create --shortcut <shortcut> [--text <text>] [--imageFileIds <ids>]
                                                     # imageFileIds: JSON array of media library image ids
                                                     # (max 10, from `media-library files --fileType image`);
                                                     # text or at least one image is required
chatbotx saved-replies update <id> --shortcut <shortcut> [--text <text>] [--imageFileIds <ids>]
                                                     # a flag left out keeps its value: omit --text to
                                                     # keep the text, --imageFileIds to keep the images
                                                     # ([] removes them)
chatbotx saved-replies delete <id>
```

---

### `reviews` (scope `inbox`)

```bash
chatbotx reviews list                                # [--inboxIds <id> (repeatable, up to 50) --recommendation positive|negative|unknown
                                                     #  --includeDeleted true --from <ISO 8601 with Z or offset> --to <exclusive> --limit 1-100 --cursor]
                                                     # Reviews left on connected Facebook pages, newest first seen first; each has the reviewer's
                                                     # conversationId and how many review conversations it has
chatbotx reviews get <id>
chatbotx reviews reply <id> [--text <text>] [--mediaLibraryFileId <id>]
                                                     # Public reply to the review itself (text, one image, or both); queued, follow it with
                                                     # `messages get`. 409 reviewUnavailable: data.reason deleted|inboxDisconnected|
                                                     # detailsNotReceived|rootNotFound. Reply to a comment under a review with `messages create`
                                                     # (replyToMessageId + replyToMessageCreatedAt)
```

---

### `whatsapp`

```bash
chatbotx whatsapp templates                          # [--inboxId --integrationWhatsappId --status]
```

---

### `ai-agents`

```bash
chatbotx ai-agents list
chatbotx ai-agents get <id>
chatbotx ai-agents create --name <name> --prompt <prompt> --temperature <temperature>
                                                     #   --maxOutputTokens <maxOutputTokens> --isDefault <isDefault>
                                                     #   --messages <messages> --models <models> --tools <tools>
                                                     # messages: JSON array of {role,content}; models: JSON array of
                                                     # {provider,model} (or {kind:"openaiCompatible",integrationId,model},
                                                     # or {kind:"aiPlatform",model} — AI credits, model "" = default; see ai-platform get)
                                                     # fallback list, first entry preferred (AI Platform is skipped when credits
                                                     # run out or it is off); tools: JSON array of tool names
                                                     # [--webSearchAuthorizedDomains --isRichResponse]
chatbotx ai-agents update <id>                       # Same fields as create, all optional (partial update)
                                                     # --isDefault true makes it the workspace default (previous default is unset)
chatbotx ai-agents delete <id>
```

---

### `workspaces` / `connect-links` (agency onboarding; account API token)

Create an account API token in Account settings, then:

```bash
chatbotx config set --apiKey cbx_acc_... --apiUrl https://app.chatbotx.io/api

# Account level — no workspace needed (scope `workspaces:provision`)
chatbotx workspaces create --name "Client A" --timezone Asia/Ho_Chi_Minh   # store the returned id against your client id
chatbotx workspaces list [--cursor <nextCursor>] [--limit 50]              # owned workspaces only
chatbotx workspaces get <id>
chatbotx workspaces update <id> --name "Client A Ltd"                      # scope `workspaces:rename`
chatbotx workspaces delete <id>                                            # scope `workspaces:delete`; schedules deletion

# Inside one workspace — pass --workspace (scope `connect_links`)
chatbotx connect-links create --workspace <id> --provider instagram [--expiresInDays 7] [--callbackUrl https://...]
chatbotx connect-links create --workspace <id> --provider tiktok --reconnectConnectionId <connectionId>
chatbotx connect-links get <linkId> --workspace <id>                       # poll: pending → in_progress → connected | expired | revoked
chatbotx connect-links list --workspace <id>
chatbotx connect-links delete <linkId> --workspace <id>                    # revoke

# Standing multi-channel link (many channels, many accounts, no callback; poll instead)
chatbotx connect-link-bundles create --workspace <id> [--name "Spring"] [--providers '["messenger","instagram"]'] [--expiresInDays 7]   # omit providers = every channel the workspace offers; a body array is a JSON string
chatbotx connect-link-bundles list --workspace <id> [--status active]      # never returns the url
chatbotx connect-link-bundles get <linkId> --workspace <id>                # url (full-access token, active link only), connectedAccountCount, lastOpenedAt, revision
chatbotx connect-link-bundles accounts list <linkId> --workspace <id>      # accounts connected through it, newest first
chatbotx connect-link-bundles update <linkId> --workspace <id> --expectedRevision <revision> [--name ...] [--providers '["messenger"]']   # the full new list; 409 connectLinkBundleStale if the revision is old
chatbotx connect-link-bundles rotate <linkId> --workspace <id> --expectedRevision <revision>   # "New link": new url, the old one stops working
chatbotx connect-link-bundles delete <linkId> --workspace <id>             # turn off (irreversible)
```

`connect-links create` returns the `url` (and `callbackSecret` with a callback) **once**. One link
authorizes one provider and one external account — create a separate link per provider.
A standing link (`connect-link-bundles`) offers several channels and takes any number of accounts;
`create` and `rotate` return its `url`, and `get` returns it again to a full-access token while the
link is active (read-only tokens always get `null`). See `docs/connect-links.md`.

---

### `integrations`

```bash
chatbotx integrations list                           # List integrations
chatbotx integrations get <id>
chatbotx integrations status-token-errors            # Channel integrations with failed token refresh
chatbotx integrations find-by-ai --provider <provider>  # Get AI provider integration (GET only — connect/disconnect
                                                     # PUT/DELETE on the same path collide, see Known command-name collisions)
chatbotx integrations update-ai --provider <provider> --autoReply <true|false>  # Turn the AI Reply switch on/off
                                                     # (claude, deepseek, gemini, muse, openai; connect the provider first)
```

---

### `connections`

```bash
chatbotx connection-providers list                  # Discover providers and their connection strategy
chatbotx connections create --provider <provider>   # Starts OAuth or connects a credential provider
chatbotx connect-sessions get <id>                  # Poll an OAuth session after opening nextAction.url
chatbotx connect-sessions target add <id> --targetIds <ids>  # Finish when multiple targets require selection
```

An OAuth callback completes automatically when exactly one target is
selectable. If several targets are selectable, poll until
`awaiting_selection`, then connect the chosen IDs.

Instagram Unified Login is enabled by the platform administrator, not through
a workspace CLI flag. In **Admin → Platform credentials → Instagram**, the
optional `unifiedLoginConfigId` is Meta's Login for Business `config_id`. When
it is empty, the legacy direct Instagram OAuth flow remains in use. The Meta
configuration must issue a non-expiring Business Integration System User token;
user tokens and expiring system-user tokens are not refreshable by the current
Instagram integration.
Channels connected earlier by direct Instagram Login keep reconnecting through
their own Instagram app; their webhooks need the optional Instagram Login app
secret in the same settings. When that Instagram Login app (App ID + secret)
is also filled in, both logins are offered; pick one with
`chatbotx connections create --provider instagram --config '{"loginType":"direct"}'`
(or `"unified"`, the default). A login the platform does not offer fails with
`instagramLoginUnavailable`.

---

### `keywords`

```bash
chatbotx keywords list                               # List keywords (automated responses) [--type]
chatbotx keywords get <id>                           # [--type]  type: inbound|outbound, default inbound
chatbotx keywords create --keywords <keywords>       # [--type --conditions --text --flowId --folderId]
                                                     # keywords: JSON array of phrases; text or flowId (not both)
chatbotx keywords create --conditions <conditions>   # inbound only, instead of --keywords. JSON array of
                                                     # {"operator","values"}: conditions are ANDed, values ORed
                                                     # operators: is, similarTo, contains, containsWholeWord,
                                                     # beginsWith, endsWith, notContains, matchesRegex,
                                                     # containsPhone|Email|Link|Image|Audio|Video, isThumbsUp (no values)
chatbotx keywords update <id>                        # [--type --keywords | --conditions --text --flowId --folderId]
chatbotx keywords status update <id> --status <status>  # [--type]  enable/disable without touching other fields
chatbotx keywords delete <id>                        # [--type]
```

---

### `triggers`

```bash
chatbotx triggers list                               # [--page --perPage]
chatbotx triggers get <id>                           # Includes real conditions/actions
chatbotx triggers create --name <name>               # [--folderId]  creates an empty trigger
chatbotx triggers update <id> --conditions <conditions> --actions <actions>
                                                     # Replaces the full condition/action set — JSON arrays.
                                                     # Action `type`s include setCustomField (O01–O12), startExternalStep (flowId + nodeId from `flows nodes`),
                                                     # pipeline (the Pipelines flow-step actions), and addSequence / removeSequence (sequenceIds from `sequences list`, max 50;
                                                     # they fire no sequence triggers/webhooks); a NEW action that points at a missing record is rejected.
                                                     # One trigger runs at most about 20 times per contact per minute (fixed window); further runs are skipped.
                                                     # Condition `type`s contactCommentedOnPost / contactFirstCommentedOnPost fire on a Messenger, Instagram, Threads or TikTok post comment (every / the contact's first on that post);
                                                     # optional `sourceId` (inbox, from `inboxes list`) and `value` {scope: any|selected|publishedFromPosts, channelPostIds} (ids from `channel-posts list`).
                                                     # Condition `type` leadReceived fires once when a lead from an ad (or a conversation made into a lead) is linked to a contact; `value` {network, formId, adAccountId} each optional (empty = any); triggers only, not webhooks.
                                                     # Condition `type` channelOrderCreated (no other field) fires when an order is created in a Messenger Page's own inbox (Meta Business Suite); webhooks take it too, event channel_order_created.
                                                     # Those runs render {{post.link}} {{post.text}} {{post.published_at}} {{post.page_name}} {{post.id}} {{comment.text}} {{comment.id}} in their actions and flows
chatbotx triggers settings update <id>               # [--name --active]  name/active only, conditions untouched
chatbotx triggers delete <id>
```

---

### `webhooks`

```bash
chatbotx webhooks list
chatbotx webhooks get <id>                             # URL, active state and conditions
chatbotx webhooks create --name <name> --url <url> --conditions <conditions>
                                                     # conditions: JSON array of event conditions, at least one required; a `messages` condition (`value`: `events`, `inboxScope` all|selected, `inboxIds`) sends message events
                                                     # an `adsAttention` condition (`value`: `events` opened|resolved, `networkScope`/`networks`, `accountScope`/`accounts` [{network, adAccountId}], `kindScope`/`kinds`; each scope all|selected) sends attention_opened / attention_resolved / attention_summary
chatbotx webhooks update <id> --url <url> --conditions <conditions>  # Full replace; keep a condition's `id` to update it
chatbotx webhooks settings update <id>                 # [--name] [--active]
chatbotx webhooks delete <id>
chatbotx webhooks bulk-delete --ids <ids>
chatbotx webhooks resume <id>                          # Clear a pause or disable after fixing the endpoint
chatbotx webhooks deliveries list <id>                 # Last 3 days; [--status] [--event] [--cursor] [--limit]
chatbotx webhooks deliveries get <id> <deliveryId>     # Includes the exact payload sent
chatbotx webhooks deliveries resend <id> <deliveryId>  # Send a finished delivery again (same event id)
chatbotx webhooks signing-secret get <id>              # Full-access token; the secret that signs deliveries
chatbotx webhooks signing-secret rotate <id>           # New secret; the old one signs for 24 more hours
chatbotx webhooks attention-summary events <id> <summaryId>  # Transitions an attention_summary carried; [--cursor] [--limit]
```

---

### `inbound-webhooks`

```bash
chatbotx inbound-webhooks list                       # Includes requestCount (all-time accepted requests)
chatbotx inbound-webhooks get <id>                   # Config + the secret endpoint URL
chatbotx inbound-webhooks create --name <name>       # Inactive; returns the endpoint URL
chatbotx inbound-webhooks update <id> --inboxResolution <json> --identifiers <json> --fieldMappings <json> --actions <json>
                                                     # Full replace; needs an inbox, >=1 identifier (channelUserId|phone|email|fullName, searched in that order) and >=1 mapping. JSON paths are stored as `$.…`. See `inbound-webhook-channels list`
chatbotx inbound-webhooks settings update <id>       # [--name] [--active]  activating needs a complete config (inbox, identifier, mapping)
chatbotx inbound-webhooks regenerate-token add <id>  # New URL; the old one stops working
chatbotx inbound-webhooks preview-mapping --payload <json> --inboxResolution <json> --identifiers <json> --fieldMappings <json>
                                                     # Dry run of a sample payload; shows contactLookup; writes nothing
chatbotx inbound-webhooks requests list <id>         # [--status --page --perPage]  delivery log, 30 days
chatbotx inbound-webhooks request get <id> <requestId>   # [--includePayload true]
chatbotx inbound-webhooks delete <id>
chatbotx inbound-webhooks bulk-delete --ids <ids>
chatbotx inbound-webhook-channels list               # Per-channel inbox identifiers, example paths and creationIdentities
```

---

### `error-logs`

```bash
chatbotx error-logs list                             # [--page --perPage --sort --keyword]
```

---

### `conversions`

The Conversions section (Overview, Events, Destinations, Sources), scope `ads`; see `docs/conversions.md`.

```bash
chatbotx conversions overview                        # [--from --to --platform --destinationKeys --event --source] Events by status, purchases, leads, value, daily series
chatbotx conversions settings get                    # orderEventDedup: oncePerOrder (default) | perSource
chatbotx conversions settings update --orderEventDedup <oncePerOrder|perSource>
chatbotx conversion-destinations list                # [--classification --platform --channel --hasAdCustomers --connected --search --sort --limit --cursor] Pages / WhatsApp numbers / Google Ads with state, stuck setup step, counts
chatbotx conversion-destinations get <destinationKey>
chatbotx conversion-events list                      # Meta, Google Ads and TikTok (--platform meta|google|tiktok) [--platform --destinationKey --destinationKeys --event --source --status --importId --ruleId --search --from --to --limit --cursor]
chatbotx conversion-events get <id>                  # mc_ (Meta), ac_ (Auto send), ga_ (Google Ads), tt_ (TikTok, read-only); detail carries products, errorCode, importRow, resentAs, actions
chatbotx conversion-events create --destinationKey <key> --events '[...]'  # Send up to 100 sales or leads to Meta (in-store customers too); [--dryRun --testEventCode]; 5 calls / 10 s / workspace
chatbotx conversion-events retry <id>                # Retry a failed Meta event or Google Ads conversion (ga_) once (notRetryable + data.reason when not allowed)
chatbotx conversion-events resend <id> [--idempotencyKey]  # Send a copy of a finished Meta event as a new one
chatbotx conversion-events import-template           # [--language] XLSX template as base64
chatbotx conversion-events imports-upload-url        # Step 1: declare the file, get a presigned URL + fileId
chatbotx conversion-events imports-files-headers <fileId>  # Optional: headers + suggestedColumnMap
chatbotx conversion-events imports create --fileId <id> --destinationKey <key>  # Start an import; [--columnMap --event --currency --timezone --allowDuplicates --dryRun] previews without sending
chatbotx conversion-events imports list              # Import jobs, newest first
chatbotx conversion-events find-by-imports <id>      # One import: progress, countsByReason, errorSample, startedBy
chatbotx conversion-events imports-cancel <id>
chatbotx conversion-events imports-test-row --fileId <id> --destinationKey <key> --testEventCode <code> [--rowNumber 2 + the imports create options]  # One row to Meta Test events
```

`conversions settings`, `ads settings`, `conversion-events imports` and the `retry` / `resend` verbs are named by `METHOD_VERBED_SINGLETON_PATHS`, `METHOD_VERBED_COLLECTION_PATHS` and `COMMAND_NAME_OVERRIDES` in `apps/cli/src/openapi-loader.ts`; without them `GET` and `PATCH /v1/conversions/settings` and `/v1/ads/settings` (and `GET` and `POST /v1/conversion-events/imports`) would collide and one would be dropped. The names are pinned in `apps/cli/__tests__/openapi-loader-command-names.test.ts`.

---

### `ads`

```bash
chatbotx ads conversion-rules                        # List Ads conversion rules
chatbotx ads create-conversion-rule --event <event> --conversionType <conversionType>
chatbotx ads find-by-conversion-rules <id>           # Get conversion rule
chatbotx ads update-conversion-rule <id>             # Update; `enabled` also enables/disables the rule
chatbotx ads delete-conversion-rule <id>
chatbotx ads conversion-rules-suggestions --destinationKey <key>   # Rules your other destinations use that this one lacks (nothing is created)
chatbotx ads conversion-rules-stats                  # Per rule: sent / skipped / failed in 30 days, main skip reason, last sent, last editor
chatbotx ads conversion-rules-batch --rule '{...}' --destinationKeys <k1,k2>  # Same rule on up to 50 destinations; [--dryRun] reports wouldCreate / alreadyExists / rejected
chatbotx ads conversion-rules-test <id> --testEventCode <code> --contact id:<id>  # Send what the rule would report to Meta with a test code (also shown in Test events; Meta may use it for ad measurement)
chatbotx ads funnel                                  # Get ad conversion funnel
chatbotx ads funnel-timeseries                       # Get daily ad conversion funnel
chatbotx ads capi-delivery                           # Get Conversions API delivery status
chatbotx ads conversions-export                      # Export conversion rows [--allChannels]
chatbotx ads referral-ads                            # List ads contacts recently came from, each with its ad platform (`provider`: meta | google) [--search --provider --limit]
chatbotx ads referral-stats                          # Contacts and conversions per ad [--from --to --tz --channel --limit]
chatbotx ads ad-accounts list <channel>               # List channel ad accounts
chatbotx ads reporting-ad-accounts                   # The ad accounts the Ads menu works with (`id` = `--adAccountId` below); --includeUnselected; each carries `lastSyncedAt` and `syncHealth`, and `otherNetworks` lists the synced Google and TikTok accounts true lists every reachable one with `selected`; complete=false means one may be missing
chatbotx ads reports-ad-performance [--adAccountId <act_id>; omit for every ad account of one currency: --currency <ISO-3, default the currency with most accounts>; rows carry their adAccountId, `adAccounts` lists each account and whether it is included, reach null, ≤ 50 accounts] --from <YYYY-MM-DD> --to <YYYY-MM-DD>  # Every ad: spend, impressions, clicks, conversations; ≤ 366 days, `from` no older than 37 months (else 400 `rangeTooOld`); [--conversationChannel --inboxIds <ids from inboxes list; one channel, else 400 `invalidInboxIds`; only ads with conversations there, reach null> --withConversationsOnly --search --statuses --sortBy --sortDirection --page --perPage --snapshotId]; always 200 with a `state` (ready, notConnected, reconnectRequired, adAccountNotFound, tooLarge, unavailable)
chatbotx ads reports-daily-performance [--adAccountId <act_id>; omit to sum the accounts of --currency <ISO-3>] --from <d> --to <d>  # Spend, conversations, leads, purchases and conversations of other ads per day in the account's timezone; same `state` values [--conversationChannel --inboxIds <ids from inboxes list; spend stays the account's>]
chatbotx ads reports-campaign-performance --from <YYYY-MM-DD> --to <YYYY-MM-DD>  # Every campaign of the connected Google Ads account: spend (cost), impressions, clicks, ctr, cpc, cpm; ≤ 366 days; `--network` defaults to `google`; no ad account input (one account, returned as `adAccount`); [--search --sortBy <spend|impressions|clicks|ctr|cpc|cpm|name|status> --sortDirection --page --perPage --snapshotId]; always 200 with a `state` (ready, notConnected, reconnectRequired, adAccountNotFound, tooLarge, unavailable); when Google's daily read budget is used up the last copy is served `ready` with `isStale: true` and `dataAsOf`
chatbotx ads reports-conversations --from <d> --to <d>  # Conversations, leads and purchases from our own data, no Meta call (works without an ad account); ≤ 366 days; totals, ads most first, one point per day [--timezone <IANA> --conversationChannel --inboxIds <ids from inboxes list>]
chatbotx ads reports-time --from <iso> --to <iso> --bucket hour|day|week|month|year  # Conversations from ads, organic and all, phones from ads and orders from ads (new, closed, unknown, close rate, revenue by currency, orders by network, with their own `orderCoverage`) over time from our own data, no Meta call: `from` inclusive, `to` exclusive (ISO instants with an offset, at most 366 days, up to two hours more across a clock change; `hour` at most 31 days, same), buckets cut in the workspace timezone, totals counted on their own; a period before counting started (`countedSince`) is null with `coverage.complete: false`, never 0; [--network meta|google|tiktok|zalo|line|telegram (organic and all become null) --channel <channel> --inboxIds <id1,id2> (at most 50) --phoneCountMode perAdClick|perContact|perMessage]
chatbotx ads reports-attributed-ads --from <iso> --to <iso>  # Our numbers per ad (default), ad set or campaign for every network from the attribution facts (newest click within 7 days): conversations, phones, new/closed/unknown orders, close rate, revenue by currency, next to the network's own numbers at that level (`networkData`: spend, impressions, reach, frequency, all clicks and link clicks with their ctr/cpc, cpm, Meta leads, messaging, purchases, ROAS, comments, budget, status; Meta and Google at every level (Google's ad group = adSet; Google's own conversions, conversionsValue, allConversions; Google reach only on campaigns up to 92 days; Performance Max campaigns have no ad groups or ads, `networkCoverage[].performanceMaxCampaignIds`; an unnamed Google ad has `unnamedAd`), TikTok at every level for every advertiser of the TikTok Ads connection (its ad group = adSet; destination clicks; website purchases, value and ROAS; its two conversation numbers apart, tiktokDirectMessageConversations and tiktokMessagingAppConversations; a TikTok Upgraded Smart+ ad row carries `clickedAdKeys` (the creative ids its clicks carry: send them as `adKeys` of the clickedAd contact filter) and `clickedContactsUnavailable` true when it has more than 100 such keys, so its clicked contacts cannot be listed from the row; one ad row per `ad_id_v2`, clicks on its creatives count on it; over 365 days reach null, `reachNotRead: readInParts`; GMV Max not included, `gmvMaxNotIncluded`; per TikTok's v1.3 docs, not checked on a real account); with --channel/--inboxIds a campaign or ad set row sums only its ads with our numbers there or (Meta) run by a Messenger inbox's Facebook Page, reach null; every row has `entityStatus` (its own state on the network, kept when `networkData` is null) and the answer has `statusCounts` {on, off, deleted, unknown} over the rows matching every filter but --status; `networkCoverage` says why a network is missing and the metric basis, `networkCapabilities` what each network supports; our numbers never depend on it; zalo, line and telegram rows are tracking links (`adKey` `at:<id>`) whose only network number is the typed-in spend); the range is widened to whole days of the workspace timezone (`effectiveRange`, `expandedToWholeDays`); rows the network does not list, `Ad unknown` (`adKey` null), `Ad set unknown` (`adSetId` null) and `Campaign unknown` (`campaignId` null) are ordinary rows; totals cover every matching row (distinct phones recounted); sorted over all rows before paging (default `closedOrders` desc, nulls last); a range that starts before counting started is counted from `coverage.countedFrom` / `orderCoverage.countedFrom` (`complete` false), null only when nothing in the range is counted, never 0; more than 10,000 rows is `state: tooLarge`; [--level ad|adSet|campaign --network meta|google|tiktok|zalo|line|telegram --channel --inboxIds <id1,id2> (at most 50; a Messenger inbox means its Facebook Page; with --channel all must be of that channel, else 400 invalidInboxIds) --phoneCountMode --adAccountId <act_id: only that Meta account's rows> --status <allButDeleted|on|off|deleted|all: the row's state on its network now; omitted = all; rows of unknown state only in allButDeleted and all> --campaignId --adSetId --search --withConversationsOnly --sortBy <name|conversations|phones|newOrders|closedOrders|unknownOrders|closeRate|revenue|spend|impressions|clicks|ctr|cpc|cpm|reach|frequency|linkClicks|linkCtr|linkCpc|leads|newMessagingConversations|messagingConversationsStarted|purchases|purchaseValue|purchaseRoas|comments|conversions|conversionsValue|allConversions|tiktokDirectMessageConversations|tiktokMessagingAppConversations> --sortDirection --sortCurrency <ISO-3, required for revenue/spend/cpc/cpm/linkCpc/purchaseValue/conversionsValue> --page --perPage <≤100>]
chatbotx ads reports-export --tab time|attributed --from <iso> --to <iso> --columns <id1,id2>  # The CSV of the Time tab (`--bucket` required, columns adConversations, conversations.<meta|google|tiktok|zalo|line|telegram|other>, organicConversations, allConversations, phones, newOrders, closedOrders, unknownOrders, closeRate, revenue) or the Ads tab (the Ads table's column ids, e.g. closed,rev,phone,spend; with the filters (including --status) and sort of reports-attributed-ads); returns `csv` (UTF-8 BOM, quoted, formula-safe, every matching row, totals, then the notes), `fileName`, `rowCount`, `dataAsOf`; an empty cell is unknown, never 0; over 366 days, 10,000 rows or 8 MiB is `state: tooLarge` with no file
chatbotx ads entities-status --network meta|google|tiktok --level campaign|adSet|ad --ids <id1,id2> --status active|paused [--confirmSpend true]  # Turn campaigns, ad sets or ads on or off (turning on is judged by the spend guard rails, `--confirmSpend` only after a person confirmed the warning) (up to 50 ids of the workspace's own ad accounts; scope `ads`, full-access token). Per id: updated (read back), unchanged, rejected + code, unverified (look before retrying); never retried. Meta: one change per object every 30 s (`tooSoon` + retryAfterSeconds). Google: `ENABLED`/`PAUSED`, an ad id is `adGroupId~adId`, counted against the daily operations. TikTok: `ENABLE`/`DISABLE`, ids are TikTok's decimal ids (an ad is `ad_id_v2`, an Upgraded Smart+ ad its `smart_plus_ad_id`), sent 20 at a time, legacy Smart+ objects are `notSupported`; per TikTok's v1.3 docs, not checked on a real account. Ask the person before turning anything on. Send an `Idempotency-Key` header to make a retry safe (same key and body = the stored answer, another body 422 `idempotencyKeyReused`, still running 409 `idempotencyKeyConflict`)
chatbotx ads entities-bulk-preview --network meta --level campaign|adSet|ad --ids <id1,id2> --operation '{"kind":"changeBudgetPercent","percent":"-20"}'   # Dry run of a bulk change of up to 50 Meta objects (nothing is sent): `operation.kind` rename (`template` with `{name}`), findReplace (`find`, `replace`), setBudget (`amount`), changeBudgetPercent (`percent`, -90 to 1000), shiftSchedule (`edge`, `days`, `hours`; ad sets). Each object is read live: `rows` says current, target, warnings and why a row is left out; `applicable` and `previewToken` (10 minutes, once) go to `entities-bulk` unchanged; scope `ads`, full-access token
chatbotx ads entities-bulk --network meta --level campaign|adSet|ad --rows '<applicable rows>' --previewToken <token> [--confirmSpend true]   # Applies those rows one after another through the same checks as a single change (stale, floors, guard rails; a raise is counted in the 24-hour ledger before it is sent). Rows never roll back: `results` has one outcome per row (`updated`, `unchanged`, `rejected` + `code`, `unverified`: look before trying again). Two rows writing the same value are `conflictingTargets`. A slow call: do not repeat it, read `ads changes`; retry with the same `Idempotency-Key` only. Turning on or off in bulk is `entities-status`; scope `ads`, full-access token
chatbotx ads changes [--network meta|google|tiktok] [--level campaign|adSet|ad] [--objectId <id>] [--adAccountId <id>] [--state applied|rejected|accepted|unknown] [--from <ISO time>] [--to <ISO time>] [--limit <1-100, default 50>] [--cursor <nextCursor>]   # Our own history of changes made to ad objects (today the on/off switch), newest first, one row per object; `state` applied | rejected | accepted (network applies it later, `effectiveAt`) | unknown (no proof either way: a read that still shows the old value is NOT a failure, look before retrying); `code` says why; from our records, never from the network; kept 25 months; scope `ads`, a read-only token works
chatbotx ads network-changes --network meta|google [--adAccountId <act_id, required for Meta>] [--level campaign|adSet|ad] [--objectId <id>] [--from <ISO time>] [--to <ISO time>] [--limit <1-100, default 50>] [--cursor <nextCursor>]   # What the ad network itself reports as changed (who, when, kind, object), newest first, read live (nothing stored); window 7 days at most on Meta, 30 on Google (default: last 7 days); a workspace may make 30 reads a minute on Meta, 6 on Google; each event is `origin: unknown` (the network does not say whether it was made from ChatbotX) with `possibleRelatedChangeIds` naming our own changes (`ads changes`) that may be the same one, as a hint only; `kinds` in our words, `other` keeps the network's name in `vendorType`; `coverage` is `complete`, `partial` or `unavailable` with a `reason` (an empty list is then NOT "no changes"); names and emails only with the `adsAdmin` scope (`peopleHidden`); TikTok is not supported; scope `ads`, a read-only token works
chatbotx ads breakdown --network meta|google|tiktok --adAccountId <act_id> [--level campaign|adSet|ad --objectId <id>] --from <YYYY-MM-DD> --to <YYYY-MM-DD> --dimension age|gender|country|placement|device   # How an ad account, or one campaign, ad set or ad, did per audience group over a date range: per row spend (exact decimal text, in `currency`), impressions, reach, clicks, conversations started, leads, purchases (null when the network sent none). Reach is the network's own estimate for THAT row: rows overlap, so it is never added up (there is no total row). Read live and cached for 10 minutes per account, object, range and dimension; a workspace may ask 60 a minute. Meta is read today; Google and TikTok answer `coverage.unavailable` with `networkNotSupported` and nothing is called. `coverage` is `complete`, `partial` (more rows than one call reads) or `unavailable` with a `reason` (an empty `rows` is then NOT "no audience"); scope `ads`, a read-only token works
chatbotx ads find-by-create-requests <requestId>      # One create request (a multi-step ad create): `state` (queued | running | needsAttention | done | stopped), each part's `state` and `ownership`, `canResume`, `canRemove`, `lookAgain`; poll it. A part `unknown` or `sent` may exist at the network and is NEVER sent again, only searched for by the marker at the end of its name; scope `ads`, a read-only token works
chatbotx ads create-requests-resume <requestId>       # Continue a request that needsAttention: failed parts get a new attempt, unknown parts are only read again (never sent), several matches are refused; scope `ads`, full-access token
chatbotx ads create-requests-remove-parts <requestId> --confirm true   # Delete, at the network, the parts THIS request made (never an object it reused) and stop it for good; cannot be undone, show the parts first; scope `ads`, full-access token
chatbotx ads entities-recommendations --network meta|google|tiktok --level campaign|adSet|ad --ids <id1,id2>   # The network's own advice for those objects (type, body, liftEstimate, url, objectIds); Google: campaigns and ad groups, no text; TikTok: ad groups only (`/tool/diagnosis/get/`: type `<category>:<issue>`, no text, no link; campaign, ad and Upgraded Smart+ ad group are `notSupported`; docs only, not checked on a real account); read only
# Tracking links: ads on networks we cannot read (Zalo Ads, LINE Ads, Telegram Ads). Link formats are built from each channel's docs, not checked on a real message yet.
chatbotx ads create-tracking-link --name <ad name> --network zalo|line|telegram --inboxId <id from inboxes list>  # Returns `url` (put it in the ad), `ref` (`at_<code>`) and `adKey` (`at:<id>`); Messenger, Instagram, Telegram (bot `start`), WhatsApp and LINE (the customer sees `/ref-at_<code>` and must send it unchanged) and Zalo (`dynamic_param`); any other inbox: 422 `trackingLinkChannelUnsupported`. A customer who arrives through it counts as "from this ad" in reports-attributed-ads, reports-time and the clicked-ad filter; no flow is sent [--campaignName] [--greeting <text: Zalo inbox only, at most 100 characters, default "Xin chào"; any other inbox: 422 `trackingLinkGreetingNeedsZalo`>]
chatbotx ads list-tracking-links                      # Every tracking link (at most 500) with its url and adKey; read its numbers with reports-attributed-ads --network <network>
chatbotx ads update-tracking-link <id>                # [--name --campaignName (null clears) --greeting (Zalo link only)] Network and inbox never change
chatbotx ads delete-tracking-link <id>                # Deletes the link and its cost entries; customers already counted stay, without a name. Ask first
chatbotx ads create-cost-entry <trackingLinkId> --fromDate <YYYY-MM-DD> --toDate <YYYY-MM-DD> --amount <700000|12.50> --currency <VND|USD|ISO-3>  # Spend over whole workspace days, split evenly (remainder on the last day), shown as the link row's spend; 409 `costEntryOverlap` (a day already has an entry) or `costEntryCurrencyMismatch` (one currency per link)
chatbotx ads list-cost-entries <trackingLinkId>       # The link's cost entries, oldest first
chatbotx ads delete-cost-entry <id>                   # Ask first
chatbotx ads settings get                            # `phoneCountMode` (perAdClick default | perContact | perMessage) and `adAccounts` ({ meta, tiktok }: chosen ids, null = every account)
chatbotx ads settings update --phoneCountMode <perAdClick|perContact|perMessage>   # Needs the `adsAdmin` scope
chatbotx ads settings update --body '{"adAccounts":{"meta":["act_101"],"tiktok":null}}'   # Workspace-wide: reports, export and on/off/advice cover only the chosen accounts; null = every account; accounts added later are not included; needs `adsAdmin`
chatbotx ads connection-statuses                     # State of the Ads-wide, Google Ads and TikTok Ads connections (TikTok also lists its advertisers and a `capability`: `pending` until the platform has an approved TikTok app) and of every ads-eligible channel integration for Click-to-Message, expired ones included (connected | reconnectRequired | notConnected; channel items can also be unsupported)
chatbotx ads sync-ad-account --network meta|google|tiktok --adAccountId <id>   # Sync one ad account's campaigns, ad sets and ads into our copy now (async: returns a job `id`, queued, not started yet; needs the `adsAdmin` scope; 5 minute cooldown per account: 429 `adsSyncCooldown` with `retryAfterSeconds`; a sync already queued is joined and returns its job; one already running answers 409 `adsSyncInProgress` with `retryAfterSeconds`; send an Idempotency-Key to retry safely (same key, another body: 422 `idempotencyKeyReused`); refused on an expired plan)
chatbotx ads get-sync-job <jobId>                     # Poll a sync job: queued | running | succeeded | failed (`errorCategory`) | cancelled; kept 7 days
chatbotx ads cancel-sync-job <jobId>               # DELETE: cancel a sync job that has not finished (`adsAdmin`; allowed on an expired plan; 409 when finished)
chatbotx ads sync-health [--accountsPerNetwork <1-500, default 100>]   # Per ad account: `lastSyncedAt`, `nextSyncAt`, `cadenceMinutes`, `health` (ok | syncing | delayed | failing | incomplete | waiting | notSynced), `passStatus` (idle | queued | running | postponed), `waitReason` (budget | providerThrottled | storeUnavailable), `nextAllowedSyncAt`, `lastErrorCategory`, `lastObjectCount`, `pending`; per network `networkStatuses` (`syncStatus` on | switchedOff | noCredential, account listing `discovery`); `enabled: false` when no network syncs
chatbotx ads sync-health-accounts --network <meta|google|tiktok> [--cursor <nextCursor>] [--limit <1-500, default 100>]   # Every ad account of one network with the same health fields as sync-health, a page at a time in a stable order; pass `nextCursor` as `--cursor` until it is null (for a network sync-health truncates: `networkStatuses[].accountsTruncated`)
chatbotx ads campaign-tree [--level campaign|adSet|ad] [--parentId <id>] [--q <text>] [--network meta|google|tiktok] [--adAccountId <id>] [--status any|active|paused|inReview|rejected|withIssues|archived|unlisted|deleted] [--presence notDeleted|listed|unlisted|deleted|all] [--sort name|status|lastSyncedAt|startAt|endAt|dailyBudget] [--direction asc|desc] [--page <n>] [--perPage <1-100>]   # Campaigns, ad sets or ads of every synced ad account, one level at a time, from our copy (no network call, no numbers: spend and results are in `reports-attributed-ads`); open a campaign's ad sets with `--level adSet --parentId <its id>`; `presence` `unlisted` = "no longer listed" (may be archived or deleted at the network), `deleted` only what the network reported deleted; budget, spend cap, schedule, bid and review are what the last sync read (null = none set, or not reported); scope `ads`, a read-only token works
chatbotx ads list-saved-views [--page <n>] [--perPage <1-100, default 50>]   # Saved views of the Campaigns tab, paged (no fixed cap): a name plus `config` (`level`, `network`, `adAccountId`, `status`, `q`, `sort`, `direction`, `columns`); a token sees the shared ones; `ignored` names parts of an old view that no longer apply and were reset; `canEdit` says whether you may change it; to read what a view shows send its config to `ads campaign-tree` (`status` `unlisted` = `--status any --presence unlisted`, `deleted` = `--status deleted --presence all`); scope `ads`, a read-only token works
chatbotx ads save-view --name <name> --visibility shared --config <JSON>   # Creates a shared view (a token cannot keep a personal one: 422 `savedViewPersonalNeedsMember`); with `--id <id>` changes that view and only what you give (a rename never rewrites its config), `--expectedUpdatedAt <the updatedAt you read>` refuses a change over a newer one (409 `savedViewChanged`); names are unique per list whatever the case (409 `savedViewNameTaken`); scope `ads`, full token; only our own saved view, nothing at an ad network
chatbotx ads delete-saved-view <id>                   # Deletes a shared saved view (scope `ads`, full token); ask first
chatbotx ads campaign-tree-explain --level campaign|adSet|ad --id <our id from campaign-tree>   # Why one campaign, ad set or ad is not running, from our own copy (no network call): `verdict` (`notDelivering` = a `blocking` reason; `noReasonFound` does not prove it runs), ordered `reasons` ({code, severity blocking|warning|info, source {level, name}, date}), `evaluatedAt`, `lastSyncedAt`; budget used up is known for TikTok only and the learning phase for Google only; unknown id or another workspace: 404; scope `ads`, a read-only token works
chatbotx ads rediscover-ad-accounts                   # List the workspace's ad accounts again on every connected network and replan the sync (queued; `adsAdmin`; 5 minute cooldown per workspace: 429 `adsRediscoveryCooldown` with `retryAfterSeconds`; 409 `adsNoConnection`); follow it in sync-health `networkStatuses[].discovery`
chatbotx ads discard-quarantined-lead <leadId>      # Drop for good a lead that awaits verification (quarantined: queued by an older version, so nothing proves who accepted it); answers are cleared and a redelivery is not stored again; idempotent; 409 `adsLeadNotQuarantined` for any other lead; needs the `adsAdmin` scope
chatbotx ads list-leads [--status <json>] [--state <json>] [--network <meta|google|none>] [--source form|conversation] [--formId <id>] [--contactId <id>] [--isTest] [--submittedFrom <iso>] [--submittedTo <iso>] [--limit <n>] [--cursor <c>]   # Leads of the workspace, newest first by their own time (a live view); pass `nextCursor` back as `--cursor`; tests are left out unless `--isTest`; 409 `adsLeadsBackfillPending` until old leads are prepared; tokens are workspace-wide
chatbotx ads get-lead <leadId>                    # One lead with its answers (personal data) and status history
chatbotx ads set-lead-status <leadId> --status new|inProgress|qualified|converted|lost [--expectedVersion <n>] [--idempotencyKey <k>]   # Status change with history; 409 `adsLeadStale` on an old version; needs a full-access token
chatbotx ads set-lead-value <leadId> --value <decimal|null> --currency <ISO-3|null> [--expectedVersion <n>] [--idempotencyKey <k>]   # Exact decimal value and currency; null clears both
chatbotx ads create-lead-from-contact --contactId <id> [--inboxId <id>] [--touchId <id>] [--idempotencyKey <k>]   # Turns a conversation into a lead; an open lead of the same conversation and touch is returned (`created: false`); 409 `adsLeadReceiptsNotEnabled` while the lead engine is off
chatbotx ads close-lead <leadId>                  # Closes a conversation lead so the next one is a new occurrence
chatbotx ads erase-lead <leadId>                  # Erases one lead for good (answers cleared on every copy, redelivery not stored, exports invalidated); cannot be undone; needs the `adsAdmin` scope
chatbotx ads erase-contact-leads --contactId <id> # Erases every lead of a contact (the contact stays); needs the `adsAdmin` scope
chatbotx ads export-leads [same filters as list-leads]   # Queues a CSV export; poll `get-lead-export`
chatbotx ads get-lead-export <exportId>           # queued | running | ready | failed | invalidated | expired
chatbotx ads download-lead-export <exportId>      # A private link to the CSV that works for one minute
chatbotx ads recover-leads [--integrationId <id>] # Checks the connected Pages for leads the webhook missed (bounded; repeat until `complete`); 429 `adsLeadRecoveryCoolingDown` within a minute
chatbotx ads list-lead-forms [--integrationId <page integration id>] [--refresh]   # The lead forms of the connected Pages (status, lead count), read live from Meta and kept a few minutes; a Page that cannot be read carries `error`
chatbotx ads get-lead-form <formId> --integrationId <id>   # One form with its questions
chatbotx ads create-lead-form --integrationId <id> --name <text> --questions '[{"type":"FULL_NAME"},{"type":"CUSTOM","label":"Colour","options":["Red"]}]' --privacyPolicy '{"url":"https://...","linkText":"Privacy"}' [--thankYouPage '{"title":"Thanks"}']   # Meta is asked once, never retried: 502 `adsLeadFormCreateUnconfirmed` means check list-lead-forms before creating again; 409 `adsLeadFormNameExists`, `adsLeadFormsTermsNotAccepted` (message has Meta's link), 403 `adsLeadFormsReconnect`; full token
chatbotx ads archive-lead-form <formId> --integrationId <id>   # Archives the form (Meta does not delete forms); full token
chatbotx ads create-lead-form-test-lead <formId> --integrationId <id>   # Meta's test lead (one per form; 409 `adsLeadTestLeadExists`: delete the old one first); shows in list-leads with --isTest, with no contact, trigger or event; full token
chatbotx ads get-lead-form-test-lead <formId> --integrationId <id>   # The form's test lead as Meta reports it
chatbotx ads delete-lead-form-test-lead <formId> <leadId> --integrationId <id>   # Deletes a test lead of that form; a real lead is refused (404 `adsLeadTestLeadNotFound`); full token
chatbotx ads list-lead-form-addresses            # The address Google Ads lead forms deliver to (one per Google Ads account): the URL to paste into the lead form, the last characters of its key, when Google last delivered a lead and a test lead; the key is never returned here
chatbotx ads create-lead-form-address            # Makes that address for the connected Google Ads account and returns its URL and key; the key is shown only in this answer; 409 `adsLeadEndpointExists`, 409 `adsLeadGoogleNotConnected`; needs a full-access token. Then paste both into the lead form's webhook settings in Google Ads, press "Send test data", and read the test lead with `ads list-leads --isTest --network google`
chatbotx ads rotate-lead-form-key <endpointId>   # A new key (returned once); the URL stays; the old key keeps working for 24 hours; needs a full-access token
chatbotx ads delete-lead-form-address <endpointId>   # Deletes the address: deliveries are refused from then on (Google does not retry a refusal; leads stay in Google Ads for 30 days); leads already received stay; needs a full-access token
chatbotx ads list-lead-signals [--leadId <id>] [--state <state>] [--limit <n>] [--cursor <c>]   # What was or will be told to the ad networks about leads (one per lead and stage: qualified, converted), newest first; with `--leadId` also `setup` (whether the lead's ad account sends anything). A status change waits 60 seconds so it can be undone; a stage is sent once per lead
chatbotx ads retry-lead-signal <signalId>         # Tries a failed signal again after the cause was fixed; the same conversion, so it never counts twice; 409 `adsLeadSignalNotRetryable`, 409 `adsLeadSignalLeadErased`; needs a full-access token
chatbotx ads list-lead-signal-destinations        # Where lead status is sent: the connected Google Ads account with its stages and usable conversion actions (`needsSaveAgain` after the account changed), and one entry for each network that cannot send yet with what it needs (`crmDataset` for Meta, `leadManagementScope` for TikTok)
chatbotx ads set-lead-signal-destination --network google --adAccountId <customerId> --stages <json>   # Saves which stages the ad account reports and to which conversion action (`{"qualified":{"conversionActionId":"1"},"converted":{"conversionActionId":"2"}}`); replaces what was saved; only later changes are sent; 409 `adsLeadSignalNetworkNotAvailable`, 409 `adsLeadSignalAccountNotConnected`, 422 `adsLeadSignalActionNotUsable`, 422 `adsLeadSignalSameActionForStages`; needs a full-access token
chatbotx ads test-lead-signal-destination --network google --adAccountId <customerId> --stage qualified|converted [--clickId <id>]   # Asks Google to check the saved action with a click, without recording a conversion; 409 `adsLeadSignalNoClickToTest`; needs a full-access token
chatbotx ads attention                                # What needs fixing now, newest first: accountUnavailable | billingWarning | paymentBlocker | rejected | deliveryIssue | reconnect | syncFailing, with the account, the campaign/ad set/ad (`subject`), `reasonCode`, `openedAt`, `episodeId` [--network --adAccountId --kind --limit --cursor]; from the synced copy, no network call
chatbotx ads check-ad-account --network meta|google|tiktok --adAccountId <id>   # Can a new ad run on this account? `ready` true | false | null (unknown) with `blockers` (disabled | unsettled | inReview | closed | unavailable | noAdvertiseAccess | noPaymentMethod | accessLost); Meta reads the account live through a channel connection [--channel --integrationId --refresh], Google and TikTok use the synced copy
chatbotx ads disconnect-reporting-connection         # Revoke and delete the workspace's Meta Ads connection (needs the `adsAdmin` scope; idempotent, 204)
chatbotx ads disconnect-tiktok-ads                   # Delete the workspace's TikTok Ads authorization and revoke its token at TikTok, best effort (needs the `adsAdmin` scope; idempotent, 204). Connecting is done in the builder.
chatbotx ads analytics-overview                      # Get ad analytics overview
chatbotx ads analytics-timeseries                    # Get daily ad analytics
chatbotx ads find-by-conversions <id>                # Get Ads conversion event
chatbotx ads custom-audiences                        # List custom audiences [--adAccountId]
chatbotx ads retarget-audiences                      # Sync retarget audience

# Messaging ad campaigns
chatbotx ads campaigns                               # List messaging ads
chatbotx ads create-campaign                         # Create messaging ad (422 adAccountNotReady = the ad account has a `blocker`, nothing was created: fix it in Meta)
chatbotx ads campaigns-retry <id>                    # Resume messaging ad creation (same adAccountNotReady check)
chatbotx ads partnership-content                     # List the creator Instagram posts an Instagram channel can promote (integrationId, adAccountId; --permalinks <instagram post link> or --adCodes <code> finds specific posts, repeatable up to 50; 409 adsReconnectRequired = reconnect in the builder)
chatbotx ads partnership-ads                         # Create a PAUSED creator partnership ad from one post (422 adAccountNotReady while the ad account has a `blocker`; adSet: dailyBudgetAmount "10.5" in the ad account's currency, or dailyBudgetMinorUnits; publish/pause/delete it with the campaigns commands)
chatbotx ads campaigns-publish <id>                  # Publish messaging ad
chatbotx ads campaigns-pause <id>                    # Pause published messaging ad
chatbotx ads find-by-campaigns <id>                  # Delete messaging ad campaign/ad set/ad
chatbotx ads campaigns-insights                      # Get messaging ad insights (POST, adIds up to 500)
chatbotx ads campaigns-ad-accounts <channel> <integrationId>  # List integration ad accounts
chatbotx ads find-by-campaigns-ad-accounts <adAccountId>      # Get ad account details; `blocker` is why it cannot run a new ad (disabled, unsettled, inReview, closed, unavailable, noAdvertiseAccess, noPaymentMethod) or null
chatbotx ads campaigns-upload-video                  # Upload campaign video
chatbotx ads campaigns-videos-status <videoId>       # Get campaign video status
chatbotx ads campaigns-messenger-pages               # List Messenger pages (whatsapp channel only)
chatbotx ads campaigns-prerequisites                 # Check messaging ads prerequisites
chatbotx ads connections                             # List messaging-ads connections for channel
chatbotx ads find-by-connections <channel> <integrationId>    # Disconnect messaging ads connection (`ads` or `adsAdmin` scope)
```

---

### `ai-files`

```bash
chatbotx ai-files list                               # List AI knowledge-base files
chatbotx ai-files get <id>
chatbotx ai-files create --name <name>               # [--file --url] (exactly one required); max 25 MB; --url snapshots once (public Google Docs/Sheets/Slides exported)
chatbotx ai-files delete <id>
chatbotx ai-files search --query <text>             # [--agentId | --fileIds <json>] (exactly one) [--limit --similarityThreshold --expectedText]; full token
chatbotx ai-files chunks list <id>                  # [--limit --cursor --fromChunkIndex]; document order; repeat with nextCursor until null
chatbotx ai-files reindex <id>                      # [--chunkingConfig <json>] full token; 409 if a run is active and parameters are sent; poll `ai-files get` until processingRun is success/error
```

Embedding needs an OpenAI or Gemini key on the workspace, or AI Platform with an OpenAI or Gemini provider (then `create`, `reindex` and `search` spend the owner's AI credits; 402 `aiPlatformCreditsExhausted` when none are left; 400 `noEmbeddingProvider` without any). A file with `embeddingOutdated: true` was embedded with another model: search skips it until `ai-files reindex`.

---

### `ai-platform` (scope `integrations`)

```bash
chatbotx ai-platform get                             # enabled / available, provider, models with credit prices; account balances are private
chatbotx ai-platform update --enabled <true|false>   # full token; turning on while available is false → 422 aiPlatformNotConfigured
```

---

### `ai-functions`

```bash
chatbotx ai-functions list
chatbotx ai-functions get <id>
chatbotx ai-functions create --name <name>
chatbotx ai-functions update <id>
chatbotx ai-functions delete <id>
```

---

### `ai-mcp-servers`

```bash
chatbotx ai-mcp-servers list
chatbotx ai-mcp-servers get <id>
chatbotx ai-mcp-servers create --name <name> --url <url>
chatbotx ai-mcp-servers update <id>
chatbotx ai-mcp-servers delete <id>
```

---

### `analytics`

All commands take a time range (`--from --to --timezone`); several also take `--granularity`.

The contact, conversation, message and bot-message commands (everything except the flow, broadcast, sequence, MAC, reflink, magic-link and comment-automation stats) can be narrowed with repeatable `--channels <channel>` and `--inboxIds <id>` flags (for example `--channels messenger --channels whatsapp`); omit them for all channels and integrations. Get the ids and channels from `chatbotx analytics filter-options`.

```bash
chatbotx analytics filter-options                  # Inboxes (ids, channels, status) to filter by
chatbotx analytics contact-counts-per-day
chatbotx analytics new-contact-counts-per-day
chatbotx analytics blocked-contacts-per-day
chatbotx analytics blocked-contacts-count
chatbotx analytics new-contacts-count
chatbotx analytics contacts-count
chatbotx analytics active-contacts-count
chatbotx analytics contacts-by-dimension --dimension <country|channel|source|language>   # [--metric <new|total>]
chatbotx analytics messages-by-admin
chatbotx analytics human-agent-stats               # Per agent: messages, contacts, assignments + avg response / first-response seconds (raw and within working hours; null when no data or no schedule)
chatbotx analytics agent-response-series           # Per agent per day (YYYY-MM-DD in --timezone): the same four averages + reply counts
chatbotx analytics conversation-handoffs
chatbotx analytics conversation-followups
chatbotx analytics conversation-archived
chatbotx analytics conversation-assigned
chatbotx analytics conversation-assigned-by-admin
chatbotx analytics unique-conversations-by-admin
chatbotx analytics bot-messages-by-result             # [--granularity]
chatbotx analytics bot-messages-with-response          # [--granularity]
chatbotx analytics bot-messages-no-response            # [--granularity]
chatbotx analytics bot-messages-ai-providers
chatbotx analytics messages-by-sender                  # [--granularity]
chatbotx analytics broadcasts-stats <broadcastId>       # Get broadcast stats (incl. contactInfo:phoneCaptured / contactInfo:emailCaptured)
chatbotx analytics sequences-steps-stats <sequenceId> <stepId>  # Get sequence step stats
chatbotx analytics mac-active-count                    # No time range — current billing period
chatbotx analytics flows-stats <flowId>                # Get flow analytics
chatbotx analytics reset-flow-stats <flowId>           # Reset flow analytics
chatbotx analytics magic-links-stats --linkId <linkId>
chatbotx analytics magic-links-contacts --linkId <linkId>
chatbotx analytics ref-links-stats --linkId <linkId>
chatbotx analytics ref-links-contacts --linkId <linkId>
# Comment automation stats — any channel's automation id (fb/ig/threads/tiktok)
chatbotx analytics comment-automation-replies --automationId <id>        # Replies sent per day (--from --to: ISO with offset)
chatbotx analytics comment-automation-user-comments --automationId <id>  # [--keyword] [--page --perPage]
chatbotx analytics comment-automation-bot-replies --automationId <id>    # [--keyword] [--page --perPage]
chatbotx analytics comment-automation-errors --automationId <id>         # Failed replies (kept 30 days)
chatbotx analytics comment-automation-contacts --automationId <id> --eventType <eventType>  # No time range
```

---

### `appointment-calendars`

```bash
chatbotx appointment-calendars list
chatbotx appointment-calendars get <id>
chatbotx appointment-calendars create --name <name>
chatbotx appointment-calendars update <id>
chatbotx appointment-calendars active update <id> --active <active>
chatbotx appointment-calendars duplicate add <id>
chatbotx appointment-calendars delete <id>
chatbotx appointment-calendars availability list <id> --startDate <startDate> --endDate <endDate> --contactId <contactId>
```

---

### `appointment-external-calendars`

```bash
chatbotx appointment-external-calendars list          # Connected Google/Outlook calendars
chatbotx appointment-external-calendars delete <integrationId>  # Disconnect
```

---

### `appointment-reminders`

```bash
chatbotx appointment-reminders list                   # [--page --perPage --status]
```

---

### `appointments`

```bash
chatbotx appointments list                            # [--calendarId --tab --search --page --perPage]
chatbotx appointments get <id>
chatbotx appointments create --calendarId <calendarId> --contactId <contactId> --startAt <startAt> --inviteeTimezone <inviteeTimezone>
                                                       # [--conversationId --inboxId]  (book appointment)
                                                       # --inboxId (needs --conversationId) also sends the calendar's confirmation flow
chatbotx appointments cancel add <id>
chatbotx appointments delete <id>
```

---

### `bot-simulator`

```bash
chatbotx bot-simulator link --webchatId <webchatId> --websiteUrl <websiteUrl>  # { url } — preview link for a website + webchat
```

---

### `capabilities`

```bash
chatbotx capabilities list                            # [--include --channel]  Discover workspace ids/names and channel flow policy
```

---

### `schemas`

```bash
chatbotx schemas flow-spec                            # JSON Schema for the flow-spec DSL
```

---

### `comment-automations`

Any channel's comment automation id (fb/ig/threads/tiktok).

```bash
chatbotx comment-automations accounts --type <messenger|instagram|instagramFacebook|threads|tiktok>  # Accounts an automation can be scoped to (pass one's inboxId on create/update)
chatbotx comment-automations missed-comment-run add <id>    # Process missed comments (last 7 days, single-post automations)
chatbotx comment-automations missed-comment-runs list <id>  # { inProgress } — poll until false
chatbotx comment-automations moderation-logs list <id> [--from <iso>] [--to <iso>] [--action hide|delete] [--source rule|ai] [--page --perPage]  # Comments hidden/deleted and why (rule + keyword, or AI categories + reason)
chatbotx comment-automations moderation-summary list <id> [--from <iso>] [--to <iso>] [--action hide|delete] [--source rule|ai]  # { total, hidden, deleted, byRule, byAI, failed, pending }
```

AI moderation itself is configured on the automation: `hideComments.aiModeration` (`enabled`, `engine` = `aiAgent` (default, set `aiAgentId` from `ai-agents list`) or `decision` (an AI Router connection such as Jev: `decisionConnectionId` from `decision-connections list`, `decisionModel` from its `modelCatalog`, optional `decisionThreshold` 0.5–0.95, default 0.7), `categories`, `instruction` (max 1000 characters, 500 with `decision`), `action`) on `fb-comments` / `ig-comments` / `threads-comments` / `tiktok-comments` create/update.

---

### `contact-scans`

```bash
chatbotx contact-scans status --inboxId <inboxId>     # Latest Automatic Customer Scan status for inbox
chatbotx contact-scans list                           # [--page --perPage]
chatbotx contact-scans create --inboxId <inboxId> --scanFromAt <scanFromAt>
chatbotx contact-scans cancel --inboxId <inboxId>    # Cancel running Automatic Customer Scan for inbox
```

---

### `contact-syncs`

Import contacts (with tags and custom fields) from AhaChat into the connected
Messenger, Instagram, Zalo and Telegram pages of the workspace. AhaChat is asked
about each page by itself: no AhaChat token is needed. Nothing imported runs a
trigger, flow or webhook; one sync may run per workspace, and a Contacts-menu
sync may start once every 4 hours.

```bash
chatbotx contact-syncs sources                                   # Connected pages and whether AhaChat has them (found / absent / ambiguous / unavailable) [--provider]
chatbotx contact-syncs sources-schema --inboxId <id>             # Page tags/fields and their mappings
chatbotx contact-syncs sources-mappings --inboxId <id> --tags '[{"externalId":"12","target":{"tagName":"VIP"}}]'
                                                                 # [--fields '[{"externalId":"7","target":{"customFieldId":"..."}}]']
chatbotx contact-syncs availability                              # canSync / blockedReason / nextSyncAt
chatbotx contact-syncs create --sources '[{"inboxId":"<id>"}]'   # [--syncTags --syncCustomFields --overwriteExisting]
chatbotx contact-syncs connect-import --pages '[{"inboxId":"<id>","aiReadsSyncedHistory":false}]'
                                                                 # Just-connected Messenger/Instagram pages: contacts first, then their history sync by itself; needs the contacts and channels scopes
chatbotx contact-syncs sources-retry-history --inboxId <id>      # Re-open a history sync that could not follow an import
chatbotx contact-syncs list                                      # [--page --perPage]
chatbotx contact-syncs get --runId <runId>                       # Run status with per-page counts and the history follow-up
chatbotx contact-syncs cancel --runId <runId>
```

---

### `coupon-topics` / `coupons`

```bash
chatbotx coupon-topics list                           # [--page --perPage]
chatbotx coupon-topics get <id>
chatbotx coupon-topics create --name <name>
chatbotx coupon-topics update <id>
chatbotx coupon-topics archive add <id>
chatbotx coupon-topics unarchive add <id>
chatbotx coupon-topics delete <id>
chatbotx coupons list                                 # [--topicId --status --usage --keyword --page --perPage]
chatbotx coupon-topics issue add <id> --contactId <contactId>       # Issue coupon to contact
chatbotx coupon-topics mark-used add <id> --contactId <contactId>   # Mark issued coupon as used
chatbotx coupon-topics bulk add <topicId> --codes <codes>  # Add coupon codes to a topic
chatbotx coupon-imports upload-url --fileName <name> --mimeType text/csv --size <bytes>
chatbotx coupon-imports create --topicId <id> --fileId <id>
chatbotx coupon-exports create                         # [--topicId --issueStatus --usageStatus --search]
chatbotx coupon-exports get <fileId>                   # Poll a CSV export and obtain its download URL
```

Coupons issued to a specific contact are listed via `contacts coupons list <identifier>` (see `contacts` above).
For CSV imports, use `coupon-imports upload-url`, upload the bytes directly to
the returned URL, then call `coupon-imports create`. MCP clients that only
support JSON tool calls should use `coupon-topics bulk add` instead.

`coupons list` also accepts legacy flags `--issueStatus`, `--usageStatus`, and
`--search`; do not send a legacy flag together with its corresponding PDF name.

---

### `dynamic-images`

```bash
chatbotx dynamic-images list                          # [--page --perPage --name]
chatbotx dynamic-images get <id>
chatbotx dynamic-images create --name <name>
chatbotx dynamic-images update <id>
chatbotx dynamic-images delete <id>
chatbotx dynamic-images enabled update <id> --enabled <enabled>
```

---

### `email-topics`

```bash
chatbotx email-topics list
chatbotx email-topics get <id>
chatbotx email-topics create --name <name>
chatbotx email-topics update <id>
chatbotx email-topics delete <id>
```

---

### `external-webhooks`

```bash
chatbotx external-webhooks list
chatbotx external-webhooks create --url <url> --event <event>  # [--provider make|n8n]
chatbotx external-webhooks delete <id>
```

---

### `facebook-lead-ads`

```bash
chatbotx facebook-lead-ads list
chatbotx facebook-lead-ads get <id>
chatbotx facebook-lead-ads create --pageId <pageId> --formId <formId>
chatbotx facebook-lead-ads update <id>
chatbotx facebook-lead-ads delete <id>
chatbotx facebook-lead-ads pages                      # List eligible Messenger pages
chatbotx facebook-lead-ads forms --pageId <pageId>    # List a page's lead forms
```

---

### `marketing-messages`

```bash
chatbotx marketing-messages pages                     # List connected Messenger Pages
chatbotx marketing-messages ad-accounts               # List ad accounts (needs Marketing Messages connected in the web app)
chatbotx marketing-messages list-campaigns
chatbotx marketing-messages get-campaign <id>         # Status plus delivery counts and errors
chatbotx marketing-messages create-campaign --pageId <pageId> --adAccountId <act_id> --name <name> --budgetType <daily|lifetime> --budgetMajorUnits <n> --targetType <optIn|customAudience> --content <json>
chatbotx marketing-messages update-campaign <id>      # Content is locked after the first message is sent
chatbotx marketing-messages delete-campaign <id>      # Deletes the Meta campaign first
chatbotx marketing-messages campaigns-stop <id>
chatbotx marketing-messages campaigns-resume <id>
chatbotx marketing-messages campaigns-send <id>       # Only for campaigns in status notSent
chatbotx marketing-messages list-audiences [--adAccountId] [--pageId] [--readyOnly]
chatbotx marketing-messages audiences-live            # Live size and readiness
chatbotx marketing-messages create-audience --adAccountId <act_id> --pageId <pageId> --name <name> --headers <json> --rows <json>
chatbotx marketing-messages audiences-rows <id> --headers <json> --rows <json>
chatbotx marketing-messages delete-audience <id>
chatbotx marketing-messages statistics [--adAccountId] [--since] [--until] [--search] [--page] [--perPage] [--sort] [--order]  # Meta insights per campaign + page totals (default: last 30 days)
```

These operations are not in the MCP default tool set; reach them through `search_tools` / `call_tool`.

---

### `fb-comments`

```bash
chatbotx fb-comments list
chatbotx fb-comments get <id>
chatbotx fb-comments create
chatbotx fb-comments update <id>
chatbotx fb-comments delete <id>
chatbotx fb-comments bulk-delete --ids <ids>
chatbotx fb-comments facebook-posts                   # List eligible Facebook posts [--inboxId]
```

---

### `folders`

```bash
chatbotx folders list --folderType <tag|customField>  # [--parentId]
chatbotx folders create --name <name> --folderType <tag|customField>  # [--parentId]
chatbotx folders update <id> --name <name>
chatbotx folders delete <id>
```

---

### `google-ads`

Scope `ads`. Read-only except the Inbox order setting; recording conversions, retrying and connecting stay in the Google Ads settings UI.

```bash
chatbotx google-ads stats --from <YYYY-MM-DD> --to <YYYY-MM-DD>  # Conversion statistics [--tz --channel --conversionActionId]
chatbotx google-ads events                            # List conversion events [--status --channel --conversionActionId --since --until --page --perPage]
chatbotx google-ads connection                        # Connection status, consent and synced conversion actions
chatbotx google-ads order-settings get                # Inbox order reporting: chosen conversion action and the usable ones
chatbotx google-ads order-settings update --enabled true --conversionActionId <id>  # Report confirmed, paid Inbox orders to Google Ads
```

### `tiktok-events`

`connection create` asks TikTok to accept the token first (422 `tiktokPermissionDenied` otherwise).

```bash
chatbotx tiktok-events connection get                 # Pixel, status, test event code, order switches (never the token)
chatbotx tiktok-events connection create --pixelCode <code> --accessToken <token>  # Connect [--testEventCode --sendAllOrders]
chatbotx tiktok-events connection update              # [--testEventCode <code|null> --sendAllOrders <bool> --orderPurchaseEnabled <bool>]
chatbotx tiktok-events connection delete              # Disconnect (history stays)
chatbotx tiktok-events test-event                     # Send a test Purchase [--testEventCode]
chatbotx tiktok-events events                         # Sent events, newest first [--limit --cursor]
```

---

### `ig-comments`

```bash
chatbotx ig-comments list
chatbotx ig-comments get <id>
chatbotx ig-comments create
chatbotx ig-comments update <id>
chatbotx ig-comments delete <id>
chatbotx ig-comments bulk-delete --ids <ids>
chatbotx ig-comments instagram-media --variant <instagram|facebook>  # List eligible media [--inboxId]
```

---

### `ig-stories`

```bash
chatbotx ig-stories list                              # [--trigger <storyReply|storyMention>]
chatbotx ig-stories get <id>
chatbotx ig-stories create                            # --trigger storyReply (default, replies to your story) | storyMention (tagged in their story)
chatbotx ig-stories update <id>                       # trigger is fixed at creation
chatbotx ig-stories delete <id>
chatbotx ig-stories bulk-delete --ids <ids>
chatbotx ig-stories instagram-stories --variant <instagram|facebook>  # List eligible stories [--inboxId]
```

---

### `inboxes`

```bash
chatbotx inboxes list                                 # Connected inboxes; use `id` as `inboxId` elsewhere
chatbotx inboxes update <id> --markReadOnOutbound <true|false>
chatbotx inboxes avatars --inboxIds <id> [--inboxIds <id> ...]  # Page picture URL and page link (`profileUrl`) and network (`provider`) of each Facebook/Instagram/Threads inbox (max 50); other channels are left out
chatbotx inboxes contact-counts                       # Contacts that messaged each inbox (page): `{ inboxId, totalContacts }`; inboxes with none are left out
chatbotx inboxes health get <id>                      # Channel health: account (name, platform id, username, picture), token validity/expiry, scopes, webhook subscription, channel facts; `source` live|database; cached 10 min; `error.type` authorization = reconnect
chatbotx inboxes refresh-info <id>                    # Re-read the channel now (no cache) and store the account name it reports; never refreshes the token
```

---

### `instagram-channels`

```bash
chatbotx instagram-channels list|get <id>
chatbotx instagram-channels settings list <id>         # Welcome flow, ice breakers, persistent menu
chatbotx instagram-channels settings update <id>       # Full replace; pushes to Instagram
chatbotx instagram-channels settings edit <id>         # PATCH: only the fields you send
chatbotx instagram-channels delete <id>                # Disconnect the account (works after the trial ends)
```

---

### `place-categories` / `place-locations` (scope `places`)

Places Near Me: business locations customers can find near them. Categories group locations; a lower `rank` is higher priority.

```bash
chatbotx place-categories list                        # includes locationCount per category
chatbotx place-categories get <id>
chatbotx place-categories create --name <name>        # [--rank <n>] (integer >= 1, default 10)
chatbotx place-categories update <id>                 # Partial (PATCH) [--name --rank]
chatbotx place-categories delete <id>                 # returns uncategorizedLocationCount

chatbotx place-locations list                         # [--name --page --perPage]
chatbotx place-locations get <id>
chatbotx place-locations create --name <name> --latitude <lat> --longitude <long>  # [--categoryId <id>]
chatbotx place-locations update <id>                  # Partial (PATCH) [--name --latitude --longitude --categoryId]; categoryId null clears it
chatbotx place-locations delete <id>
```

Latitude is -90..90 and longitude -180..180 (numbers). Get `categoryId` from `place-categories list`.

---

### `magic-links`

```bash
chatbotx magic-links list                              # [--keyword]
chatbotx magic-links get <id>
chatbotx magic-links create --name <name> --url <url>
chatbotx magic-links update <id>
chatbotx magic-links delete <id>
```

Click stats: `chatbotx analytics magic-links-stats --linkId <id>`.

---

### `media-library`

```bash
chatbotx media-library folders                        # List (GET) / create (POST) folders (names collide, see note)
chatbotx media-library find-by-folders <folderId>      # Rename (PUT) / delete+contents (DELETE), collide, see note
chatbotx media-library files-upload-url --fileName <fileName> --mimeType <mimeType>  # [--size <bytes>] Get presigned upload URL (max 50 MB, returned as maxBytes; an empty or oversized --size is refused with mediaLibraryFileInvalid). Register the file after the PUT: the server measures the stored object
chatbotx media-library files                           # List (GET) / register uploaded file (POST), collide, see note
                                                     # list: [--fileType image] to return images only
chatbotx media-library find-by-files <fileId>          # Get (GET) / delete (DELETE) file, collide, see note
chatbotx media-library files-favourite <fileId> --isFavourite <isFavourite>
chatbotx media-library files-access <fileId>           # Record file access
chatbotx media-library files-retry-processing <fileId>  # Optimize a failed image/video again (statusReason timeout or processingFailed)
chatbotx media-library files-move --fileIds <fileIds>  # [--folderId]
```

---

### `inboxes` AI hand-over (Meta Business AI, scope `integrations`)

```bash
chatbotx inboxes settings list <inboxId>                  # AI hand-over settings + apply-to-all status (applyToAll)
chatbotx inboxes settings update <inboxId> --enabled --scheduleEnabled --timeRanges --gotoFlowId --returnMessage --pauseBotWaitingForStaff
chatbotx inboxes settings edit <inboxId>               # PATCH AI hand-over: only the fields you send, e.g. --enabled false
chatbotx inboxes apply-to-all add <inboxId> --applyToAllCustomers --message <text> --dryRun        # Count only
chatbotx inboxes apply-to-all add <inboxId> --applyToAllCustomers --message <text> --confirmCount <n>
chatbotx inboxes retry add <inboxId>                      # Retry the latest apply-to-all
chatbotx inboxes history list <inboxId>                   # [--page --perPage]
```

### `inboxes` Meta AI agent (Meta Business Agent, scope `integrations`)

Meta's AI answering on a WhatsApp number. `<inboxId>` is the inbox id of the channel (`inboxes list`, or `inboxId` on the WhatsApp channel list). The group is `inboxes` because the routes live under `/v1/inboxes/{inboxId}/meta-business-agent`. Writes are confirmed by the MCP server; `read_only` tokens can only use the reads; a trial-expired workspace can still use `enabled delete` and `store-connection delete`. See `docs/meta-business-agent.md`.

```bash
chatbotx inboxes meta-business-agent list <inboxId>       # Status (notSupported|unavailable|termsRequired|noAccess|notSetUp|off|live|liveForTestNumbers) + setup checklist
chatbotx inboxes setup add <inboxId>                      # Set the agent up at Meta (idempotent)
chatbotx inboxes business-info list <inboxId>
chatbotx inboxes business-info update <inboxId> --description <text> --openingHours <text> --address <text> --email <email> --paymentMethods <text> --deliveryAndShipping <text> --returnPolicy <text> --howToOrder <text>
                                                          # Send at least one; omitted fields keep their value, "null" clears one
chatbotx inboxes faqs list <inboxId>
chatbotx inboxes faq add <inboxId> --question <text> --answer <text>
chatbotx inboxes faqs update <inboxId> <faqId> --question <text> --answer <text>   # The id can change: use the returned one
chatbotx inboxes faq delete <inboxId> <faqId>
chatbotx inboxes instructions list <inboxId>              # reviewStatus: active|inReview|blocked
chatbotx inboxes instruction add <inboxId> --name <name> --whenToUse <text> --instructions <text>   # name is normalized to a slug
chatbotx inboxes instructions update <inboxId> <instructionId> --name --whenToUse --instructions
chatbotx inboxes instruction delete <inboxId> <instructionId>
chatbotx inboxes store-connection list <inboxId>          # Products/opening-hours connection: notConnected|connecting|connected|failed|disconnecting
chatbotx inboxes store-connection update <inboxId>        # Connect the store (PUT; needs a visible product; takes tens of seconds)
chatbotx inboxes store-connection delete <inboxId>        # Disconnect; the token stops working at once
chatbotx inboxes test-message add <inboxId> --message <text> [--conversationId <id>]   # Try the agent as a customer; 60/hour per inbox
chatbotx inboxes enabled update <inboxId> [--audience everyone|testNumbersOnly]   # Turn the agent on (PUT); without --audience the number keeps its current audience
chatbotx inboxes enabled delete <inboxId>                 # Turn it off; conversations it held return to the bot on the customer's next message
chatbotx inboxes setup-summary list <inboxId>             # Counts for the optional setup; a failing part is {state: unavailable}
chatbotx inboxes audience list <inboxId>                  # Who the agent answers + the test list
chatbotx inboxes audience update <inboxId> --audience everyone|testNumbersOnly
chatbotx inboxes test-number add <inboxId> --phoneNumber <+84...> | --bsuid <id>   # Exactly one; a repeat returns alreadyPresent
chatbotx inboxes test-number delete <inboxId> <testNumberId>
chatbotx inboxes no-reply-chats list <inboxId>            # [--outcome pending|autoTaken|flagged --cursor --limit] test-only chats with no reply seen
chatbotx inboxes behaviour list <inboxId>
chatbotx inboxes behaviour update <inboxId> --releaseAfterHandoff <bool> --handoffMessage <json> --followUp <json> --neverSayPhrases <json>   # Send at least one
chatbotx inboxes websites list <inboxId>
chatbotx inboxes website add <inboxId> --crawl wholeSite|onlyTheseUrls --url <https url> [--urls <json>]   # Public https only
chatbotx inboxes websites update <inboxId> <websiteId> --crawl --url [--urls]   # PUT: send every field
chatbotx inboxes website delete <inboxId> <websiteId>
chatbotx inboxes files list <inboxId>
chatbotx inboxes upload add <inboxId> --fileName <name.pdf> --sizeBytes <n>   # Returns uploadUrl: PUT the bytes within 5 minutes
chatbotx inboxes complete add <inboxId> <uploadId>        # Starts sending the file to Meta (202); then poll `inboxes upload get`
chatbotx inboxes upload get <inboxId> <uploadId>
chatbotx inboxes upload delete <inboxId> <uploadId>       # Clears a failed upload that never reached Meta (no Meta file); anything else is refused
chatbotx inboxes check add <inboxId> <uploadId>           # Settles an outcomeUnknown upload by listing Meta's files
chatbotx inboxes file delete <inboxId> <fileId>
chatbotx inboxes connectors list <inboxId>
chatbotx inboxes connector get|delete <inboxId> <connectorId>
chatbotx inboxes connector add <inboxId> --name --description --baseUrl --protocol http|mcp --auth <json>   # Secrets are write-only
chatbotx inboxes connectors update <inboxId> <connectorId> --description --baseUrl --userAuthInjection --requiresCertificate
chatbotx inboxes credentials update <inboxId> <connectorId> --credentials <json>   # Replaces the WHOLE credential set
chatbotx inboxes certificate update <inboxId> <connectorId> --clientCertificate <pem> --clientKey <pem> [--caCertificate <pem>]
chatbotx inboxes tool-refresh add <inboxId> <connectorId> # MCP only; sync: ready|pending|error
chatbotx inboxes logs list <inboxId> <connectorId> --view events|summary [--since --until --toolId --limit --topN --includeStats true]   # Full-access token only
chatbotx inboxes tools list <inboxId> <connectorId>
chatbotx inboxes tool get|delete <inboxId> <connectorId> <toolId>
chatbotx inboxes tool add <inboxId> <connectorId> --name --description --request <json> --requiresUserAuth <bool>   # Not for MCP or the store connection
chatbotx inboxes tools update <inboxId> <connectorId> <toolId> [--name --description --request --requiresUserAuth]
chatbotx inboxes test-run add <inboxId> <connectorId> <toolId> --input <json>   # Calls the real service once; full-access token; 20/min per inbox; never retried
chatbotx inboxes steps list <inboxId> <conversationId>    # Why the agent answered a test chat; full-access token only
chatbotx inboxes budget list <inboxId>                    # Usage limits of the business portfolio (+ version)
chatbotx inboxes budget update <inboxId> --expectedVersion <v> --budgets <json>   # Replaces the whole list
```

Diagnostic data (`logs`, `test-run`, `steps`) can hold customer data or tokens: a `read_only` token is refused even on a GET, nothing is cached or replayed for an `Idempotency-Key`, and each text field is cut at 64 KB (`truncated: true`). Deletes stay allowed on a trial-expired workspace.

### Conversation thread control (scope `inbox`)

```bash
chatbotx conversations thread-control add <id> --contactInboxId <id> --action take|release|pass|sync [--targetRole ai_agent|ctwa|customer_service|escalation|marketing|utility] [--metadata <note>]
# --action sync only refreshes the stored thread owner from the channel
# --targetRole is for pass only (omit it, or escalation, to hand over to the escalation partner)
# --metadata is a note (max 2000 chars) delivered verbatim to the receiving app, for take and pass only
```

### `workspace` settings (scope `settings`)

```bash
chatbotx workspace settings get                       # Get workspace settings
chatbotx workspace settings update --defaultReply --defaultReplyFrequency --smartResponseDelaySeconds --capiLimitedDataUse --logo
                                                    # also --targetCountry --language --timezone --timeDisplayFormat 24-hour|12-hour --brandColor --developmentMode
```

### `whatsapp` calls (scope `integrations`)

```bash
chatbotx whatsapp calls                              # [--activity --inboxId --agentUserId --cursor]
chatbotx whatsapp calls-recording <id>               # 15-minute signed playback URL
chatbotx whatsapp calls-transcript <id>
chatbotx whatsapp calls-summary <id>
chatbotx whatsapp calls-summary-providers            # Connected AI providers for a summary
chatbotx whatsapp calls-summary-generate <id> [--provider <provider>]  # Write/replace the AI summary; provider optional when only one is connected
chatbotx whatsapp templates-catalog-products         # [--keyword] Meta Catalog product search
chatbotx whatsapp-channels sync add <id>             # Sync WhatsApp templates from Meta
chatbotx whatsapp-channels dataset update <id> [--datasetId <id>]    # Set the CAPI dataset; omit --datasetId to create one (also instagram/messenger)
chatbotx whatsapp-channels test-event-code update <id> --testEventCode <code>         # "" clears it
chatbotx whatsapp-channels capi delete <id>                       # Disconnect CAPI (also instagram/messenger)
chatbotx whatsapp-channels test-event add <id> [--testEventCode <code>] (--contact id:<id>|phone:<n>|email:<e> | --messagingId <id>)  # name the customer: one of --contact / --messagingId is required, none is picked for you; returns contactId
chatbotx whatsapp-channels custom-connection update <id> --datasetId <id> --accessToken <token>  # Paste a dataset ID + access token (also instagram/messenger); needs a full token with scope `ads`; 5 attempts/min
```

### `channel-integrations`

```bash
chatbotx channel-integrations list                    # [--channel] Connected WhatsApp/Messenger/Instagram/Zalo/TikTok channels
chatbotx whatsapp-channels list|get <id>              # Same data per channel; also instagram-channels, tiktok-channels
chatbotx whatsapp-channels handover-resume-flow update <id> --handoverResumeFlowId <flowId|null>
chatbotx whatsapp-channels routing-roles list <id>    # This app's Conversation Routing roles as last checked (null = never)
chatbotx whatsapp-channels routing-roles sync <id>    # Ask Meta again (GET routing_roles) and store the answer
chatbotx whatsapp-channels payment-settings list <id>   # Whether Pix payment-request buttons are sent with redirect (APPSWITCH)
chatbotx whatsapp-channels payment-settings update <id> --pixRedirectEnabled <true|false>   # Only after Meta has onboarded the business
```

### `messenger-channels`

```bash
chatbotx messenger-channels list
chatbotx messenger-channels get <id>
chatbotx messenger-channels handover-resume-flow update <id> --handoverResumeFlowId <flowId|null>
chatbotx messenger-channels tag-sync update <id> --enabled <enabled>
chatbotx messenger-channels settings list <id>         # Welcome flow, persistent menu, personas, ice breakers
chatbotx messenger-channels settings update <id>       # Full replace; pushes to Facebook
chatbotx messenger-channels settings edit <id>         # PATCH: only the fields you send; personas take {name, profilePictureUrl}
chatbotx messenger-channels delete <id>                # Disconnect the Page (works after the trial ends)
chatbotx messenger-channels system-user-connect --accessToken <System User token> [--pageIds <json>]   # Connect Pages with a pasted Meta System User token (Business settings > System users > Generate token). Without --pageIds: preview only (no Page is connected): app, permissions (with missingOptionalScopes: the recommended and add-on ones the token lacks), every Page with selectable/unavailableReason/connectedWhere/integrationId, and the token's tokenExpiresAt (generate it with Token expiration: Never). With --pageIds (JSON array of 1-20 Page ids): one outcome per Page (connected, alreadyConnected, notListed, missingTask, quotaExceeded, failed...); a connected Page carries `warning` subscriptionFailed|followUpFailed when something after the connect failed (subscriptionFailed: run `system-user-token update` again with the same token). If the token belongs to a Meta app this account does not hold, the call fails with `metaTokenForAnotherApp` (data.appId, data.appName); when the call acts as the workspace owner on the cloud edition (an owner's account API token or MCP connection, not a workspace API token) that app is added as the owner's own Meta app by its id alone and the token is checked again. When `app.source` is `ownApp`, messages arrive only after the workspace owner enters the Callback URL and Verify token shown in the builder (Messenger settings > the Page's integration info) in the Meta app's Webhooks and subscribes the listed fields. The token is verified and discarded, never stored or returned; the response never carries a verify token or app secret
chatbotx messenger-channels system-user-token update <id> --accessToken <System User token> [--applyTo <page|same_system_user>] [--dryRun <true|false>]   # Replace the token of a Page connected with a System User token (`connectedWith: system_user` in list/get; also converts a Facebook-login Page of the same Meta app). --dryRun reports each Page's outcome and permission diff without saving (the response also has tokenExpiresAt: 0 never, null unreported); same_system_user also updates this workspace's other Pages of the same System User; each Page reports its own outcome (updated, subscriptionFailed, notListed, missingTask, missingPageToken, quotaExceeded, failed, conflict), so one Page's failure never aborts the others. When `app.source` is `ownApp`, messages arrive only after the workspace owner enters the Callback URL and Verify token shown in the builder (Messenger settings > the Page's integration info) in the Meta app's Webhooks and subscribes the listed fields. Refresh and reconnect-by-login are refused for these Pages (409 connectionManualTokenUpdateRequired)
chatbotx messenger-channels comment-helpers list <id>   # Helper accounts ("nick phụ") answering this page's comments, their status, and the page's switches
chatbotx messenger-channels comment-helpers connect-link <id> [--reconnect]   # Link a workspace super admin opens to log a helper account in to Facebook; 400 helperAccountLimitReached at 50 (unless --reconnect)
chatbotx messenger-channels comment-helpers settings <id> [--commentHelperEnabled --commentHelperForInboxReplies --commentHelperFallbackToMainToken]   # PATCH: only the fields you send
chatbotx messenger-channels comment-helpers delete <id> --helperId <helperId>
chatbotx messenger-channels comment-helpers invite <id>          # One-use, 24-hour link the helper's owner opens to add their Facebook account, no ChatbotX login; URL shown only here
chatbotx messenger-channels comment-helpers list-invites <id>    # Invite links still usable (no URLs)
chatbotx messenger-channels comment-helpers revoke-invite <id> --inviteId <inviteId>
```

---

### `messenger-personas`

```bash
chatbotx messenger-personas list                       # Personas across every connected page
```

---

### `leaderboards`

```bash
chatbotx leaderboards list                              # [--status --platform --keyword --page --perPage] with live counters + per-status summary
chatbotx leaderboards get <id>
chatbotx leaderboards default-rules --platform <platform>   # Recommended scoring rules to start `create` from
chatbotx leaderboards telegram-chats --inboxId <id>     # Telegram groups/channels (bot is admin) for scope.telegramChatIds
chatbotx leaderboards create --name <name> --platform <platform> --startsAt <iso> --endsAt <iso>   # Draft; --inboxId from `inboxes list` (--minigameId for gamification)
chatbotx leaderboards update <id>
chatbotx leaderboards delete <id>                       # Draft, paused or finished only
chatbotx leaderboards publish add <id>                  # Draft → active (starts scoring)
chatbotx leaderboards pause add <id>
chatbotx leaderboards start add <id>                    # Resume a paused leaderboard
chatbotx leaderboards finish add <id>                   # Freeze scores (also automatic at endsAt)
chatbotx leaderboards reset-point add <id>              # Danger: every score → 0 (active only)
chatbotx leaderboards top list <id>                     # [--limit] current top N with names
chatbotx leaderboards view-link list <id>               # [--contactId] short public link /lb/<code> (that contact's code when given)
chatbotx leaderboards export add <id>                   # Queue participants CSV → fileId
chatbotx leaderboards find-by-exports <fileId>          # Export status + downloadUrl
chatbotx leaderboards trigger-reward add <id>           # Send the reward flow to the top N (finished only, once)
chatbotx leaderboards participants list <id>            # [--keyword --filter top10|top50|banned]
chatbotx leaderboards adjust add <id> <contactId> --delta <n> --reason <text>
chatbotx leaderboards ban add <id> <contactId>          # [--reason]
chatbotx leaderboards unban add <id> <contactId>        # [--reason]
chatbotx leaderboards reset <id> <contactId>            # One participant's score → 0
chatbotx leaderboards history list <id> <contactId>     # Score changes during the campaign (anti-cheat)
chatbotx leaderboards audit-log list <id>               # Manual adjustments, resets, bans
```

---

### `mini-apps` (scope `mini-apps`)

Mini Apps are WhatsApp Flow forms (Flow JSON 7.3) with a public web link for any channel. `customFieldMappings` (`{ "<input name>": "<custom field id>" | null }`) saves answers submitted through the link to the contact's custom fields; a new `flowJson` keeps existing mappings by input name.

```bash
chatbotx mini-apps list                                 # [--name --page --perPage]
chatbotx mini-apps get <id>                             # Flow JSON, validation issues, public URL, WhatsApp publications
chatbotx mini-apps flow-json <id>                       # Only the WhatsApp Flow JSON (same as the dashboard's Copy JSON)
chatbotx mini-apps validate --flowJson <json>           # Check Flow JSON against Meta's rules without saving
chatbotx mini-apps create --name <name>                 # [--flowJson <json> --customFieldMappings <json>]; no --flowJson = one-screen starter
chatbotx mini-apps update <id>                          # [--name --enabled --flowJson --customFieldMappings]
chatbotx mini-apps delete <id>                          # [--deleteWhatsappFlows] also deletes draft Flows / deprecates published ones on Meta; returns each Flow's outcome
chatbotx mini-apps bulk-delete --ids <ids>              # [--deleteWhatsappFlows]
chatbotx mini-apps duplicate <id>                       # Copy as "<name> - Copy" (answers and WhatsApp publications are not copied)
chatbotx mini-apps publish-whatsapp <id> --integrationWhatsappId <id>   # Push and publish at once; id from `whatsapp-channels list`
chatbotx mini-apps whatsapp-draft push <id> --integrationWhatsappId <id>      # Push to WhatsApp as a DRAFT (not published); refused while the Flow is live on that number — use publish-whatsapp to update it
chatbotx mini-apps whatsapp-preview <id> --integrationWhatsappId <id>         # Meta's temporary preview link (draft or published)
chatbotx mini-apps whatsapp-draft publish <id> --integrationWhatsappId <id>   # Publish the draft exactly as previewed
chatbotx mini-apps whatsapp-draft delete <id> <integrationWhatsappId>         # Delete the draft from Meta; a Flow live there (by Meta's current status) is refused and never deprecated. Returns `deleted` or `missing`
chatbotx mini-apps submissions list <id>                # Answers from the public link (uploaded files as public URLs)
```

---

### `minigames`

```bash
chatbotx minigames list                                # [--page --perPage]
chatbotx minigames get <id>
chatbotx minigames create --name <name> --type <type>
chatbotx minigames update <id>                          # Full replace (PUT) / partial (PATCH) collide, see note
chatbotx minigames duplicate <id>                       # Copy as "<name> - Copy", disabled (prizes, plays and counters are not copied)
chatbotx minigames delete <id>
chatbotx minigames bulk-delete --ids <ids>
chatbotx minigames enabled update <id> --enabled <enabled>
chatbotx minigames plays list <id> --contactId <contactId>   # Contact's play records
chatbotx minigames players list <id>                    # Contacts who played, with counts/prizes
```

---

### `polls` (scope `polls`)

```bash
chatbotx polls list                                    # Newest first, each with votesCount
chatbotx polls get <id>                                # Poll with candidates and per-candidate votesCount
chatbotx polls create --name <name> --startsAt <iso> --endsAt <iso> --candidates <json>   # 2-10 candidates; [--afterVoteFlowId <id>] from `flows list`
chatbotx polls update <id>                             # Partial (PATCH); send candidate ids to keep their votes, omitted candidates are deleted with their votes
chatbotx polls delete <id>
chatbotx polls bulk-delete --ids <ids>
chatbotx polls links list <id>                         # omnichannelUrl + one deep link per connected voting inbox
chatbotx polls analytics list <id>                     # Vote totals, gender split, per-candidate votes and percentages
```

---

### `pipelines` (scope `pipelines`)

CRM kanban boards: pipelines hold ordered stages, custom fields and items (one per contact deal, ticket or card).

```bash
chatbotx pipelines list                                 # Pipelines with item counts
chatbotx pipelines get <id>                             # Stages (left to right) and custom fields
chatbotx pipelines create --type <opportunity|ticket|custom> --name <name>
chatbotx pipelines update <id>                          # [--name --referenceName --currency <code|null> --settings <json>]; follows the workspace default currency until `--currency` sets its own, `null` follows it again
chatbotx pipelines duplicate <id>                       # Structure only, no items
chatbotx pipelines delete <id>                          # With all its stages and items
chatbotx pipelines stage add <id> --name <name>         # [--description --textColor --backgroundColor]
chatbotx pipelines stages update <id> <stageId>         # [--name --description --textColor --backgroundColor]
chatbotx pipelines stages reorder <id> --stageIds <json>
chatbotx pipelines stage delete <id> <stageId>          # [--moveItemsToStageId]; >2000 items runs in the background
chatbotx pipelines fields list <id>                     # Custom fields in display order
chatbotx pipelines field add <id> --name <name> --referenceName <ref> --type <type>  # [--required]
chatbotx pipelines items list <id>                      # [--stageId --status --priority --assigneeMemberId (comma lists) --fieldConditions <json> --contactId --search --sort (manual needs exactly one --stageId) --direction (default asc for manual, desc otherwise) --limit --cursor]
chatbotx pipelines stage-totals <id>                    # Item count and value per stage; same filters as items list
chatbotx pipelines item add <id> --contactId <id> --title <title>  # [--value --priority --stageId --dueDate --idempotencyKey]
chatbotx pipelines item move <id> <itemId> --stageId <id>  # Moves and reorders: [--beforeItemId <id> | --afterItemId <id> | --placement <top|bottom>] (at most one; anchor must be in the stage); no placement = a stage change goes on top
chatbotx pipelines item transfer <id> <itemId> --destinationPipelineId <id>
chatbotx pipelines comments list <id> <itemId>          # Newest first, 100 per page [--cursor]
chatbotx pipelines comment add <id> <itemId> --text <text>
chatbotx pipelines attachment add <id> <itemId> --mediaLibraryFileId <id>  # One file per call; upload with mediaLibrary first (needs `media` + `pipelines` scopes)
chatbotx pipelines attachment delete <id> <itemId> <mediaLibraryFileId>  # Detaches only; the file stays in the media library
chatbotx pipelines stats <id> --from <YYYY-MM-DD> --to <YYYY-MM-DD>  # [--timezone]
chatbotx contacts pipeline-items list <identifier>      # A contact's items across pipelines
```

---

### `orders`

```bash
chatbotx orders list                                    # [--status --source --paymentStatus --fulfillmentStatus --adSource --contactId --from --to --keyword --page --perPage]
chatbotx orders export                                  # The same filters as list, as one CSV (up to 5000 rows)
chatbotx orders get <id>                                # Lines, totals and status history
chatbotx orders quote --items <json>                    # What create would charge now [--shippingType --shippingTotal --discountAmount --discountCode]; writes nothing
chatbotx orders create --items <json>                   # From product ids [--paymentMethod cod|stripe|paypal|bankTransfer --markPaid --conversationId --shippingTotal --discountAmount --contact --customerName --customerPhone --shippingAddress --note]; a line may carry `unitPrice`
chatbotx orders update <id>                             # Customer details only [--customerName --customerPhone --customerEmail --shippingAddress --note]
chatbotx orders mark-paid <id>                          # Cash on delivery / bank transfer → paid; answers whether a Purchase went to Meta
chatbotx orders payment-link add <id>                   # Stripe/PayPal page to pay a pending online order; send `url` to the customer
chatbotx orders accept <id>                             # pending → accepted; an online order only once paid; a manual order needs a phone [--message, sent to the customer]
chatbotx orders ship <id>                               # accepted → shipped [--message]
chatbotx orders conclude <id>                           # → completed; COD becomes paid [--message]
chatbotx orders cancel <id>                             # [--message as the reason] puts stock back; refunds an online payment first
chatbotx orders delete <id>                             # Puts stock back unless completed/cancelled; an open order paid online must be cancelled instead
```

An order paid online (`--paymentMethod stripe|paypal`, needs `--contact`) waits
30 minutes for its payment and is cancelled if none comes; nothing about it is
announced until it is paid.

While the store source is Shopify or WooCommerce, `orders list` shows the
orders mirrored from that store (`source: shopify` or `woocommerce`, with
`externalName` such as `#1004`, fulfillment and tracking); they are read-only
here — accept/ship/conclude/cancel/delete answer `externalStoreManaged`.

---

### `shopify` (scope `ecommerce`)

```bash
chatbotx shopify get                                    # The connected store, its last sync and counts, or connected: false (never a credential)
chatbotx shopify create --authKind token --shopDomain <store.myshopify.com> --accessToken <shpat_…> --apiSecret <secret>
chatbotx shopify create --authKind clientCredentials --shopDomain <store.myshopify.com> --clientId <id> --clientSecret <secret>
chatbotx shopify sync [--scope all|products|orders]     # Queue a sync; poll `shopify get` until syncStatus is succeeded or failed
chatbotx shopify delete                                 # Disconnect: remove the webhooks, switch the store back to its own catalog
```

Connecting checks the credentials, subscribes the store's webhooks, stores the
credentials encrypted and queues a full sync (products, discount codes, the
last 60 days of orders). Then switch the store to it with `chatbotx ecommerce
settings update --general '{"storeSource":"shopify"}'`; choose the checkout with
`--checkout '{"externalCheckoutMethod":"webCheckout"}'` (or `inApp`). Shopify
products, categories, vendors and discount codes are read-only here — a
product's `status` included, which follows Shopify (`externalStoreManaged`).

---

### `woocommerce` (scope `ecommerce`)

```bash
chatbotx woocommerce get                                # The connected store, its last sync and counts, or connected: false (never a credential)
chatbotx woocommerce create --siteUrl <https://example.com> --consumerKey <ck_…> --consumerSecret <cs_…>
chatbotx woocommerce sync [--scope all|products|orders] # Queue a sync (and turn disabled webhooks back on); poll `woocommerce get`
chatbotx woocommerce delete                             # Disconnect: remove the webhooks, switch a WooCommerce store back to its own catalog
```

The keys come from WooCommerce → Settings → Advanced → REST API (Read/Write);
the store must be on `https://` with permalinks not set to Plain. Connecting
checks the keys, registers the store's webhooks (signed with a secret
generated on connect), stores the keys encrypted and queues a full sync
(products, coupons, the last 60 days of orders). Then switch the store to it
with `chatbotx ecommerce settings update --general
'{"storeSource":"woocommerce"}'`. With `externalCheckoutMethod: webCheckout`
the web shop creates an unpaid order on WooCommerce and sends the customer to
its payment page; `inApp` places a cash-on-delivery order. Mirrored rows are
read-only here (`externalStoreManaged`).

---

### `payment-providers`

```bash
chatbotx payment-providers list                         # Connected Stripe / PayPal accounts (never a key) and whether Stripe Connect is available
chatbotx payment-providers connect-link list <provider> # Settings → Integrations page where a super admin connects stripe|paypal
chatbotx payment-providers stripe-api-key --secret-key <sk_…> # Connect the store's own Stripe account with its secret key (no Stripe Connect needed)
chatbotx payment-providers delete <provider>            # Disconnect stripe|paypal and stop offering it at checkout (refused while open orders need it)
```

Connecting decides which account receives the store's money. Stripe Connect
(OAuth) and PayPal are connected in the browser: give the `connect-link` URL to
a super admin of the workspace. Stripe can also be connected with the store's
own secret key (`stripe-api-key`) — only send a key the store owner gave you;
it is stored encrypted and never returned.

Offer a connected provider at checkout with `chatbotx ecommerce settings update
--payments '{"paymentMethods":["cod","stripe"]}'`. PayPal does not take every
currency (not VND).

---

### `open-hours`

```bash
chatbotx open-hours list                                # Named schedules for the store and vendors
chatbotx open-hours create --name <name> --ranges <json>  # [{"day":1,"from":"09:00","to":"17:00"}]
chatbotx open-hours update <id>                         # [--name --ranges]
chatbotx open-hours delete <id>                         # Users become always open
```

---

### `ecommerce`

```bash
chatbotx ecommerce settings get                         # Store settings (general/payments/shipping/checkout)
chatbotx ecommerce settings update                      # [--general <json> --payments <json> --shipping <json> --checkout <json>] partial per group
chatbotx ecommerce order-message-templates get          # Templates Inbox orders are confirmed with, per inbox (WhatsApp, Zalo ZNS)
chatbotx ecommerce order-message-templates update       # [--whatsapp <json> --zaloZns <json>] replaces them; {} = the confirmation text
chatbotx ecommerce ad-signals get                       # Which ad platforms paid Inbox orders are reported to (Meta, Google Ads, TikTok)
chatbotx ecommerce ad-signals update                    # [--meta <json> --googleAds <json> --tiktok <json>] only the platforms given
chatbotx ecommerce analytics                            # Sales dashboard [--from YYYY-MM-DD --to YYYY-MM-DD], workspace timezone; today by default
```

---

### `discount-codes`

```bash
chatbotx discount-codes list                            # Coupons, newest first [--code --page --perPage]
chatbotx discount-codes get <id>                        # With usedCount
chatbotx discount-codes generate-code                   # Suggests a free random code
chatbotx discount-codes create --code <code> --discountType <percentage|fixedAmount|freeShipping>  # [--discountValue --appliesTo --categoryId --productIds --minimumType --minimumValue --usageLimit --oncePerCustomer --eligibility --customerFilter --startsAt --endsAt --autoApply --isActive]
chatbotx discount-codes update <id>                     # Partial (PATCH), checked as a whole code
chatbotx discount-codes active update <id> --isActive <isActive>
chatbotx discount-codes delete <id>                     # Orders keep the code and amount
chatbotx discount-codes validate --code <code> --items <json>  # What it takes off now [--contact --shippingType]; uses nothing up
```

---

### `webshop`

```bash
chatbotx webshop link                                   # Shop link signed for a customer [--contact --page cart|categories --productId --vendorId --categoryId]; no --contact = preview link
```

---

### `carts`

```bash
chatbotx carts get <identifier>                         # A customer's cart (id:123 / email:… / phone:…), priced like an order
```

---

### `product-categories`

```bash
chatbotx product-categories list                        # [--parentId --name] whole tree by default
chatbotx product-categories create --name <name>       # [--parentId --rank --imageUrl --isVisible]
chatbotx product-categories update <id>                 # [--name --parentId --rank --imageUrl --isVisible]
chatbotx product-categories visible update <id> --isVisible <isVisible>  # Show/hide without resending the name
chatbotx product-categories delete <id>
```

---

### `product-vendors`

```bash
chatbotx product-vendors list                           # With product counts [--name --page --perPage]
chatbotx product-vendors create --name <name>           # [--shortDescription --phone --storeAddress --imageUrl --isActive --discountPercent --minimumOrderValue --openHoursId --categoryId --subcategoryId --rank]
chatbotx product-vendors update <id>                    # Partial (PATCH)
chatbotx product-vendors delete <id>                    # Products are kept, without a vendor
```

---

### `products`

```bash
chatbotx products list                                 # [--page --perPage]
chatbotx products get <id>
chatbotx products sendable --channel <channel>          # Products a `sendProducts` flow step can show [--keyword --page --perPage]; ready=false + reason when unsupported/no catalog
chatbotx products create --name <name>
chatbotx products update <id>                           # Full replace
chatbotx products active update <id> --isActive <isActive>  # Show/hide without replacing
chatbotx products delete <id>
chatbotx products bulk-delete --ids <ids>
chatbotx products import-template                       # XLSX template as base64 [--language]
chatbotx products imports-upload-url --fileName <name> --mimeType <mime> --fileSize <bytes>
chatbotx products imports-files-headers <fileId>        # Column headers + suggestedColumnMap
chatbotx products imports create --fileId <id>          # [--columnMap <json> --format <csv|xlsx>] columns recognised by name when omitted; 409 while one runs
chatbotx products imports list                          # [--page --perPage --status --keyword --sort]
chatbotx products find-by-imports <id>                  # Get one product import job
chatbotx products meta-catalog delete                   # Disconnect Meta Catalog; 409 while a sync runs
chatbotx products meta-catalog-items                    # [--keyword] Search catalog items (max 20, ordered by name; use --keyword); returns each `retailerId` (e.g. a `sendViewCatalog` step's `thumbnailProductId`); `connected` false when none
```

---

### `qr-codes`

```bash
chatbotx qr-codes list
chatbotx qr-codes get <id>
chatbotx qr-codes create --name <name>
chatbotx qr-codes update <id>
chatbotx qr-codes delete <id>
```

---

### `questionnaires`

```bash
chatbotx questionnaires list
chatbotx questionnaires get <id>
chatbotx questionnaires create --name <name>
chatbotx questionnaires update <id>                     # Full replace
chatbotx questionnaires delete <id>
chatbotx questionnaires rename update <id> --name <name>
chatbotx questionnaires duplicate add <id>
chatbotx questionnaires submissions list <id>           # [--page --perPage]
chatbotx questionnaires submission get <id> <submissionId>
chatbotx questionnaires submission delete <id> <submissionId>
chatbotx questionnaires stats list <id>                 # Submission/completion stats
```

---

### `ref-links`

```bash
chatbotx ref-links list                              # [--keyword --sort]
chatbotx ref-links get <id>
chatbotx ref-links create --name <name>
chatbotx ref-links update <id>
chatbotx ref-links delete <id>
chatbotx ref-links chat-widget list <id>             # Chat widget settings + embedCode (<script> tag)
chatbotx ref-links chat-widget update <id>           # Replace all widget settings (--authorizedDomains --hiddenInboxIds --logoFileId --logoBackgroundColor --brandName --brandUrl)
```

---

### `smtp-integrations`

```bash
chatbotx smtp-integrations list
chatbotx smtp-integrations get <id>
chatbotx smtp-integrations create --username <username> --password <password> --fromAddress <fromAddress>
                                                        # [--provider --imap]; imap {enabled,host?,port?,mailbox?,username?,password?} = receive mail by IMAP polling
chatbotx smtp-integrations update <id>                  # [--imap] same shape; omit to leave receiving unchanged. get/list show provider, imapEnabled, lastPolledAt, lastPollError, inboundWebhookIssued
chatbotx smtp-integrations get-inbound-webhook <id>    # relay providers (SendGrid/Mailgun/Postmark/Brevo): secret URL to paste into the provider's inbound-parse settings
chatbotx smtp-integrations rotate-inbound-webhook <id> # replace that URL; the old one stops working at once
chatbotx smtp-integrations delete <id>
```

---

### `spreadsheets`

```bash
chatbotx spreadsheets list
chatbotx spreadsheets get <id>
chatbotx spreadsheets create --url <url>               # Connect a Google Sheets spreadsheet
chatbotx spreadsheets update <id>
chatbotx spreadsheets delete <id>
chatbotx spreadsheets worksheets list <id>
chatbotx spreadsheets headers list <id> <worksheetName>
```

---

### `threads-comments`

```bash
chatbotx threads-comments list
chatbotx threads-comments get <id>
chatbotx threads-comments create
chatbotx threads-comments update <id>
chatbotx threads-comments delete <id>
chatbotx threads-comments bulk-delete --ids <ids>
chatbotx threads-comments threads-posts                # List eligible Threads posts [--inboxId]
```

---

### `tiktok-channels`

```bash
chatbotx tiktok-channels list|get <id>
chatbotx tiktok-channels comment-to-message list <id>  # Live state from TikTok
chatbotx tiktok-channels comment-to-message update <id> --enabled <enabled>
chatbotx tiktok-channels welcome-flow list <id>        # Flow sent to a contact's first message (null = none)
chatbotx tiktok-channels welcome-flow update <id> --welcomeFlowId <flowId|null>  # That first message skips Keywords and Default Reply
```

---

### `tiktok-comments`

```bash
chatbotx tiktok-comments list
chatbotx tiktok-comments get <id>
chatbotx tiktok-comments create
chatbotx tiktok-comments update <id>
chatbotx tiktok-comments delete <id>
chatbotx tiktok-comments bulk-delete --ids <ids>
```

---

### `token`

```bash
chatbotx token list                                    # Calling token's workspaceId, permission, and scopes
```

---

### `user-persistent-menus`

```bash
chatbotx user-persistent-menus list
chatbotx user-persistent-menus get <id>
chatbotx user-persistent-menus create --name <name> --persistentMenus <persistentMenus>
chatbotx user-persistent-menus update <id>
chatbotx user-persistent-menus delete <id>
```

---

### `webchats`

```bash
chatbotx webchats list
chatbotx webchats get <id>
chatbotx webchats create --name <name>
chatbotx webchats update <id>
chatbotx webchats delete <id>
```

---

### `zalo-channels`

```bash
chatbotx zalo-channels list|get <id>
chatbotx zalo-channels tag-sync update <id> --enabled <enabled>
chatbotx zalo-channels zns-templates list <id>              # Approved ZNS templates of the OA (permission: denied when Zalo refuses ZNS for it)
chatbotx zalo-channels zns-template get <id> <templateId>   # One ZNS template with its variables
```

---

### `line-channels`

```bash
chatbotx line-channels list|get <id>
chatbotx line-channels create --channelId <id> --channelSecret <secret>
chatbotx line-channels delete <id>
chatbotx line-channels test-webhook add <id>   # POST /v1/line-channels/{id}/test-webhook; no collision, derived name ends in `:add`
```

---

### `zalo-personal`

A personal Zalo account (not a Zalo OA), connected by QR scan. Unofficial: see `docs/zalo-personal.md`.

```bash
chatbotx zalo-personal qr-login start            # returns a QR login id; poll it (--accountId <id> re-scans through that account's proxy):
chatbotx zalo-personal qr-login get <id>         # status qr → show qrImage (base64 PNG); connected → inboxId
chatbotx zalo-personal qr-login cancel <id>
chatbotx zalo-personal list|get <id>
chatbotx zalo-personal reconnect <id>            # resume after `lastError: session_replaced` or `proxy_unreachable` (moves to the first working proxy first)
chatbotx zalo-personal delete <id>
chatbotx zalo-personal find-user <id> --phoneNumber 0912345678
chatbotx zalo-personal send-friend-request <id> --userId <zaloUserId> --message "Chào bạn"
chatbotx zalo-personal history-sync set <id> --enabled true   # import old 1:1 chats (90 days); --aiReadsSyncedHistory true to let the AI read them
chatbotx zalo-personal history-sync get <id>                  # progress: run.phase, run.status, chatsDone/chatsTotal, importedMessageCount
chatbotx zalo-personal proxy test --proxyUrls '["http://user:pass@203.0.113.7:3128","http://203.0.113.8:8080"]'   # results per proxy: ok + latencyMs, or reason (authFailed, unreachable, …)
chatbotx zalo-personal proxy set <id> --proxyUrls '["http://user:pass@203.0.113.7:3128","http://203.0.113.8:8080"]'  # the channel's own proxies in order (needed for history-sync); the first working one is used, the rest are spares; --proxyUrls null removes them
chatbotx zalo-personal proxy-retry set <id> --retryAfterMinutes 15   # when every proxy is dead, test them again every 5/15/30/60 min and resume; null turns it off
```

The non-derived names come from `COMMAND_NAME_OVERRIDES` in `apps/cli/src/openapi-loader.ts`.

### `tiktok-personal`

A personal TikTok account (not a TikTok Business account), connected by QR scan. Unofficial: see `docs/tiktok-personal.md`.

```bash
chatbotx tiktok-personal proxy test --proxyUrls '["http://user:pass@203.0.113.7:3128","http://203.0.113.8:8080"]'   # results per proxy: ok + latencyMs, or reason (authFailed, unreachable, …)
chatbotx tiktok-personal qr-login start --proxyUrls '["http://user:pass@203.0.113.7:3128"]'   # proxies are required (in the account's country); returns a QR login id; poll it (--accountId <id> re-scans through that account's stored proxies instead)
chatbotx tiktok-personal qr-login get <id>       # status qr → show qrImage (base64 PNG); connected → inboxId; failed + errorCode proxyFailed → no proxy worked
chatbotx tiktok-personal qr-login verify <id> --action choose --method 0   # status verify: TikTok asks to verify the owner; choose one of verify.methods (email/phone get a code)
chatbotx tiktok-personal qr-login verify <id> --action submit --value 123456   # the code (or password); also --action resend | back
chatbotx tiktok-personal qr-login cancel <id>
chatbotx tiktok-personal list|get <id>
chatbotx tiktok-personal reconnect <id>          # resume with the stored login (moves to the first working proxy first); `lastError: session_expired` needs a new QR login
chatbotx tiktok-personal proxy set <id> --proxyUrls '["http://user:pass@203.0.113.7:3128","http://203.0.113.8:8080"]'  # replace the account's proxies in order; the first working one is used, the rest are spares
chatbotx tiktok-personal history-sync set <id> --enabled true   # import old 1:1 chats; --aiReadsSyncedHistory true to let the AI read them
chatbotx tiktok-personal history-sync get <id>
chatbotx tiktok-personal delete <id>
```

The non-derived names come from `COMMAND_NAME_OVERRIDES` in `apps/cli/src/openapi-loader.ts`.

### `voice-channels`

```bash
chatbotx voice-channels list
chatbotx voice-channels twilio-numbers --accountSid <AC...> --authToken <token>   # POST /v1/voice-channels/twilio/numbers; lists the account's numbers
chatbotx voice-channels twilio --accountSid <AC...> --authToken <token> --numberSids <PN...>   # POST /v1/voice-channels/twilio; one Voice inbox per number
chatbotx voice-channels audiocodes --phoneNumbers <+E164...>   # POST /v1/voice-channels/audiocodes; one Voice inbox per number; returns the LiveHub bot URL and the token once
chatbotx voice-channels audiocodes-endpoint   # GET /v1/voice-channels/audiocodes/endpoint; bot URL + token prefix (never the token)
chatbotx voice-channels audiocodes-token   # POST /v1/voice-channels/audiocodes/token; new token, the old one stops working at once
chatbotx voice-channels delete <id>   # restores the number's previous Twilio Voice URL / TwiML App
```

### `sms-channels`

```bash
chatbotx sms-channels list
chatbotx sms-channels twilio-numbers --accountSid <AC...> --authToken <token>   # POST /v1/sms-channels/twilio/numbers; lists the account's numbers
chatbotx sms-channels twilio --accountSid <AC...> --authToken <token> --numberSids <PN...>   # POST /v1/sms-channels/twilio; one SMS inbox per number behind one Messaging Service
chatbotx sms-channels delete <id>   # removes the number from the Messaging Service; the last number deletes the service
```

Nothing is sent to a contact until they are opted in to SMS (the Set SMS Opt-In flow step, a START reply, or `contacts.update` with `smsOptIn: "true"`); see `docs/sms.md`. `contacts update` takes a free-form map of field values (`additionalProperties`), and the CLI derives flags only from named body properties, so it has no `--smsOptIn` flag: set `smsOptIn` through the public API (`PATCH`/`PUT` body `{"smsOptIn":"true"}`) or the MCP `call_tool`.

---

## Known command-name collisions

Commands are named by `pathAndMethodToCommandName` (`apps/cli/src/openapi-loader.ts`) from `{path, method}` alone, ignoring the router's own action key. When two operations under the same resource reduce to the same name, `toolsToCommands` keeps the first and silently drops the second (a `Warning: duplicate command name "..." — skipping` line on stderr). Every entry below was verified against source, not just the stderr warning.

| Command name | Colliding operations | What's reachable |
|---|---|---|
| `media-library:folders` | `POST` (create) vs `GET` (list) `/v1/media-library/folders` | Only `list` |
| `media-library:find-by-folders` | `PUT` (rename) vs `DELETE` (delete+contents) `/v1/media-library/folders/{folderId}` | Only one |
| `media-library:files` | `POST` (register) vs `GET` (list) `/v1/media-library/files` | Only `list` |
| `media-library:find-by-files` | `GET` vs `DELETE` `/v1/media-library/files/{fileId}` | Only `get` |
| `minigames:update` | `PUT` (full) vs `PATCH` (partial) `/v1/minigames/{id}` | Only one |
| `integrations:find-by-ai` | `GET`/`PUT`/`DELETE /v1/integrations/ai/{provider}` (get/connect/disconnect) | Only `GET` — connecting or disconnecting an AI provider has no CLI command |

Resolved by explicit names in `COMMAND_NAME_OVERRIDES` (`apps/cli/src/openapi-loader.ts`): `integrations update-ai` (`PATCH /v1/integrations/ai/{provider}`, the AI Reply switch — without the override it would collide with `find-by-ai`), `bot-fields set`, `bot-fields edit`, `contacts set-custom-field`, `contacts clear-all-custom-fields` (the old `contacts custom-field delete <identifier>` cleared **every** field; it now clears one and needs `<idOrName>`), `ads create-campaign`, `ads create-conversion-rule` / `update-conversion-rule` / `delete-conversion-rule`, `analytics reset-flow-stats`.

Root cause for the remaining `integrations:find-by-ai` row: `pathAndMethodToCommandName`'s remainder branch derives `${group}:${subResource}:update` (or its GET/DELETE equivalents) without folding the HTTP method into the name when a literal second path segment is followed by a param — unlike the sibling GET/DELETE branches, which already do this for the two-segment case.

All of these operations remain reachable over HTTP directly; only the CLI's generated command for the losing operation is missing.

## Caching

The CLI caches the API spec at `~/.chatbotX/openapi-cache.json` for 1 hour to avoid fetching on every run.

```bash
# Force refresh the spec cache
chatbotx --refresh-spec <command>

# Or delete the cache manually
rm ~/.chatbotX/openapi-cache.json
```

Cache TTL can be overridden via environment variable:

```bash
CHATBOTX_SPEC_CACHE_TTL_SECONDS=300 chatbotx tags list
```

---

## Getting Help

```bash
chatbotx --help                          # List all command groups
chatbotx contacts --help                 # List actions for a group
chatbotx contacts message --help         # List subactions
chatbotx contacts message send --help    # Show options for a specific action
```

---

## Releasing (maintainers)

`chatbotx` on npm is published automatically by `.github/workflows/publish-cli.yml` when a `v*` release tag is pushed: tag `v1.9.0` publishes `chatbotx@1.9.0`. A tag with a prerelease suffix (`v2.0.0-rc.1`) publishes under the `next` dist-tag instead of `latest`.

`version` in `apps/cli/package.json` is intentionally the placeholder `0.0.0-dev` — the workflow stamps the tag's version in before building, so it is never committed. Do not publish by hand; use the workflow's `Run workflow` button (with `dry_run` to rehearse) if you need an off-cycle release.

### AI credit usage

`account-ai-credit-usage` requires an account token explicitly granted `ai_credit_usage`; workspace tokens cannot read this account surface. The group exposes balance, overview, transaction history/detail, CSV export and `listWorkspaces` (`GET /v1/account-ai-credit-usage/workspaces`). Workspace choices stay independent of report filters, accept optional `search`/`cursor`, and return at most 50 retained payer workspaces per page with masked inaccessible names. There is no workspace-level AI credit report command group. Use `--refresh-spec` after upgrading, then inspect the account group's `--help` for generated command names and flags.

Reports require inclusive UTC `from`/`to` dates within 400 days. Optional filters are `filterWorkspaceId`, `feature`, `status`, and `free`; `cursor` continues history. CSV export supports at most 31 days and 5,000 rows. Amounts are exact decimal strings; pending fees are null. `ai-platform get/update` no longer return account balances. See [AI credit usage](../../docs/ai-credit-usage.md).
