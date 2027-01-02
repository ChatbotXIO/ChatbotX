# Broadcasts — who a broadcast reaches

How a broadcast's audience is built and how to reach contacts by whether they
have ever messaged you. Applies to every channel.

## The audience

By default a broadcast is sent to the contact inboxes on the selected pages
(or channels) that match its contact filter **and already have a direct chat**
with the page. Contacts with no direct chat yet — for example someone who only
commented on a post, or an imported contact — are left out, so a broadcast
opens no new conversations. The recipient count shown while creating it is
this audience; it is also what preparation sends to.

## Targeting by chat history

A condition on the **Last interaction** contact filter chooses the audience by
chat history instead, and then also covers contacts with no direct chat: one
is opened for each of them when the broadcast is prepared, and the message is
sent there. **Last interaction** reads the last time the contact sent the page
a message; comments do not count, and opening a direct chat does not change
it.

| To send to | Filter |
|---|---|
| Contacts who already have a direct chat (default) | No **Last interaction** condition |
| People who have never messaged the page, including those with no direct chat | **Last interaction** → **Has no value** |
| People who have messaged the page before | **Last interaction** → **Has any value** |
| Everyone | Both conditions above, matching **any** of them |

**Last interaction** looks at the contact as a whole: a contact who messaged
you on another channel counts as having messaged.

The channel decides whether a contact who never messaged the page can receive
the message; it may reject it. Those sends show up as **failed** in the
broadcast's statistics, not as delivered — the recipient count is who the
broadcast targets, not who received it.

## Moving a broadcast back to draft

A broadcast can be moved back to draft while it is still being prepared. The
preparation stops, and any recipients it already wrote are cleared in the
background. Until the preparation has stopped and the cleanup is done,
scheduling the draft again is refused with a message to try again shortly;
after that, scheduling goes through.

## The broadcasts a contact was sent

`GET /v1/contacts/{identifier}/broadcasts` (CLI: `chatbotx contacts broadcasts list`) and
the **Broadcasts** section of the Inbox contact panel list the broadcasts a
contact was a recipient of, newest first by scheduled time, with keyset paging
(`perPage`, opaque `cursor`) and an optional `search` (part of the name, or the exact id). It is read-only; read a broadcast in full with
`broadcasts.get`.

- A broadcast is listed only once it reached the channel for that contact
  (`sent`) or failed for them. Rows written while the audience is being prepared
  but never sent, drafts and deleted broadcasts are left out.
- `recipientStatus` is the furthest outcome for the contact: `failed`,
  `clicked`, `seen`, `delivered`, or `sent` (handed to the channel, no delivery
  receipt yet). `broadcastStatus` is the status of the broadcast itself.
- Each run of a repeating broadcast is its own row; the repeating template never
  sends, so it never appears.
- A member restricted to assigned contacts gets the same not-found for a contact
  they cannot open as everywhere else.
- `search` runs on the server, so it finds a broadcast on any page; a name match is a case-insensitive substring (`%` and `_` are plain characters), and an id matches only when the text is a valid bigint. The panel shows the list in a scrolling area of capped height with a debounced search box.
- No new index: the read walks the contact's own `ContactOnBroadcast` rows through
  the existing `contactId` index (a contact has few of them) and joins `Broadcast`
  by primary key.

## What Clicked counts

**Clicked** is the number of recipients who tapped at least one countable button
of the broadcast's own message. A second tap, or a tap on a second button, adds
nothing, and a button of a flow the tap then started is not the broadcast's:
only the template (or flow message) the broadcast sent counts.

- **Counted: reply buttons** of a Messenger or WhatsApp template, whether or not
  a flow is bound to the button, and on a WhatsApp carousel card. A tap is
  credited to the broadcast named in the button's payload, even when the
  workspace has no flow to run for it, so counting never depends on a flow
  existing. A WhatsApp Flow form button counts when the form is submitted.
- **Sends made through the API** need no extra field. A content-set or
  `templateParams` send with no `buttons` gets a payload on every reply button
  of the template; `buttons` sent without template params are kept (with the
  flows they run) instead of being dropped. A tap on a button added this way is
  counted and then handled like a typed label.
- **Counting never changes routing of a button that already had a payload.** The
  same flow, keyword or AI answer runs, or stays silent, as before the tap was
  counted. A delivery status update is never a click.
- **Messages already delivered** count from now on when their payload names the
  broadcast. Taps that were lost before are not recovered: nothing is backfilled.

What it cannot count:

- **Link buttons** of a template: URL, magic link, Mini App and Minigame. They
  open a page and send no tap event back.
- **Call, copy code, catalog and payment buttons.** No tap event reaches us.
- **A Messenger template made outside ChatbotX with a fixed payload.** The
  payload cannot carry the broadcast, so its tap is not credited. A template
  whose payload has a prefix before the variable is not verified either.
- **A send that has no source**, such as a manual send from the Inbox: there is
  no broadcast to credit.
- **A WhatsApp Flow form sent by an older flow step**, whose token names no
  source.

## Contacts who left a phone number or an email

Next to sent, delivered, seen, clicked and failed, every broadcast reports two
more numbers: **contacts who left a phone number** and **contacts who left an
email**, with the list of those contacts (`analytics.broadcastStats` returns
`contactInfo:phoneCaptured` / `contactInfo:emailCaptured`; `broadcasts.listContacts`
and bulk tagging by stats accept the same two `eventType` values).

**Counting rule.** A contact counts when they send a message containing a phone
number or an email while the latest content the **bot** sent them belongs to the
broadcast: the broadcast's template, or its flow (a bot message continuing the
same flow, such as a Get User Data question, keeps the attribution). If the bot
sent anything else afterwards (an AI reply, keyword text, another flow, a
sequence, a comment automation), it no longer counts. Agent messages do not end
the attribution. There is no time window.

- **One row per contact, broadcast and info type.** Sending the same number
  again, or a different one, does not change the count; a phone and an email
  are two separate numbers.
- Only ids, the info type and the time are stored in `ContactInfoCapture`, never
  the phone number or the email. `occurredAt` in the list is when the contact
  sent the message, newest first.
- **The numbers are late** by a few seconds (a background queue writes them),
  so reload the list to see new ones. The broadcast table, the recurring run
  grid and the contact list read live. Only the public `analytics.broadcastStats`
  endpoint (and the analytics route behind it) is cached for up to about
  2 minutes, and a capture does not invalidate that cache. They may undercount
  after an incident (a lost event or job), a recipient the broadcast never
  marked delivered, or messages removed by retention; they never guess. On
  WhatsApp the recipient only counts once the delivery receipt arrived, so it
  undercounts more than other channels.
- **Recurring broadcasts** count per run; a run's numbers are its own.
- Captures are history: deleting a contact removes theirs, deleting an inbox or
  a contact inbox keeps them. The contact list and its total only count contact
  inboxes that still exist, so the total always matches the pages; the
  `left phone` / `left email` numbers on the broadcast table keep counting the
  kept captures, so they can be higher than the list total.
- Moving a broadcast back to draft clears its captures in the same background
  pass as its recipients; rescheduling is refused until both are gone. Hard
  deleting a broadcast drains them first, and the broadcast row is only deleted
  under a row lock once none remain.

## Automatic stop when the channel account is blocked

When a **broadcast** message is refused because the channel account itself is
blocked from sending (not one recipient), every `sending` broadcast of that
page is stopped (`cancelled`) and the reason is recorded on the broadcast:
`statusReason` (`accountPolicyBlocked` or `accountSendRestricted`),
`statusErrorMessage` (the provider's text, at most 500 characters) and
`statusInboxId` (the page). The public API returns the three fields; the
builder shows a red line under the status.

- **Which errors:** each channel's error mapper assigns a neutral
  `ChannelError.reason` to the codes its provider documents for an
  account-level send block (Messenger `2022` and `10/1893063`, Instagram
  `100/2534029`, WhatsApp `368` and `131064`, Zalo ZNS `-1351`). The worker,
  the service and the UI read only the reason, so another channel takes part by
  assigning a reason in its own mapper. Codes with two meanings or no documented
  meaning (WhatsApp `131031`, Zalo `-248`, Messenger `368`) are deliberately not
  assigned.
- **Scope:** only a broadcast send triggers it. Sequences, flows and inbox sends
  are not stopped. One blocked page stops the whole broadcast, including a
  multi-page or omnichannel one; a repeating series is paused with the same
  reason (a run's series carries all three fields).
- **Only synchronous errors:** the stop reads the error the channel returns to
  the send call. A failure the provider reports later through a status webhook
  (WhatsApp delivery receipts) does not reach this path and does not stop
  broadcasts.
- **Resume:** resuming or moving the broadcast back to draft clears the reason
  fields. The resume dialog shows a warning (reason, page, provider error) with a
  "continue anyway" button; the public `resume` does not block. If the page is
  still blocked the first message fails and the broadcast stops again.

## Send speed

`sendRatePerMinute` (default 500, max 1000) is a number of **recipients** per
minute, not messages: a flow with several messages sends more messages than
recipients. Each Page or number is additionally capped, so the real rate can be
lower than the configured one.

- **Spreading per inbox.** Every minute the worker splits a broadcast's rate
  across the inboxes (Pages, numbers) it still has recipients for and books each
  recipient a send time on its inbox. An inbox with nothing left hands its share
  to the others and is remembered as drained for the run (a Redis set that
  expires; if it cannot be read every inbox is read). Only connected inboxes
  take part; recipients on a disconnected inbox are settled like any other
  recipient outside the inboxes. Several broadcasts on one inbox add up and
  share the cap.
- **Many inboxes.** A tick works at most 16 inboxes
  (`INBOX_SEND_MAX_LANES_PER_TICK`), a window over them that moves on each
  minute, so every inbox gets its turn and one tick stays cheap in a workspace
  with hundreds of inboxes; the broadcast is not complete while an inbox has not
  been seen drained. Inboxes known to hold recipients (read from the head of the
  pending list) get the lanes first, and a few lanes always rotate over the
  rest, so holders that cannot send (paused, full) never starve the others. Each
  scoped read has a statement timeout (250 ms for an inbox not known to hold
  recipients, 2 s otherwise); on timeout the inbox is neither sent nor drained
  that tick and is tried again. Only an exact empty read marks an inbox drained.
  A paused or full inbox with nothing pending is settled with a one-row read.
- **Per-channel cap.** Messenger and Instagram start at 40 messages per second per
  Page, WhatsApp at 80 per number (`inbox-send-pacing.ts` in
  `packages/database/src/partials`). The cap adapts (AIMD): it drops when Meta's
  usage headers or a rate-limit error (`#613`) say the account is close to its
  limit, and climbs back slowly while sends are healthy. It never exceeds the
  starting value.
- **Send-time gate.** A broadcast job asks for a free slot when it starts. If
  none is free it waits (BullMQ delayed) until its slot instead of sending, so a
  backlog that became due after a worker outage drains at the cap with no burst.
- **In-flight window.** Each inbox has at most about 70 seconds of sends queued;
  the rest of the audience stays pending in the database and is booked on a later
  minute. A queued job's place is checked 15 minutes after its planned start:
  while the job is still queued or running (a send outage) the place is renewed,
  so the backlog does not grow; only the places of finished or missing jobs are
  freed. The check is bounded per inbox and per broadcast each minute, and an
  inbox's ledger is forgotten only after a day with no activity, so a later
  broadcast still sees the jobs of an earlier one.
- **Chat worker outage.** The flow job waits `CHAT_JOB_WAIT_TIMEOUT_MS` for each
  chat step, then moves on. A broadcast step still queued past that wait is gated
  like a send (steps on time are not), so the backlog drains at the cap when the
  chat worker returns.
- **A paused or full inbox with no recipients left** does not keep the broadcast
  open: when only such inboxes remain, one existence read each settles them.
- **Stop and resume.** A job that was queued when the broadcast was stopped
  re-arms its recipient (`sent = false`) so Resume sends it. That reset only
  happens while the broadcast still cannot send, and it locks the broadcast row
  (`FOR SHARE`) in the same statement, so a Resume (which updates that row)
  waits for it, and a Resume that already committed turns it into a no-op; the
  job then goes on and sends under the new run (unless the recipient already
  failed, which stays failed). To keep a quick stop, resume, stop from
  interleaving with the jobs the first stop left queued, a broadcast's status
  changes (stop, resume, move to draft) are refused for 5 seconds after the
  previous one (`BROADCAST_STATE_CHANGE_COOLDOWN_MS`, a `SET NX PX` mark in the
  cache Redis taken before the change and given back if it fails; the change
  is allowed when Redis is down). The API and the app both go through the same
  service, so both get it: the public API answers 400
  `broadcastStateChangeCooldown` (see `docs/developer/workspace-api-tokens.md`).
- **No retry for `#613` on a broadcast send.** The failure is final for that
  recipient; retrying only deepens the overload. Live (non-broadcast) traffic -
  inbox replies, flows, sequences - is never gated and keeps its normal retries.
- **State lives in the Redis cache role** (the same one used for other caches).
  If it is evicted or restarted the cap resets to its start, at most one small
  burst follows and the in-flight backlog may grow by one window. A send is never
  duplicated, and a Redis error makes the planner hand off nothing for that tick
  instead of guessing.
- Emergency off switch: `BROADCAST_SPREAD_SENDS=false` on the worker. New
  hand-offs are then sent at once, with no booking, gate or in-flight cap. Jobs
  already queued with a claim still finish under the gate, `#613` on a broadcast
  send is still final, and send feedback still updates the cap state.
