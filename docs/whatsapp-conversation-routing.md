# WhatsApp Conversation Routing (thread control)

Lets ChatbotX share one WhatsApp number with other responders — Meta's Business
Agent ("Meta AI") or another BSP/bot — under Meta's
[Conversation Routing](https://developers.facebook.com/documentation/business-messaging/whatsapp/conversation-routing/thread-control).
Meta decides who owns each thread; ChatbotX tracks that ownership locally, stops
its own Service replies while another responder owns the thread, lets agents
take over / release / pass, and shows the handover context in the inbox.

Routing is configured by the **business in Meta Business Suite** (primary
responder per entry point, one escalation partner, standby grants). ChatbotX
never chooses its role. Support is **always on**: a number with a single
responder never receives routing traffic, so its threads stay `null` and behave
exactly like before.

## Where it lives

| Layer | Path |
|-------|------|
| Domain rules (states, transitions, idle rule, send gate, tie order) | `packages/database/src/partials/thread-control.ts` |
| Columns | `ContactInbox.threadControlState` / `threadOwnerRole` / `threadControlUpdatedAt` / `threadControlLastEvent`, `Inbox.threadControlSeenAt`, `IntegrationWhatsapp.handoverResumeFlowId` (migration `20260929022544_conversation_routing`), `IntegrationWhatsapp.routingRoles` (migration `20261108054403_whatsapp_routing_roles`) |
| Repositories | `contact-inbox` (`applyThreadControlTransition`, `listThreadControlledByContactIds`), `inbox` (`touchThreadControlSeen`), `integration-whatsapp` (`updateHandoverResumeFlow`) |
| Business | `packages/business/src/thread-control/` (`threadControlService`); `requestThreadControlAction` in `packages/channel-registry/src/thread-control.ts` (needs the registry, so it cannot live in business) |
| WhatsApp | `integrations/whatsapp/src/api/webhook.ts` (subscribed fields), `api/thread-control.ts` (`POST /{phone_number_id}/thread_control`), `handlers/webhook.ts` (`extractConversationRoutingPayloads`), `lib/conversation-routing.ts` (parsers, template echo rendering), `handlers/conversation.ts` (`updateThreadControl`, `receiveThreadControlEvent`) |
| Queue | `IntegrationJobAction.threadControlEvent`, `IntegrationJobAction.threadControlAction` (`packages/worker-config`) |
| Worker | `apps/worker/src/integration/handlers/thread-control.ts` (both jobs), `thread-control-inbound.ts` (inbound hook), send gate in `chat/handlers/send-message.ts`, rejection reconciler `chat/handlers/whatsapp-thread-control-rejection.ts`, flow step `stepThreadControl` |
| Builder | `features/conversations/` (`useThreadControl`, `thread-control.action.ts`, pill / release / pass), `features/messages/components/thread-control-*` (locked composer, divider, context card), `features/contacts/components/contact-thread-control-section.tsx`, `features/integration-whatsapp/components/conversation-routing-card.tsx` |

## Ops setup

1. **Apply the migration** (`pnpm --filter @chatbotx.io/database db:migrate`) —
   additive, nullable columns only, no backfill.
2. **Meta enrollment.** The app must be enrolled for thread control by Meta.
3. **App Dashboard** → WhatsApp → Webhooks: subscribe the app to the
   `messaging_handovers` and `standby` fields (one time). Subscribing is inert
   until a business configures routing.
4. **Backfill the per-WABA subscription** once after deploy:
   `pnpm --filter worker backfill:whatsapp-webhook-fields`
   (`apps/worker/scripts/resubscribe-whatsapp-webhook-fields.ts`). It
   subscribes one call per Meta subscription (WABA + calling app id,
   `auth.clientId`), tries the
   reconnect field set (`automatic_events` included) plus
   the routing fields first and, if Meta rejects that, retries once with the base
   set plus the routing fields. A failing WABA is logged and the run continues;
   the process exits `1` if any WABA failed. It is idempotent, so a re-run is
   safe. It only matters for numbers connected before this release: new connects
   and reconnects always add the routing fields (`subscribeWebhook`).
   **Manual-connect numbers** (the customer's own Meta app) are re-subscribed
   with their own token and stored callback override (`metadata.webhookUrl` +
   `verifyToken`, exactly as manual connect does), so their callback is kept.
   Step 3 does not cover them: the customer must subscribe their own app to
   `messaging_handovers` and `standby` in their App Dashboard (and be enrolled
   by Meta) before routing traffic reaches ChatbotX.

**Rollback:** there is no runtime switch; rolling back is a code revert.
Subscriptions to `messaging_handovers` / `standby` are left in place and are
inert without the handlers.

## States

`ContactInbox.threadControlState` is one of `owned` (ChatbotX answers), `standby`
(another responder owns the thread; ChatbotX only listens), `idle`, or `null`
(routing never observed — today's behaviour everywhere).

Every event maps to exactly one state (`THREAD_CONTROL_TRANSITIONS`):

| Event | Source | → State |
|-------|--------|---------|
| `inboundReceived` | customer message on field `messages` (we are the receiver, so the owner) | `owned` |
| `controlPassed` | `messaging_handovers` `control_passed` (handed to us) | `owned` |
| `taken` | our `take` call | `owned` |
| `serviceSent` | our Service send succeeded on an `idle`/`standby` thread (implicit take) | `owned` |
| `standbyReceived` | customer message on field `standby` | `standby` |
| `controlTaken` | `messaging_handovers` `control_taken` (taken from us) | `standby` |
| `passed` | our `pass` call | `standby` |
| `serviceRejected` | Meta rejected our Service send for ownership | `standby` |
| `released` | our `release` call | `idle` |

- **Idle is computed, never written by a cron.** Meta resets a thread after
  "24 hours of WhatsApp user inactivity" (or a `release`). A stored
  `owned`/`standby` resolves to `idle` once
  `max(lastIncomingMessageAt, threadControlUpdatedAt) + 24h` has passed
  (`resolveThreadControlState`). Without standby access the customer's messages
  to another owner never reach us, so `lastIncomingMessageAt` can be far behind
  the real activity; a handover proves the thread was live at that instant (an
  idle thread has no owner to pass or take it), which bounds the real idle time
  to within 24h of it. The resolver keeps that latest possible bound. A wrong
  guess is self-correcting: a Service send then gets 131070 and records
  `serviceRejected`, and the next routed delivery re-syncs the state.
- **Ordering.** `applyThreadControlTransition` is one guarded `UPDATE`: an event
  older than `threadControlUpdatedAt` is stale and rejected. On an equal
  timestamp (Meta sends seconds) the higher-precedence event wins —
  `inboundReceived < standbyReceived < serviceSent < serviceRejected < passed <
  released < taken < controlPassed < controlTaken` — and an exact redelivery is
  accepted idempotently. Our own events are stamped at whole seconds
  (`toThreadControlTimestamp`) so a same-second Meta handover still wins, and a
  take/release/pass is stamped when the request to Meta starts, so an event that
  lands while the call is in flight wins over it.
- **Single-responder numbers stay `null`.** `Inbox.threadControlSeenAt` records
  the last routing traffic (standby, handover, context, our own
  take/release/pass, a rejected send), refreshed at most once a day. A context-less
  owner delivery marks a thread `owned` only when the thread is already non-null
  or the inbox saw routing traffic in the last **30 days**; otherwise it writes
  nothing. The inbox reverts to single-responder behaviour 30 days after the
  business removes its routing config.
- Every visible state change writes one activity divider (deterministic
  `sourceId`, so redeliveries are idempotent). Every applied event invalidates
  the contact-inbox cache and publishes `contactInboxThreadControlUpdated` over
  realtime — even when the divider write fails (that error is still rethrown
  for the retry).

## Behaviour

**Send gate.** Both send chokepoints (`sendMessageToChannel`,
`sendFlowStepToChannel`) refuse a **Service** (non-template) send while the
resolved state is `standby`, before the API call, with a permanent
`PERMISSION_DENIED` `ChannelError` (code `thread_not_owned`): the message shows a
send error, `message:failed` is emitted and nothing retries. Templates
(`processWhatsappTemplate` → `isTemplateMessage: true`) always go through and
never change ownership. `idle`, `owned` and `null` threads go to Meta, which is
the authority. This is deliberately stricter than Meta: as escalation partner,
any automated Service send would be an implicit take, so taking over is always an
explicit human action.

**Standby suppression.** A `standby` delivery is stored (the contact is created
like a normal inbound) but runs **no** automation: no postback / quick reply /
template-flow / keyword / ref / AI routing. A WhatsApp call-permission answer is
still recorded (account state). If the same message later arrives on `messages`
(we became owner), the standby copy is promoted once (atomic claim on
`contentAttributes`) and the owner-side automation runs then.

**Owner deliveries are recorded before automation.** An owner delivery's
transition is written before the message is saved (and, for a promoted standby
copy, before the promotion claim). If that write fails the job fails and BullMQ
retries it: the message is still new (or the claim still unspent), so automation
runs exactly once and never against a stale `standby` lock. A failed standby
transition fails the job too; the retry records it for the stored copy (still
marked standby and unpromoted), so the composer and send gate close, and still
runs no automation. A clean standby redelivery is a no-op. Partner echoes
(`standby.message_echoes`) are stored as outgoing third-party messages labelled
"Partner" (dropped for an unknown contact); template echoes are rendered from the
template definition with the sent parameters. Only a **Service** echo is an
ownership signal (`standbyReceived`): only the owner, or the escalation partner
taking the thread, can send one. A **template** echo changes nothing — any
partner may send marketing/utility/authentication templates and they never change
ownership (`ThreadControlReceiveInfo.signalsOwnership: false`), so an owned
thread stays owned and an idle one stays idle (Testing Guide SC-1 step 3, SC-4
step 1). `standby.statuses` (other partners'
receipts) are dropped.

**Handover.** A `messaging_handovers` item becomes a `threadControlEvent` job
(5 attempts, 10 s exponential backoff, set at the webhook enqueue).
`control_passed` for an unknown contact creates the contact (we must answer);
`control_taken` for an unknown contact is dropped. A `conversation_context`
(`summary` text or `history` items) on `messages` or `control_passed`, and the
handover `metadata`, are shown verbatim as a context card ("Handover note") —
no LLM extraction.

**Resume flow.** One optional flow per WhatsApp number
(`IntegrationWhatsapp.handoverResumeFlowId`, set on the number's Settings tab, super
admin only). It is enqueued once per applied `control_passed` (not on a
Meta redelivery, never on our own `take`), with job id
`thread-resume-<contactInboxId>-<occurredAtMs>`; a BullMQ retry of the same
job (e.g. the enqueue failed after the event was recorded) still starts it, and
the deterministic job id keeps it exactly-once. **Residual limit:** Meta does not
redeliver a webhook we already answered with 200, so if every attempt fails
(e.g. Redis unavailable for longer than the ~2.5 min retry window) the resume
flow does not start — and if the failure came before the handover was recorded,
the handover is lost too; the conversation then waits for an agent. There is no
outbox for this by design. A deleted or inactive flow is
logged and skipped. End it with the **Thread Control → Release** step, otherwise
ChatbotX keeps the thread while the customer stays active and the other app
cannot answer.

**Archive release.** Archiving conversations (action, API, bulk) enqueues one
`threadControlAction` `release` job per WhatsApp thread still resolved as `owned`
for those contacts (job id `thread-release-<contactInboxId>-<updatedAtMs>`). No
Meta call happens inside archive; an enqueue failure is logged and the thread
idles out after 24 h. A permanent rejection (we no longer own it) is logged and
the job completes; a retryable error rethrows for BullMQ.

A conversation reopened by a new message from the contact (or unarchived by a
member) does not take a released thread back: ownership follows the routing
deliveries of the thread as usual, so the next delivery records the owner.

**Flow step `threadControl`** (`release` | `pass`), states `[success, error]`.
A `pass` may name the receiving role (`targetRole`, any of Meta's six pass
targets; empty means Meta's default, the escalation partner) and carry a
handover note (`metadata`, up to 2000 characters, `{{variables}}` resolved from
the contact when the step runs). Both only apply to `pass`: a step switched back
to `release` never forwards a stale role or note. An unsupported channel, a
variable lookup failure or any channel refusal follows the Error path with the
reason; the step never throws into a retry.

**Handover note and pass target.** `take` and `pass` accept a free-form note
(`metadata`, up to 2000 characters) that Meta delivers verbatim on the
receiving app's `messaging_handovers` event (SC-2 step 2, SC-5 step 5, SC-6
step 4, SC-7 steps 4 and 7 of the Partner Testing Guide). A `release` raises no
handover event, so it never carries one. `pass` may also name the receiving
role (`control_pass.target_role`: `ai_agent`, `ctwa`, `customer_service`,
`escalation`, `marketing` or `utility`; never `calls`). Targeting `escalation`
is the same as no target, so it is sent as an untargeted pass. A Messenger
inbox accepts no partner role (its pass only goes back to the AI agent), so a
named role other than `ai_agent` is refused as an unsupported action. A note
longer than 2000 characters, for example once a flow variable is filled in, is
cut to 2000 so the handover itself still goes through. The escalation
partner cannot make an untargeted pass (Meta refuses it, E-7) and must name
another role. The note and the role travel the same way from every surface: the
public API (`POST /v1/conversations/{id}/thread-control`: `targetRole`,
`metadata`; CLI `conversations thread-control add --targetRole --metadata`), the
inbox dialogs and the flow step all reach `requestThreadControlAction`, which
hands both to the channel handler.

**Routing roles.** Which roles this app holds on a number (`customer_service`,
`escalation`, `marketing`, `utility`, `ctwa`, `calls`) and whether it has
standby access come from Meta's `GET /{phone_number_id}/routing_roles`
(`integrations/whatsapp/src/api/routing-roles.ts`). The answer is stored on
`IntegrationWhatsapp.routingRoles` (`{ enabled, roles, isStandby, checkedAt }`,
`null` = never checked; migration `20261108054403_whatsapp_routing_roles`) by
`integrationWhatsappService.syncRoutingRoles` (provider call injected), through
one builder lib (`features/integration-whatsapp/lib/routing-roles.ts`) shared by
the settings card and the public API (`whatsappChannels.getRoutingRoles`,
`whatsappChannels.syncRoutingRoles`; CLI `whatsapp-channels routing-roles
list|sync`). Code 100 "Conversation routing is not enabled for this phone
number" is stored as `enabled: false`; any other failure is a 502
`routingRolesUnavailable` and keeps the previous snapshot. The settings card
reads them on demand ("Check again"), never by itself. The locked composer
disables **Take over** up front when the stored roles say this app is not the
escalation partner (`resolveThreadTakePermission` → `forbidden`, read through
`useThreadTakePermission` for channels whose
`THREAD_CONTROL_CHANNEL_UI[channel].takePermissionFromRoutingRoles` is on);
`unknown` leaves the decision to Meta (2494191 still shows the inline refusal). Roles are
assigned by the business in Meta Business Suite — this app never sets them.

**Meta Business Agent threads (lazy take-back).** Meta AI owns a thread from
its start and announces nothing, so a standby delivery names no owner. When such
a delivery moves a thread INTO standby, `threadControlService.recordInboundDelivery`
asks the injected `resolveUnnamedStandbyOwner` (worker: the constant `UNNAMED_STANDBY_OWNER_RESOLVERS`)
and records `ai_agent` while the agent is switched on for everyone
(`metaBusinessAgentService.readLiveness`, fail-fast: cached overview or status read without a lock, a miss waits at most 5 s for
the single-flight load lock and a lock still busy after that is `unknown`, a
failed load remembered as unknown for 30 s, with callers queued behind a failed
load reading that marker instead of calling Meta again). Only `live` records
`ai_agent`; `notLive` (no agent, switched off, not eligible, channel not
covered) and `unknown` (Meta error, timeout, no access, terms not accepted, the
marker, a busy lock) both record the standby transition with no role. The lookup
never blocks or fails the routing write: the thread is always recorded as standby.
A later unnamed standby delivery to a thread that is standby with no known owner
asks again (one cached read while the 30 s cache holds, Meta at most once per
30 s per inbox), so a thread entered during an outage is labelled once the agent
can be read. Accepted trade-off: "definitely not live" and "unknown" both store no
role, so a partner-held standby thread could be labelled `ai_agent` if the agent
becomes live while it is still standby. A thread stored as standby keeps its role
when it only went idle by time (24 h, no expiry on WhatsApp). Only the
`ai_agent` role is learned, and no label is proof of the present owner: no API
names a thread's owner. See "Automatic take-back decision" below for what
decides a take.

**Automatic take-back decision (D1 and the reply watch).** The agent-off take-back
no longer asks "does the label say Meta AI holds it". Right before every automatic
take, `authorizeAgentOffTake` (worker) calls `resolveAutoTake` (business) with the
thread's last observed owner (`resolveCurrentState().ownerEvidence`: role, how it
was learned, when) and the customer message's time (`customerMessageAt` on the job,
the stored copy's arrival time). A role another responder holds, observed in the 24 h
before the message, is not taken; Meta AI, our own role, no evidence or older
evidence is. ChatbotX must also hold the take role per a fresh routing snapshot:
otherwise there is no take and the thread is flagged (`flagThreadForPerson`, the same
`flagged` outcome the "No reply seen" panel counts). The take is recorded with
`recoveryReason: "agentOff"`, and a replay needs that automatic take
(`canReplayAfterAutoTake`), whoever held the thread before it; a person's take or any
later transition clears it. Messenger keeps its app-id rule. Test-only mode uses the
same gate from the `metaReplyWatch` job (queue `integration`, job id
`mba-reply-watch-{contactInboxId}-{generation}`, 5 minutes, 3 attempts, kept a day):
`armReplyWatchForStandbyMessage` runs per standby customer message (cheap checks
first: the cached audience, then one primary-key read of the thread, stored data,
and one Meta read of the test list once per burst), another responder's Service echo
(`echoKind` and `providerTimestamp` stored on the message) or our own Service send
clears a watch, and the recovery sweep (every 5 minutes, with the knowledge-file
sweep) queues the job again, without a replay payload, for a pending watch older than
6 minutes whose job is missing. The retention sweep clears `autoTaken` outcomes after
7 days. Recovery signals are mapped in one place: a 131070 on a Service send, a
2494191 on a take (both queue a deduped `metaRoutingRefresh` job on the default queue,
at most one a minute per number) and a `control_passed` to us. A standby delivery for
a thread we thought ours is already recorded as "owner unknown" by the standby
decision of `recordInboundDelivery`, so it needs no second write. The audience change
schedules the deduped `metaClearInferredOwnerLabels` job (`enqueueMetaClearInferredOwnerLabels`).
The first unanswered message of a burst rides in the watch job; every later message of the burst gets its own delayed `metaReplyWatchReplay` job (id `mba-reply-watch-replay-{messageId}`, queued by the standby ingestion when the arming verdict is `alreadyWatching`, `sameBurst` or `lostRace`). It retries with backoff while the watch is `pending`, replays through the same once-per-message replay id only when the thread carries our `testOnlyNoReply` take and the watch ended `autoTaken`, and drops otherwise (a person's take, a late reply, a refused take); it never takes a thread. A standby Service echo clears a watch only when the thread's outcome (read with the message) is `pending` or `flagged`: no write otherwise. After a failed routing refresh, no inline refresh is tried for a minute (fail closed, the throttled background refresh retries).

The take-back's due check is tri-state too (`metaBusinessAgentService.readDisablement`:
`disabled` / `notDisabled` / `unknown`). A take happens only when the disable is
positively confirmed. On `unknown` the message is not dropped: the existing
`aiHandoverTakeBack` job is queued again with a 45 s delay (past the 30 s failure
marker), up to 3 re-checks (`deferrals` on the job data, job id
`ai-takeback-{messageId}-recheck-{n}`), then it logs a warning and stops. Messenger
keeps its boolean check, mapped to due / not due. A job with a role identity (WhatsApp) confirms the disable before EVERY replay, deferred or not, unless it holds a confirmation for the current thread version: a "taken from the AI" thread cannot be told from a human's take of a live agent's thread, and a failed take followed by a re-enable and a human's take would otherwise replay into the human's conversation. A Messenger (app id) job keeps the old rule (it re-checks a replay only when deferred). The check is the cached status read (30 s, single-flight, eligibility + settings only), so it adds no new query. A role job records the thread version (`threadControlUpdatedAt`, `confirmedThreadVersion` on the job, saved with `job.updateData`) its replay covers: the version its own take wrote, or the one it observed when another job of the burst had taken. A retry after a failed replay enqueue skips the re-check only while the thread is still at that version; a later event, such as a human's take, is another version and is confirmed again (unknown defers, notDisabled stops). A role job records the confirmation right after its own successful take (and after a confirmed replay), so a retry after a failed replay enqueue still replays even if the agent was re-enabled meanwhile.

**Accepted trade-off (burst siblings).** Other messages of the same burst have no confirmation of their own, so each re-checks. If the Meta Business Agent is re-enabled right after our take, those siblings stop (notDue) while we own the thread: their messages stay stored and visible in the Inbox but are not replayed to the bot.

**Accepted residual risk.** The confirmation is saved right after our own take, for every role job. If that save fails (`job.updateData`), or the worker dies between the take committing and the save, and an operator re-enables the Meta Business Agent before the job retries, the retry reads a thread taken from the AI with no confirmation, finds the agent live and stops (notDisabled), exactly like a burst sibling. The customer's message is stored and visible in the Inbox but is not replayed to the bot. Telling our own take apart from a human's would need a durable take-operation id on the thread transition (a schema change); the window is one job retry wide and needs a second, deliberate operator action inside it, so it is accepted. Our own take stores the role it took the thread from (`threadPreviousOwnerRole`, kept on a repeated take), which is how a retry after a failed replay enqueue still recognises the thread as taken from the AI. A thread that is `standby` with no known owner is
asked again by each later unnamed standby delivery (the agent live then records
`ai_agent` as an inferred label); an unknown owner is taken like any other ("unclear:
take it back"), see "Automatic take-back decision".

**Meta request ids.** Every successful `thread_control` call logs Meta's
`request_id`, every refusal its code and `fbtrace_id` (Partner Testing Guide
§2.2/§7: support asks for them). Refusals keep the error mapper's category; all
of them are permanent, so none is retried. A rejected Service send (`131070`)
logs its `fbtrace_id` as a top-level field, and the take-refused wrapper keeps
the origin error so the id is not lost.

### AI exit reason and the inbox filter

`ContactInbox.threadAiExitReason` (`turnedOff` | `handedOver` | `null`) records how
the provider's business AI left an `owned` thread. The service decides from the
event alone (`resolveAiExitDecision`) and the guarded UPDATE
(`applyThreadControlTransition`) applies that decision to the CURRENT row, so two
interleaved writers can never write an outcome computed from a row that has since
changed, and a stale event writes nothing:

- `turnedOff`: a successful `taken` with `recoveryReason = agentOff`.
- `handedOver`: a `controlPassed` the channel marks as a genuine hand-back
  (`resumeEligible`; Messenger's own take that direction normalization turned
  into a pass is not one) whose previous owner is the AI: the payload names the
  AI role, or names nobody and the CURRENT row is an unexpired standby held by an
  AI role that Meta or we named AND observed inside the current episode (not more
  than 24 hours before the thread's last activity, `isOwnerEvidenceFreshSql`). A payload that names another owner (a role, or
  an app the channel did not classify as the AI) is never overridden by the stored
  label, and a label that was only inferred (`inferredLiveEveryone`) or has no
  provenance is never proof.
- Kept across activity on a thread that is still owned (`inboundReceived`,
  `serviceSent`) and across an exact redelivery; cleared by any other transition
  (a different take, `released`, foreign ownership, a standby delivery).
- A marker cannot outlive its episode: every statement that advances
  `lastIncomingMessageAt` (`contactInboxService.updateTracking` and
  `bulkUpdateTracking`, the only two sinks all tracking writers go through) sets
  `threadAiExitReason` to `keptWhileActiveSql`, which clears it when the thread
  had already gone idle, so a call or an imported message cannot revive an
  expired `handedOver` / `turnedOff`.
- Owner evidence (role, source, observation time) is never cleared by the clock:
  a role with no provenance reads as fresh legacy evidence to the take-back, and
  an inferred label must stay recognisable for `clearInferredOwnerLabels`. Its age
  is judged by the readers: the take-back (`resolveTakeBackDecision`, a label older
  than `OWNER_EVIDENCE_WINDOW_MS` before the customer's message is stale) and the
  inbox filter (`isOwnerEvidenceFreshSql`, the same window), so expired confirmed
  AI ownership plus later activity is never "AI handling" without fresh evidence.
- An unnamed standby delivery inherits the owner from the CURRENT row inside the
  guarded UPDATE (`inheritStandbyOwner`): a standby row's role, source and
  observation time, unchanged, except that provenance is dropped when the
  channel's own expiry of that row had passed (Messenger; the same transition
  clears the expiry, so the ended episode's evidence would otherwise look
  current; WhatsApp rows have no expiry and their evidence is only judged by age).
  The activity divider and the realtime snapshot name the owner the UPDATE
  returned, not the one read earlier. A takeover that landed after the delivery
  read the row is never overwritten with a stale AI label. No backfill: rows from before
  the column hold `null`.

The inbox filter `providerAiState` (`handling` | `turnedOff` | `handedOver`) reads
these columns through `isThreadControlActiveSql`
(`packages/database/src/queries/thread-control.ts`), the SQL twin of
`resolveThreadControlState`; see `docs/inbox-filters.md`. `turnedOff` is asked only
on the channels whose agent-off recovery records it (`META_BUSINESS_AGENT_CHANNELS`).

## UI surfaces

All render only for a conversation whose WhatsApp contact inbox
(`findContactInboxByChannel`) has a non-null resolved state, via one hook,
`useThreadControl`.

| Resolved state | List row | Header / menu | Composer | Side panel |
|---|---|---|---|---|
| `null` | unchanged | unchanged | unchanged | hidden |
| `idle` | — | — | normal | "No owner" |
| `owned` | brand pill | **Release** button; **Pass to a partner** in the conversation menu (opens a dialog to pick the receiving role and leave a note; offered to the escalation partner too, which may pass to any other role) | normal | "Handled by <brand>" |
| `standby` | amber pill "Meta AI" / "Partner · <role>" | — | **locked** card with **Take over** (confirms in a dialog with an optional note for the partner) and **Send flow**; lock applies only when the composer sends through WhatsApp | "Handled by <owner>" |

The "Bot is active" banner is hidden on `standby`. Take over / Release / Pass
(`thread-control.action.ts`) are allowed to anyone who can open the conversation
(contacts access + contact scope). A `take` refused with Meta error `2494191`
(only the escalation partner may take) is raised by the WhatsApp handler as the
channel-agnostic `ThreadControlTakeRefusedError` and shows an inline message,
keeping the lock; any other failure is a toast. After a successful take the
owner role is recorded as `escalation` (only escalation may take), so the pass
dialog drops `escalation` from its choices and defaults to `customer_service`.
The same happens when the stored routing roles say this app is the escalation
partner. The action result patches the store immediately; realtime updates other
tabs, and older snapshots are ignored. The settings card is always shown on the
WhatsApp settings page.

## Limits

- **Non-owner send rejection (131070).** Meta answers a Service send without
  ownership with `131070` ("another app is controlling this thread now"), also
  on an idle thread; the escalation partner is exempt. It is the only entry of
  `THREAD_CONTROL_REJECTION_CODES` (`integrations/whatsapp/src/lib/error-mapper.ts`):
  it maps to `PERMISSION_DENIED` (never `AUTH_FAILED`, whatever `type` Meta
  attaches), is never retried, and records `serviceRejected`, so the thread
  turns `standby` and the composer locks.
- **No current-owner API.** Meta exposes no way to read the owner ("There is no
  endpoint that reports which responder currently owns a thread"). The state is
  inferred from webhooks, our own calls and sends; with standby visibility off,
  ChatbotX does not see the partner's activity and the 24 h idle clock may lag.
  `routing_roles` reports this app's roles on the number, not the owner of a
  thread.
- **One WhatsApp inbox per conversation.** A contact on two WhatsApp numbers
  shows the routing state of the inbox `findContactInboxByChannel` picks.
- **Up to 30 days of false positives** after a business removes its routing
  config: new threads can still show the brand pill / Release; a Release then
  fails with a permanent error that is logged.
- Partner read receipts, an inbox filter for partner-handled conversations and mobile
  app surfaces are out of scope.
- Numbers already registered on the Cloud API (`status: CONNECTED`,
  `platform_type: CLOUD_API`, e.g. shared via "Share existing WhatsApp phone
  numbers") are not re-registered on connect, so the other partner's PIN is kept.
- **Messenger same-second handover race.** Thread-control timestamps are floored
  to whole seconds (`THREAD_CONTROL_TIMESTAMP_RESOLUTION_MS`), and on a tie
  `controlTaken` outranks `controlPassed`. If a partner (e.g. Business AI) takes
  control and hands it back within the **same wall-clock second**, both events
  collapse to one timestamp and the later hand-back loses the tie: the thread
  stays `standby` and the handover resume flow does not start for that
  conversation. The next routing event re-syncs the state, and an agent can still
  take over manually. This is rare — an AI take→hand-back normally spans more than
  a second — and the second-resolution is deliberate: it keeps a Meta handover
  that lands in the same second as our own in-flight send winning by precedence,
  which is robust against our-clock-vs-Meta-clock skew (see the comments in
  `apps/worker/src/chat/handlers/send-message.ts` and
  `packages/business/src/thread-control/service.ts`). A future fix, if production
  shows sub-second hand-backs, is per-channel resolution: millisecond precision
  for Messenger's Meta **event** timestamps only (same-clock, so sub-second
  ordering is trustworthy there), keeping our own actions floored to seconds.
- **Ordering & finalization races under out-of-order delivery / queue lag / retries.**
  The routing state is eventually-consistent. Two properties produce rare, transient
  mis-states: (1) the write guard orders events by **second-resolution timestamps +
  precedence**, so a genuinely out-of-order Meta delivery, a no-op write that does not
  advance the stored timestamp, or an owner re-sync stamped at processing time can let
  an older event win or reject a newer one; (2) the state write commits **before** its
  side-effects (timeline divider, cache bust, inbox-seen marker, resume-flow enqueue),
  so a crash/retry between them can see "state already applied" and skip the unfinished
  finalization. Observable symptoms: for one conversation, for a short window, the lock
  state can be wrong, a resume flow or timeline divider can be missed, or the inbox
  routing marker can lag. **It is self-correcting** — the next routing event (an inbound
  message, the next handover, or the agent's "Sync owner" / manual take-over) recomputes
  the correct state; no data is lost. It needs specific interleavings (out-of-order
  delivery or a crash at an exact point) that are uncommon in normal operation where
  events arrive ordered and seconds apart. A full fix is an authoritative monotonic
  **revision** for ordering (instead of timestamps) plus **atomic state+finalization**
  (or a durable finalization-pending marker); that is a dedicated follow-up, deferred
  because it rewrites the core model and the current behaviour is correct for the common
  case. Track real incidence in production before investing in it.
