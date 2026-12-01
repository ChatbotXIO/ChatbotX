# Telegram Business

A Telegram bot connected to a user's **business account** (Telegram Business,
Premium) receives that account's private chats and can reply in them as the
account. ChatbotX treats those chats as ordinary Telegram contacts of the bot's
inbox: automations run on them, agents reply from the inbox, and the replies
reach the customer from the owner's personal account, not from the bot.

## Setup

1. In BotFather, turn on **Business Mode** for the bot.
2. Connect the bot to ChatbotX as usual.
3. The owner opens Telegram → Settings → Telegram Business → Chatbots, picks the
   bot, chooses which chats it may access, and allows it to reply.

Bots connected before this feature subscribe to `business_message` only after
their webhook is re-registered:

```bash
pnpm --filter worker backfill:telegram-webhooks
```

## How messages flow

| Update | Handled as |
|---|---|
| `business_message` written by the customer (`from` is the chat) | `incomingMessage`: a normal inbound DM; flows, keywords and AI run |
| `business_message` written by the owner in a Telegram app | `incomingMessageEcho`: stored as an outgoing agent message, never answered (like [WhatsApp Business-app echoes](whatsapp-business-app-echoes.md)) |
| `business_message` with `sender_business_bot` (sent by a bot for the account, including our own replies) | dropped; our own sends are already stored |

In a business chat the contact is always the chat (`chat.id`), so the owner's
echo lands on the customer's contact. `classifyTelegramBusinessMessage`
(`integrations/telegram/src/handlers/webhook.ts`) makes the call. A tap by the
owner on a button in a business chat is dropped (`isBusinessOwnerTap`), so it
never runs the button's flow as if the customer had tapped it.

Telegram numbers a business chat's messages apart from the bot's own chat with
the same person, while both land in one ChatbotX conversation. Message ids in a
business chat (inbound, echoes and our sends) are therefore stored as
`<connection id>:<message_id>` (`toTelegramMessageSourceId`), so the two never
collide and drop a message as a duplicate. Bot-chat ids stay bare.

## Reply routing

Every send in a business chat must carry the `business_connection_id`. It is
remembered on the contact's DM conversation as its channel conversation id
(`Conversation.additionalAttributes.channelConversationId`, handed to the
integration as `contact.sourceConversationId`):

- `business:<connection id>` — replies go out from the business account;
- `bot` — replies go out from the bot.

Each inbound message (and each button tap) rewrites it, so a person who writes
both to the bot and to the owner is answered where they wrote last. A
conversation with no value is the bot. `withBusinessRoute`
(`integrations/telegram/src/lib/business-route.ts`) adds the connection to every
send, typing included. No database change is involved.

## Limits and what is not handled

- Telegram lets a business bot reply only in chats active in the last 24 hours,
  and only while the owner allows it to reply. A send outside that fails with
  Telegram's error and is logged like any failed send.
- Edited and deleted business messages (`edited_business_message`,
  `deleted_business_messages`) and `business_connection` updates are not
  subscribed. Turning the connection off is seen only as send failures.
- The contact's profile is read with the bot's `getChat`, which may not see a
  customer who never wrote to the bot; the name then comes from the message.
