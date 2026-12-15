# Orders created in a channel's own inbox (Meta Business Suite)

An agent can create an order for a customer in Meta Business Suite (Page Inbox).
ChatbotX shows it as an order card, records it for the contact, and offers it as
a contact filter, a trigger event and an outbound webhook event. Today only
Messenger sends it. It is a different thing from a web shop order (`docs/ecommerce.md`).

## How an order is recognised

The Page webhook delivers only an echo with a bare `fallback` attachment (a
title, no payload, no url, no text). The order's amount exists only on the
message's Graph `shares` edge, as Meta's own English text such as `$124.00 order`.
Meta does not document this, so recognition is a strict rule, not a guarantee
(`integrations/messenger/src/lib/channel-order.ts`, `recognizeChannelOrder`):

- the message was sent by the Page;
- the share has no `link`;
- the whole `description` is `<amount> order`: a number with at most one short
  letter group around it and any currency symbols, and nothing else (`₫111
  order`, `VND 124,000 order`, `$124.00 order`; not `Summer order` or `2 items
  order`). The currency is not checked.

`amountText` is the description without the trailing `order`, kept as text. Every
request that reads `shares` sends `locale=en_US`, because Meta translates the
text otherwise. The `shares` request never asks for `template`.

- **Webhook.** For an echo whose only content is a bare fallback, the parser calls
  `GET /{mid}?locale=en_US&fields=created_time,shares.limit(10){description,id,link,name}`
  (5 s timeout, one retry). A Graph failure or an unexpected reply is logged and
  never throws: the message is saved as unsupported content with its title.
- **History.** See "History sync" below.

## What is stored

- The message: `text` empty, `contentAttributes = { type: "channel_order",
  amountText, title? }`. `title` is the share's `name`, which is the order's
  description; it is absent when the agent gave none. The inbox shows an order
  card and the conversation list shows `Order: <amountText>`.
- The contact activity `channelOrderCreated` / `inbox`, reference id = the page's
  inbox id, one row per contact and page, at the order's own time
  (`docs/contact-activity.md`). The worker writes it before saving the message,
  so a failed write retries while the message is still new.
- Nothing else: no order record, no status, no amount as a number, and it is not
  counted in "Total spent" or "Number of orders".

## Filter, trigger, webhook

- **Contact filter** `channelOrderCreated`, "Orders from Meta Business Suite",
  in the Ecommerce group: `isNotEmpty` (default), `isEmpty`, `in` / `notIn`
  with pages (inbox ids from `inboxes.list`). It has no tracking date. Contact
  lists, broadcasts, flow conditions and templates all use it; a template
  rewrites the page ids like the `inbox` filter.
- **Trigger condition and webhook event** `channelOrderCreated` /
  `channel_order_created`, "New Order From Meta Business Suite", right after "New
  Order" in the Ecommerce group of both menus. A simple condition (no page, no
  settings); `triggers.update` and the webhook update accept
  `{"type":"channelOrderCreated"}`. No new endpoint exists.
- **When the event fires**: once, for the delivery that stored the message, and
  only while automation is allowed. Never for a duplicate delivery, a standby
  echo (another responder holds the thread) or the history sync. It carries the
  receiving contact inbox, so actions reply on the right channel. Like the
  neighbouring events, a failed enqueue does not fail the receive job: the error
  is logged and that trigger or webhook is not delivered. The event is also lost
  if the worker dies between the save and the emit.
- **Webhook payload**: the base payload plus `channel`, `inbox_id`,
  `conversation_id`, `message_id`, `title` (`null` when absent) and `amount_text`.

```json
{ "event": "channel_order_created", "contact_id": "123", "timestamp": "…", "channel": "messenger", "inbox_id": "456", "conversation_id": "789", "message_id": "1011", "title": "sp1 description", "amount_text": "$124.00" }
```

## History sync

The Messenger history walk (coexist sync, the inbox "Sync messages" action,
contact resync: all through `importMessengerConversation`) adds the `shares` edge
and `locale=en_US` to the existing thread messages request, so there is no call
per message.

- An order the Page sent that would otherwise be skipped as empty is imported
  with the webhook's `channel_order` content. A message with text or media, a
  link or other share, and every customer message stay as they are.
- The activity of every order on a fetched page is recorded in one batch per
  page, at the message's own time, including orders already stored. The write is
  idempotent. History never emits a trigger or webhook event.
- **Fallback.** When Graph refuses the request with error code 1 or 2 (some pages
  do, including "reduce the amount of data"), the page is read again at once with
  the request as it was before, and the Page is remembered in Redis for six
  minutes (`messenger-history-shares-skip:<pageId>`) so its other conversations
  skip the failing request. Token, permission and rate-limit errors keep their
  handling. A page read that way syncs as before, with no order recognition.

## Limits

- Meta returns the order's description but not its product name, and only one
  product per order is represented; the order's items and status are not available.
- The amount is text. A symbol alone does not identify a currency.
- Recognition depends on Meta's English text. If Meta changes it, orders show as
  unsupported content with their title until the rule is updated.

## Reusing it for another channel

1. Return `ReceivedMessageResult.channelOrder = { title?, amountText, createdAt }`
   from the channel parser, and `contentAttributes = { type: "channel_order",
   title?, amountText }` on the message. Nothing in the worker, the filter, the
   event, the webhook or the builder names a channel.
2. For history, recognise the order in the channel's history walk and record the
   same activity (`channelOrderCreated` / `inbox`, the inbox id) in one batch per
   page, as `importMessengerConversation` does.
