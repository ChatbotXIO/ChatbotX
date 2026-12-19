# SMS channel (Twilio)

Two-way text messages as a channel. A workspace connects its own Twilio numbers, the bot
answers inbound texts through the normal flow engine, and agents can reply from the Inbox.
SMS is a regulated channel, so ChatbotX never sends an SMS to a contact who has not been
explicitly opted in (see Consent).

Channel type, integration type and connection provider are all `sms`. The integration package
is `integrations/sms` (`@chatbotx.io/integration-sms`). Twilio REST basics (auth header, error
mapping, account and number lookup, Messaging Service and Messages calls) live in
`packages/twilio` (`@chatbotx.io/twilio`), shared with the Voice channel. The signature check is
on the server-only subpath `@chatbotx.io/twilio/signature` (it uses `node:crypto`, AGENTS.md
invariant 25) and is imported only by route handlers.

## Setup

1. Open Settings, Channels, SMS (or the channel picker with `?channel=sms`).
2. Enter the Twilio Account SID and Auth Token, then load numbers. The token travels only in the
   request body, is stored encrypted (`encryptUtils.encryptText`), and is never logged or returned.
   Inbox list payloads strip the SMS credentials (`projectIntegrationSms`).
3. Pick one or more SMS-capable numbers and connect (the button stays disabled until numbers are
   loaded and one is selected). Each number becomes one SMS inbox and consumes channel quota.

Buying numbers, A2P 10DLC and toll-free verification are done in Twilio, not here.

## Messaging Service model

There is **one Twilio Messaging Service per (workspace, Twilio account)**
(`IntegrationSmsService`, unique on `(workspaceId, accountSid)`). Each connected number is one
`IntegrationSms` row (one inbox) pointing at that service, and the number is added to the
service's sender pool.

- Service creation sets `FriendlyName="ChatbotX <workspace name>"`, `InboundRequestUrl`,
  `InboundMethod=POST`, `StatusCallback` and `UseInboundWebhookOnNumber=false`.
- Webhook URLs are `<webhookBaseUrl>/integrations/sms/twilio/<serviceRowId>/inbound` and
  `/status`. `webhookBaseUrl` is the broker origin
  (`new URL(buildBrokerCallbackUrl("/")).origin`) and is stored on the service row.
- Sends use `POST /Accounts/{sid}/Messages.json` with `MessagingServiceSid`, `From=<the inbox's
  own number>`, `To`, `Body` and optional `MediaUrl`. `From` is always the inbox number, so a
  contact keeps talking to the same number instead of whichever one the sender pool picks.
- **ChatbotX never writes `IncomingPhoneNumbers/{PN}.json`.** Connect and disconnect never change
  a number's own SMS or Voice settings, so a number can be both a Voice and an SMS inbox.
  With `UseInboundWebhookOnNumber=false` the service's webhook takes over inbound SMS; removing
  the number from the service on disconnect gives the number's own SMS webhook back.
  The number list shows an in-use warning (`inUseBy`) when a number has its own SMS URL or
  TwiML App; connecting still goes ahead.

### Connect rules

- Connect takes a per-(workspace, Twilio account) lock; a second concurrent connect for the same
  account fails with `SMS_CONNECT_IN_PROGRESS` (409), retry shortly. Invalid credentials fail
  with `TWILIO_AUTH_FAILED` (422).
- An existing service row is reused: the Auth Token is re-saved (the fix for a rotated token,
  which otherwise fails every webhook signature check) and the Messaging Service is verified in
  Twilio; if Twilio answers 404 it is recreated and the row updated.
- The Twilio calls (add number) run after the inbox and row commit, never inside the transaction.
  If adding a new number fails its inbox is rolled back. If the service was created in this call
  and no number ended up connected, the service is deleted.
- Twilio code 21710 (already in our service) is success; 21712 (in another Messaging Service)
  is refused as `inOtherService`. ChatbotX never moves a number out of a service created elsewhere.
- Per-number results carry a **reason code**, never raw Twilio text:
  `notFound | notSmsCapable | inOtherService | duplicated | unknown`. `duplicated` is returned (status `duplicated`, no inbox) when the number is already held by another
  workspace, or by this workspace through another Twilio account's service (nothing is said about the
  holder), and when re-adding a held number to its service fails with the `connectionAlreadyConnected` error.
- Connecting a number this workspace already holds through the same service is a reconnect: credentials are refreshed, no new inbox, and the result is `connected` with `alreadyConnected: true` (not `duplicated`).
- `recordConnectionAuthorization` is called once the credentials are accepted (invariant 26).

### Disconnect

Removes the number from the service's sender pool (best effort: a failure is logged and the
disconnect completes; 404 counts as success), then deletes the inbox and `IntegrationSms` row.
Under the same lock, **disconnecting the last number of a service deletes the Messaging Service**
(404 counts as success) and the service row. Workspace purge does the same cleanup best effort.

## Consent (opt-in)

`Contact.smsOptIn` is `boolean NOT NULL DEFAULT false` with a real database default and no
backfill: every contact starts opted out. It is **per contact, not per number**: one flag covers
every SMS number in the workspace, matching Twilio, which applies an opt-out to the whole
Messaging Service.

**Three writers set `smsOptIn = true`, and nothing else:**

1. the **Set SMS Opt-In** flow step (`optInSms`; **Set SMS Opt-Out** is `optOutSms`);
2. an inbound **START, YES or UNSTOP** reply;
3. the public `contacts.update` with `smsOptIn: "true"` (audit-logged with who, when, old to new). The body is a flat map of string values (`{"smsOptIn":"true"}`; only `"true"` or `"false"` is accepted). The CLI builds flags only from named body properties, so `chatbotx contacts update` has no `--smsOptIn` flag; use the public API or the MCP `call_tool`.

Contact import, contact sync, templates and every other path may only set it `false` or leave it
unchanged. STOP-family replies and Twilio error 21610 set it `false`.

### STOP / START handling

Inbound consent is read from Twilio's `OptOutType` when present. When absent, the trimmed,
case-insensitive body is matched: `STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, REVOKE, OPTOUT, QUIT`
opt out; `START, YES, UNSTOP` opt in. The consent keyword message is always **stored** in the
conversation. Whether automation (Default Reply, keywords, a pending Get User Data) runs on it
depends on the keyword:

- **Opt-out keywords** always suppress automation: Twilio has already answered and would refuse
  our own send with 21610.
- **An opt-in keyword** (START, YES, UNSTOP) suppresses automation only when it actually changed
  consent from false to true, because Twilio has already sent its re-subscribe confirmation.
  From a contact who is already opted in it is an ordinary message and routes normally (for
  example, YES can answer a pending Get User Data).

A STOP (or a 21610) opts out the contact that texted it and every other contact with the same
phone: by the literal forms above, or by a stored national form that normalizes to the sender in
the workspace's `targetCountry`. The national forms are looked up as exact strings (national
number with and without trunk prefix, national and international display formats), so a phone
stored in some other spelling (`415.555.0123`) is not matched.

After a STOP, Twilio blocks **every** send from that Messaging Service until the contact texts
START or UNSTOP. A flow's Set SMS Opt-In step cannot lift it. If a Default Reply starts with Set
SMS Opt-In, this loops: the step flips the flag to true, the send fails with 21610, the flag goes
back to false, and one Error Log row is written per inbound message; nothing reaches the contact.
Note that YES does not lift a STOP on toll-free numbers.

### Error 21610

A send Twilio refuses with 21610 (the recipient opted out at Twilio), synchronously (the send
itself gets a 400 under Twilio's default STOP filtering) or via the status callback, sets
`smsOptIn = false` and fails the message like any blocked send.

### Twilio 5xx and network failures

Twilio Messages has no idempotency key, so a 5xx, network error or the 15 second request timeout
may still have sent the text. These map to a network error that is **not** queue-retried for SMS,
so the contact cannot receive a duplicate.

### The Default Reply must start with Set SMS Opt-In

Because a first-time texter is not opted in, a Default Reply that should answer them **must start
with Set SMS Opt-In**; otherwise every Send Text in it is blocked. The step's help text says so.
The Set SMS Opt-In and Opt-Out steps are in Actions, SMS, available for all channels (a
Messenger flow may collect consent before an SMS campaign) and in the Voice action menu.

## The consent gate

Every outgoing SMS is blocked unless the contact is opted in, on two layers:

- **Early gate (manual sends).** Inbox composer, `messages.create`, `contacts.sendMessage` and
  `contacts.sendFlow` are refused up front with `SMS_OPT_IN_REQUIRED` (422) before any row is
  written. A manual "send flow" is refused too, even one whose first step is Set SMS Opt-In, so
  the error names an automation as the way in: a flow triggered by the contact's own text, or run
  on another channel. The Inbox shows a notice that the contact must be opted in by a flow.
- **Last-line gate (worker send).** The worker re-reads `smsOptIn` uncached, so a job queued
  before a STOP makes no Twilio call. Blocked sends are recorded as follows:
  - a **broadcast** recipient is marked failed with reason `Skipped – not opted in to SMS`; it
    gets **no** Error Log row and no `message:failed` event;
  - **every other** blocked send (flows, automations, sequences, API, CLI, MCP) writes exactly
    **one** Error Log row, `Contact has not opted in to SMS`.
  A flow is not stopped by a blocked send: the step is skipped and the flow continues.

## Inbound webhook

`/integrations/sms/twilio/<serviceId>/<inbound|status>` is public because the existing
`/integrations` prefix in `PUBLIC_ROUTES` covers it (it was not added separately):

1. Unknown service: 404. **Frozen workspace: an empty `<Response/>` (200)**; inbound messages
   and status callbacks are not stored and nothing is enqueued or automated. A signed inbound
   **consent keyword** (STOP and the other opt-out words, START/YES/UNSTOP, or Twilio's
   `OptOutType`) is still recorded on the existing SMS contact (`setSmsOptIn`, source `keyword`),
   so an opt-out sent while the workspace is frozen holds when it unfreezes. An opt-out also stops
   every other contact with that phone (`optOutSmsByPhone`), as the unfrozen worker path does, even
   when the number has no SMS contact on the inbox. An opt-in from a number with no SMS contact
   records nothing.
2. `X-Twilio-Signature` is validated with the service's Auth Token against the URL built from the
   stored `webhookBaseUrl` or the actual request URL (as Voice does). Failure: 403. A 403 on every
   webhook usually means a rotated Auth Token or a public URL that differs from `webhookBaseUrl`.
3. `inbound`: the inbox is resolved by `To` among the service's numbers; Twilio retries are
   de-duplicated on `MessageSid` (one stored message, one automation run). The contact-inbox
   source id is `From` (E.164) and new contacts get `phoneNumber = From`. A phone that already
   belongs to a workspace contact attaches to it, not a duplicate: by digits (`15551234567`,
   `+1 555 123 4567` and `+15551234567` match), or by a national form that normalizes to `From`
   in the workspace's `targetCountry` (`4155550123`, `(415) 555-0123` in a US workspace), the
   same normalization a direct SMS uses to pick its recipient. The answer is always `<Response/>`: replies go through
   the send path so the consent gate applies.
4. **Inbound MMS** (`NumMedia > 0`): each `MediaUrlN` is downloaded with the account's Basic auth
   and re-hosted in our storage. The Authorization header is only sent to **https
   `api.twilio.com`** (the host allowlist); a redirect is followed once, to https, without the
   header. A media file is capped at 10 MB.
5. `status`: on `failed` / `undelivered` the outgoing message is settled per
   `docs/failed-outgoing-messages.md` (Inbox sends keep `sendError`; others are removed and logged
   to the Error Log). 21610 also sets `smsOptIn = false`.

## Flows and limits

- The SMS flow policy offers **Send Text**, **Get User Data** and **Actions**: no buttons, quick
  replies or cards, no text formatting (`noButtons: [sendText]` strips buttons from a Send Text).
  `getUserData` on SMS starts with an empty Skip label. A step SMS cannot send that still reaches it
  (a channel-agnostic flow with Send Image, a card, a product…) or a message without text is
  refused with a non-retryable error (`sms_unsupported_step`, `sms_empty_text`): nothing is sent,
  the message fails into the Error Log (an Inbox message keeps its `sendError`) and a flow carries
  on with its next step. It is never reported as sent.
- Text limit **1600 characters** (`SMS_MAX_TEXT_LENGTH`): a longer flow text is refused at publish,
  and a longer body is refused at send with a non-retryable error and no Twilio call (an Inbox
  message keeps a clear `sendError`).
- **Attachments**: SMS sends text only. A manual or API send with any file (an image, a PDF,
  audio) is refused up front with `SMS_ATTACHMENTS_NOT_SUPPORTED` (422) before any row is
  written; the send handler also refuses a message with attachments (`sms_attachments_unsupported`,
  non-retryable) instead of sending the text alone.
- **MMS**: inbound images are supported. Outbound `sendImage` is not offered yet (it is not in
  the SMS flow policy); `MediaUrl` is wired in the send path, but MMS only works from US/Canada
  numbers, and elsewhere Twilio fails the send and the status callback logs it.
- `smsOptIn` is a contact filter field (audiences can target opted-in contacts) and shows in the
  Inbox contact panel.
- **SMS node in another channel's flow.** A Send Message node whose channel is **SMS** texts the
  contact even when the run is on Messenger, WhatsApp, etc. (`resolveStepDelivery` in
  `apps/worker/src/integration/handlers/flow.ts`, target from `resolveSmsDeliveryTarget` in
  `packages/business/src/integration-sms/delivery-inbox.ts`). Only the node's message steps move:
  actions, the quick-reply arming and the next node stay on the run's contact inbox.
  - The contact has its own SMS contact inbox on a connected number: the step runs on it, like
    any SMS conversation. An SMS contact inbox whose number was disconnected is skipped.
  - Otherwise it is a **direct SMS**: the text goes to `Contact.phoneNumber` (E.164) from the
    workspace's first connected SMS number. **No SMS contact inbox is created** and no other
    contact's identity is used, even when another contact already owns that number: contacts stay
    separate. The message row is stored on the run's contact inbox with
    `contentAttributes.deliveryChannel: "sms"` (`DELIVERY_CHANNEL_KEY`). Only **Send Text** goes
    direct; any other step (Get User Data included: its answer would arrive on another contact) is
    skipped and logged. Replies to a direct SMS reach whichever contact owns that phone's SMS
    identity, not this conversation. The direct-send record (`sms:direct:<SID>`, below) is best
    effort: if it cannot be written the send still counts as sent, only its statuses go unmatched.
  - No phone or no connected SMS number: the step is skipped and logged, never sent on the run's
    channel.
  - The opt-in gate reads the **flow contact's** `smsOptIn`.
  - Delivery statuses of a direct SMS are matched by Twilio SID: the send stores
    `sms:direct:<SID>` → the message's contact inbox in Redis for 7 days
    (`apps/worker/src/chat/utils/sms-direct.ts`); `message-status.ts` checks it before the
    recipient-phone lookup. A status after 7 days is not found, like any unknown message.
  - **STOP / carrier opt-out by phone**: an inbound STOP keyword and a Twilio 21610 (status
    callback or synchronous) also opt out every other opted-in contact of the workspace with that
    phone number (`contactService.optOutSmsByPhone`). START only opts in the contact that texted.
  - The Inbox draws an **SMS** badge on a bubble delivered over SMS (`deliveryChannel`, or a
    message on an SMS contact inbox) when the conversation's own channel (`contactInboxes[0]`,
    ordered by id) is not SMS.

## Testing with the Twilio Virtual Phone

The Virtual Phone (`+1 877 780 4236`) can send to and receive from a Messaging Service's numbers
without A2P 10DLC or toll-free verification.

1. Connect a Twilio number (trial accounts work) and publish a Default Reply that starts with
   **Set SMS Opt-In** followed by **Send Text**.
2. Text the number from the Virtual Phone: the bot answers.
3. A contact without opt-in gets nothing, and the Inbox composer shows the notice.
4. Text `STOP`: `smsOptIn` flips to false, the message is stored and no flow runs. Text `START`
   to opt back in.

## Public API

Router `smsChannels`, scope `channels`, tag Channels (not MCP-default; no `mcpSpec`, like Voice:
reachable via `search_tools`/`call_tool`):

| Procedure | Route | CLI |
|---|---|---|
| `listTwilioNumbers` | `POST /v1/sms-channels/twilio/numbers` | `sms-channels:twilio-numbers` |
| `connectTwilio` | `POST /v1/sms-channels/twilio` | `sms-channels:twilio` |
| `list` | `GET /v1/sms-channels` | `sms-channels:list` |
| `disconnect` | `DELETE /v1/sms-channels/{id}` (integration id) | `sms-channels:delete` |

Errors: `TWILIO_AUTH_FAILED` (422), `SMS_CONNECT_IN_PROGRESS` (409), `SMS_OPT_IN_REQUIRED` (422,
on the manual send procedures), `SMS_ATTACHMENTS_NOT_SUPPORTED` (422, `messages.create` and
`contacts.sendMessage` with a file). `connections.verify` works on an SMS connection: the
binding merges the service row's Twilio credentials into the number's auth pointer. `contacts` read and update carry `smsOptIn`. The UI calls the
same functions (`features/integration-sms/lib/connect-twilio-sms.ts`).

## Security

- The Auth Token is encrypted at rest, never logged, never returned (inbox list payloads strip it).
- Every webhook is signature-checked; the check uses `node:crypto` on a server-only subpath.
- Media downloads send credentials only to https `api.twilio.com`.
- Connect reports reason codes only, never raw Twilio text or another workspace's details.
- `smsOptIn = true` has exactly the three writers above.
