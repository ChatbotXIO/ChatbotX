# Messaging window

One rule decides whether a conversation still accepts a **manual** message
(`sendFrom` `inbox` or `api`, see `isManualSend`) and until when. The server
enforces it, and every client (builder UI, mobile, CLI, MCP) reads or reruns the
same function. Automation (flows, triggers, AI agents, broadcasts) keeps each
channel's own rules and is not gated by this.

No database flag: the state is computed from
`ContactInbox.lastIncomingMessageAt` (the contact's last incoming message; a
WhatsApp call also reopens the window).

## Policy per channel

`MESSAGING_WINDOW_POLICY` in `packages/sdk/src/lib/shared/messaging-window.ts`
(a `Record<ChannelType, ...>`, so a new channel must declare its window).

| Channel | Open | After that | Closed after |
|---|---|---|---|
| Messenger DM | 24 h | `humanAgent` (HUMAN_AGENT tag) | 7 days |
| Instagram DM | 24 h | `humanAgent` (HUMAN_AGENT tag) | 7 days |
| WhatsApp | 24 h | - | 24 h (templates only) |
| TikTok | 48 h | - | 48 h |
| Others | no window (`unlimited`) | | |

TikTok's 48 h comes from partner documentation (respond.io, Sleekflow, Sprinklr);
TikTok's own reference does not state it. Re-check it on a real account.

Boundaries are inclusive: exactly 24 h (or 7 days) is still inside.

## States

`resolveMessagingWindow({ channel, isDirect, lastIncomingMessageAt, now? })`
returns `{ state, changesAt, closesAt, closedSendOptions }`.

| State | Meaning | Send |
|---|---|---|
| `open` | inside the standard window | allowed |
| `humanAgent` | Meta only, past 24 h, within 7 days | allowed, tagged `HUMAN_AGENT` |
| `closed` | window over | refused |
| `unlimited` | channel without a window | allowed |
| `notApplicable` | comment conversation (`sourceId` set and not `email:`) | allowed |
| `unknown` | `lastIncomingMessageAt` missing | allowed (unchanged behavior) |

`changesAt` is the next moment the state changes, `closesAt` the moment it
closes for good; both are absolute and null when they do not apply.

## Closed send options

`closedSendOptions` is what a manual send may still be once `state` is
`closed`. It comes from the channel policy and does not depend on the current
state (WhatsApp lists its options while the window is still open); `[]` means
nothing can be sent once closed.

| Channel | `closedSendOptions` |
|---|---|
| WhatsApp | `whatsappTemplate`, `whatsappTemplateFlow` |
| Messenger | `messengerTemplateFlow` |
| Instagram, TikTok | none |

The SDK exports `CLOSED_SEND_OPTIONS`, `CLOSED_SEND_OPTION_STEP_TYPE` and
`closedSendOptionStepTypes(options)`. The first-step types they map to are the
ones the early gate lets through, and the composer uses the same list for the
Send Flow dialog (the template tab shows when `whatsappTemplate` is listed).

The Send Flow dialog loads active flows by `startType`. For both WhatsApp and
Messenger, it matches the template ID in the published flow or node to a
template belonging to the conversation's inbox. Only templates in the first
step are eligible.

`sendableWhenClosed` makes the list match the send gate. The list and the gate
share `startsWithStepType` (`packages/business/src/flow/filters.ts`), so:

- only the **published** version counts (`!isDraft && isLatest`), not a draft;
- only the **first step** of the start node counts, and the `WA_TM01` alias is
  accepted by both;
- it implies active flows only (the gate refuses inactive ones);
- with `inboxId`, the server also keeps only flows whose template belongs to
  that inbox's WhatsApp number or Messenger page and is `APPROVED`, so clients
  that cannot read flow nodes (mobile) get a list the send will actually
  deliver. The front gate (`assertManualSendWindowOpen`) only checks the first
  step type; template ownership and `APPROVED` are enforced by the worker at
  send time.

Without the flag the list keeps its looser behavior (draft or published, any
step), which broadcasts and agents rely on.

Known limitation: the Node tab only lists flows whose **start** node begins
with a template. A template-first node in a flow whose start node is text would
pass the gate but is not offered.

## Where it is enforced

1. **Early, synchronous** - `messageService.assertManualSendWindowOpen`
   (`packages/business/src/message/assert-manual-send-window-open.ts`) throws
   `messagingWindowClosedException` (`messagingWindowClosed`, 409) before
   anything is queued, so API, CLI and MCP callers get the error at once instead
   of a 202 followed by a worker failure. It also lets a flow through whose
   first step is a template of a type listed in `closedSendOptions` (one query
   for the flow and its published nodes). Callers: `sendOutgoing`
   (`messages.create`, `contacts.sendMessage`, the Inbox action),
   `contacts.sendFlow` and `contacts.triggerAutoReply`. It is deliberately not
   inside `createOutgoing`, so system sends cannot throw in their own flow.
   A flow that starts with the other channel's template type (a WhatsApp
   template flow on Messenger, a Messenger template flow on WhatsApp/Instagram)
   now gets this 409 up front; before, it was queued and delivered nothing.
2. **Last line, in the worker** - the window can close while a job waits in the
   queue:
   - Messenger / Instagram: `resolveMessagingPolicy` maps the state to
     `RESPONSE` / `HUMAN_AGENT` or the existing
     `*_human_agent_window_expired` error.
   - WhatsApp: `whatsapp_messaging_window_closed`.
   - TikTok: `tiktok_messaging_window_closed`.
   Both use `assertManualSendWindowOpen` from the sdk.

On WhatsApp, outside the window send an approved template with
`messages.sendWhatsappTemplate` (it goes through its own job and bypasses the
gate). A call permission request is a free-form message and is gated like any
other.

## Where clients read it

- **API**: every `contactInboxes[]` element of `conversations.get` and
  `conversations.list` (full and compact view) carries
  `messagingWindow: { state, changesAt, closesAt, closedSendOptions }`.
- **Builder UI** (`message-input.tsx`): reruns `resolveMessagingWindow` on the
  contact inbox already in the store, so the realtime patch of
  `lastIncomingMessageAt` reopens the composer without a refetch. A timer fires
  at `changesAt`. WhatsApp's closed banner offers the template tab.
- **Mobile** (separate repo): read `contactInboxes[].messagingWindow` and set a
  timer to `changesAt`. On a realtime `messageCreated` with
  `messageType: "incoming"`, refetch the conversation (or compute
  `closesAt = createdAt + window`), otherwise the composer stays locked after
  the contact writes. Handle `messagingWindowClosed` and the
  `*_window_expired` / `*_window_closed` codes, and drop any local 24 h / 7 day
  arithmetic. The field is additive, so older app versions keep working.

## Notes

- A review thread (`sourceId` `review:<id>`) is not a direct conversation, so like a comment thread its window is `notApplicable` and no window gate applies. Its replies are public comment replies, accepted only as `docs/reviews.md` describes.
- Clock skew can make a client lock or unlock a few seconds early; the server
  always decides.
- `messaging-window.ts` is pure (no Node-only imports): the builder router and
  schema import it (AGENTS.md invariant 25).
- `sendFrom: "api"` also covers system-made sends (e.g. order notifications):
  (order notifications, booking links, call permission requests) are now
  refused by the WhatsApp/TikTok worker gate outside the window too. Those
  callers use `createOutgoing` directly, so they get no early 409: the failure
  surfaces in the worker.
- The worker re-reads the contact inbox only for a manual send whose queued
  window reads `closed`, and patches only `lastIncomingMessageAt`, so a message
  that arrived while the job waited reopens it.
- `resolveConversationMessagingWindow` (sdk) takes the channel as a plain string
  (unknown channel: `unlimited`); the list query, the composer and the business
  gate all use it.
