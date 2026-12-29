import type { TriggerEventType } from "@chatbotx.io/database/partials"
import type z from "zod"

/**
 * API docs for every condition type a trigger or webhook accepts: the name the
 * docs page shows for each `conditions` item, a one-line summary, and the
 * group it is listed under. One table, so a new condition type without docs
 * fails type checking (and `condition-docs.test.ts`).
 */

/** The condition types triggers and webhooks share: a lead condition is trigger-only (no leads webhook yet). */
export type SharedTriggerEventType = Exclude<TriggerEventType, "leadReceived">

const conditionGroups = {
  messages: "Messages (webhooks only)",
  ads: "Ads (webhooks only)",
  contact: "Contact",
  tag: "Tags",
  conversation: "Conversation",
  sequence: "Sequences",
  referral: "Referrals",
  postComment: "Post comments",
  call: "WhatsApp calls",
  store: "Store, cart and orders",
  pipeline: "Pipelines",
  leads: "Leads (triggers only)",
} as const
type ConditionGroup = keyof typeof conditionGroups

/** A line under a group heading, for what holds for every type in it. */
const conditionGroupNotes: Partial<Record<ConditionGroup, string>> = {
  store:
    "Order and web shop cart events fire only for an order or cart tied to a contact, whatever started it (web shop, app or API).",
  call: "WhatsApp Business calling only.",
  postComment:
    "Messenger, Instagram, Threads and TikTok posts whose comments the inbox tracks.",
}

/** One line under a condition; `items` nest one level deeper. */
type ConditionDetail = string | { text: string; items: readonly string[] }

export type ConditionDoc = {
  title: string
  group: ConditionGroup
  summary: string
  /** The `event` of the webhook delivery this condition sends. */
  webhookEvent?: string
  /** Field-by-field notes and an example, for the types that take settings. */
  details?: readonly ConditionDetail[]
}

const POST_COMMENT_DETAILS = (type: string): readonly ConditionDetail[] => [
  "`sourceId` (optional): inbox id from `inboxes.list`, the Page or account the post belongs to; omit or null for any inbox.",
  {
    text: "`value.scope` (optional, default `any`):",
    items: [
      "`any`: comments on every post.",
      "`selected`: only posts in `value.channelPostIds` (1 or more ids from `channelPosts.list`).",
      "`publishedFromPosts`: only posts published from the Posts feature.",
    ],
  },
  `Example: \`{"type":"${type}","sourceId":"123","value":{"scope":"selected","channelPostIds":["456"]}}\``,
]

const OPTIONAL_PRODUCT_DETAILS = (
  type: string,
  narrowedTo: string,
): readonly ConditionDetail[] => [
  `\`sourceId\` (optional): product id from \`products.list\`, to fire ${narrowedTo}. Omit or null for any product.`,
  `Example: \`{"type":"${type}","sourceId":"123"}\``,
]

const PIPELINE_DETAILS = (type: string): readonly ConditionDetail[] => [
  "`sourceId` (optional): pipeline id from `pipelines.list`; omit or null for items of any pipeline.",
  `Example: \`{"type":"${type}","sourceId":"12"}\``,
]

export const triggerConditionDocs = {
  newContact: {
    title: "New contact",
    group: "contact",
    webhookEvent: "new_contact",
    summary:
      "A new contact is created, e.g. when someone messages one of your channels for the first time.",
    details: ["No other field.", 'Example: `{"type":"newContact"}`'],
  },
  contactInfoUpdated: {
    title: "Phone or email updated",
    group: "contact",
    webhookEvent: "contact_info_updated",
    summary: "A contact's phone number or email is set or changed.",
    details: [
      "`sourceId` (required): `phone` or `email`, which one to watch.",
      'Example: `{"type":"contactInfoUpdated","sourceId":"email"}`',
    ],
  },
  customFieldValueChanged: {
    title: "Custom field changed",
    group: "contact",
    webhookEvent: "custom_field_changed",
    summary:
      "A contact's custom field gets a new value that matches `operator` + `value`.",
    details: [
      "`sourceId` (required): custom field id from `customFields.list`.",
      "`operator` (required): eq, ne, contains, notContains, startsWith, endsWith, lt, lte, gt, gte, isEmpty, isNotEmpty, isBetween, notBetween.",
      "`value`: what to compare with; `[start, end]` for isBetween/notBetween; ignored for isEmpty/isNotEmpty.",
      'Example: `{"type":"customFieldValueChanged","sourceId":"123","operator":"eq","value":"VIP"}`',
    ],
  },
  dateTimeBasedTrigger: {
    title: "Date/time based",
    group: "contact",
    webhookEvent: "datetime_based_trigger",
    summary:
      "Fires at a time computed from a contact's date custom field, e.g. 1 day before a birthday or appointment.",
    details: [
      "`sourceId` (required): id of a date or datetime custom field. `operator`: always `eq`.",
      {
        text: "`value.triggerType` (required):",
        items: [
          "`before` / `after`: `value.timeValue` `value.timeType` (`minutes`, `hours`, `days`) before/after the date.",
          '`atTheDayOf`: on that day at hour `value.at` ("0"-"23").',
        ],
      },
      "`value.timezone` (optional): IANA name, e.g. `Asia/Ho_Chi_Minh`; defaults to the workspace timezone.",
      'Example: `{"type":"dateTimeBasedTrigger","sourceId":"123","operator":"eq","value":{"triggerType":"before","timeValue":1,"timeType":"days"}}`',
    ],
  },
  contactUnsubscribedFormBroadcast: {
    title: "Contact unsubscribed from broadcast",
    group: "contact",
    webhookEvent: "contact_unsubscribed",
    summary:
      "A contact is unsubscribed from broadcasts, so broadcasts no longer reach them.",
    details: [
      "No other field.",
      'Example: `{"type":"contactUnsubscribedFormBroadcast"}`',
    ],
  },
  contactBlockedBot: {
    title: "Contact blocked the bot",
    group: "contact",
    webhookEvent: "contact_blocked_bot",
    summary:
      "A contact blocks or stops the bot. Today only Telegram reports it, and only for existing contacts.",
    details: ["No other field.", 'Example: `{"type":"contactBlockedBot"}`'],
  },
  contactUnblockedBot: {
    title: "Contact unblocked the bot",
    group: "contact",
    webhookEvent: "contact_unblocked_bot",
    summary:
      "A contact unblocks or restarts the bot. Today only Telegram reports it.",
    details: ["No other field.", 'Example: `{"type":"contactUnblockedBot"}`'],
  },
  tagApplied: {
    title: "Tag applied",
    group: "tag",
    webhookEvent: "tag_applied",
    summary:
      "A tag is added to a contact, by a team member, a flow, a trigger or the API.",
    details: [
      "`sourceId` (required): tag id from `tags.list`.",
      'Example: `{"type":"tagApplied","sourceId":"123"}`',
    ],
  },
  tagRemoved: {
    title: "Tag removed",
    group: "tag",
    webhookEvent: "tag_removed",
    summary:
      "A tag is removed from a contact, by a team member, a flow, a trigger or the API.",
    details: [
      "`sourceId` (required): tag id from `tags.list`.",
      'Example: `{"type":"tagRemoved","sourceId":"123"}`',
    ],
  },
  conversationAssigned: {
    title: "Conversation assigned",
    group: "conversation",
    webhookEvent: "conversation_assigned",
    summary:
      "A conversation is assigned to a team member or an inbox team. Fires again when it is reassigned to someone else.",
    details: ["No other field.", 'Example: `{"type":"conversationAssigned"}`'],
  },
  conversationUnassigned: {
    title: "Conversation unassigned",
    group: "conversation",
    webhookEvent: "conversation_unassigned",
    summary:
      "A conversation's assignee (member or inbox team) is removed and nobody is assigned.",
    details: [
      "No other field.",
      'Example: `{"type":"conversationUnassigned"}`',
    ],
  },
  conversationTransferredToHuman: {
    title: "Conversation transferred to human",
    group: "conversation",
    webhookEvent: "conversation_transferred_to_human",
    summary:
      "The bot is paused in a conversation so a person takes over, e.g. a team member pauses the bot or a flow step / AI agent hands the conversation off.",
    details: [
      "No other field.",
      'Example: `{"type":"conversationTransferredToHuman"}`',
    ],
  },
  conversationTransferredToBot: {
    title: "Conversation transferred to bot",
    group: "conversation",
    webhookEvent: "conversation_transferred_to_bot",
    summary:
      "The bot is turned back on in a conversation that was handed to a person.",
    details: [
      "No other field.",
      'Example: `{"type":"conversationTransferredToBot"}`',
    ],
  },
  archived: {
    title: "Conversation archived",
    group: "conversation",
    webhookEvent: "conversation_archived",
    summary: "A conversation is archived (closed) in the inbox.",
    details: ["No other field.", 'Example: `{"type":"archived"}`'],
  },
  followUp: {
    title: "Conversation marked for follow-up",
    group: "conversation",
    webhookEvent: "marked_as_follow_up",
    summary: "A team member marks a conversation for follow-up.",
    details: ["No other field.", 'Example: `{"type":"followUp"}`'],
  },
  subscribedToSequence: {
    title: "Subscribed to sequence",
    group: "sequence",
    webhookEvent: "subscribed_to_sequence",
    summary: "A contact is added to a sequence (drip campaign).",
    details: [
      "`sourceId` (required): sequence id from `sequences.list`.",
      'Example: `{"type":"subscribedToSequence","sourceId":"123"}`',
    ],
  },
  unsubscribedFromSequence: {
    title: "Unsubscribed from sequence",
    group: "sequence",
    webhookEvent: "unsubscribed_from_sequence",
    summary: "A contact is removed from a sequence (drip campaign).",
    details: [
      "`sourceId` (required): sequence id from `sequences.list`.",
      'Example: `{"type":"unsubscribedFromSequence","sourceId":"123"}`',
    ],
  },
  contactReferredANewContact: {
    title: "New contact came from a ref link",
    group: "referral",
    webhookEvent: "contact_referred_a_new_contact",
    summary:
      "A new contact starts chatting through a ref link (a tracking link with a `ref` name). The payload carries the ref name.",
    details: [
      "No other field.",
      'Example: `{"type":"contactReferredANewContact"}`',
    ],
  },
  contactReferredExistingContact: {
    title: "Existing contact opened a ref link",
    group: "referral",
    webhookEvent: "contact_referred_existing_contact",
    summary:
      "A contact who already exists opens a ref link (a tracking link with a `ref` name). The payload carries the ref name.",
    details: [
      "No other field.",
      'Example: `{"type":"contactReferredExistingContact"}`',
    ],
  },
  contactCommentedOnPost: {
    title: "Contact commented on a post",
    group: "postComment",
    webhookEvent: "contact_commented_on_post",
    summary:
      "Every comment a contact leaves on a Messenger, Instagram, Threads or TikTok post.",
    details: POST_COMMENT_DETAILS("contactCommentedOnPost"),
  },
  contactFirstCommentedOnPost: {
    title: "Contact commented on a post for the first time",
    group: "postComment",
    webhookEvent: "contact_first_commented_on_post",
    summary:
      "Only the first comment of a contact on a given post (later comments on the same post do not fire).",
    details: POST_COMMENT_DETAILS("contactFirstCommentedOnPost"),
  },
  incomingCall: {
    title: "Incoming call",
    group: "call",
    webhookEvent: "incoming_call",
    summary: "A contact starts a WhatsApp call to your number.",
    details: ["No other field.", 'Example: `{"type":"incomingCall"}`'],
  },
  missedAudioCall: {
    title: "Missed audio call",
    group: "call",
    webhookEvent: "missed_audio_call",
    summary: "A WhatsApp call from a contact is not answered.",
    details: ["No other field.", 'Example: `{"type":"missedAudioCall"}`'],
  },
  callEnded: {
    title: "Call ended",
    group: "call",
    webhookEvent: "call_ended",
    summary: "A WhatsApp call ends.",
    details: ["No other field.", 'Example: `{"type":"callEnded"}`'],
  },
  callRecorded: {
    title: "Call recorded",
    group: "call",
    webhookEvent: "call_recorded",
    summary: "The recording of a WhatsApp call is ready.",
    details: ["No other field.", 'Example: `{"type":"callRecorded"}`'],
  },
  callTranscribed: {
    title: "Call transcribed",
    group: "call",
    webhookEvent: "call_transcribed",
    summary: "The transcript of a recorded WhatsApp call is ready.",
    details: ["No other field.", 'Example: `{"type":"callTranscribed"}`'],
  },
  shoppingCartSent: {
    title: "Contact sent shopping cart",
    group: "store",
    webhookEvent: "shopping_cart_sent",
    summary:
      "A contact sends a cart from the channel's own catalog (e.g. a WhatsApp catalog cart). It does not create an order by itself.",
    details: OPTIONAL_PRODUCT_DETAILS(
      "shoppingCartSent",
      "only carts that contain this product",
    ),
  },
  userAskedAboutProduct: {
    title: "Contact asked about product",
    group: "store",
    webhookEvent: "user_asked_about_product",
    summary:
      "A contact messages you about a product from the channel's catalog (e.g. WhatsApp's \"Message business\" button on a product).",
    details: OPTIONAL_PRODUCT_DETAILS(
      "userAskedAboutProduct",
      "only questions about this product",
    ),
  },
  productAddedToCart: {
    title: "Product added to cart",
    group: "store",
    webhookEvent: "product_added_to_cart",
    summary: "A contact adds a product to their web shop cart.",
    details: OPTIONAL_PRODUCT_DETAILS(
      "productAddedToCart",
      "only when this product is added",
    ),
  },
  productRemovedFromCart: {
    title: "Product removed from cart",
    group: "store",
    webhookEvent: "product_removed_from_cart",
    summary: "A contact removes a product from their web shop cart.",
    details: OPTIONAL_PRODUCT_DETAILS(
      "productRemovedFromCart",
      "only when this product is removed",
    ),
  },
  categoryAddedToCart: {
    title: "Category added to cart",
    group: "store",
    webhookEvent: "category_added_to_cart",
    summary:
      "A contact adds a product that has a category to their web shop cart (fires together with `productAddedToCart`).",
    details: [
      "`sourceId` (optional): category id from `productCategories.list`; a product of the category or of one of its sub-categories matches. Omit or null for any category.",
      'Example: `{"type":"categoryAddedToCart","sourceId":"123"}`',
    ],
  },
  productOrdered: {
    title: "Product ordered",
    group: "store",
    webhookEvent: "product_ordered",
    summary:
      "An order is placed, once per order (an online-payment order once it is paid).",
    details: OPTIONAL_PRODUCT_DETAILS(
      "productOrdered",
      "only orders that contain this product (any of the order's products)",
    ),
  },
  cartAbandoned: {
    title: "Cart abandoned",
    group: "store",
    webhookEvent: "cart_abandoned",
    summary:
      "A web shop cart with items is left untouched longer than the store's abandoned-cart delay (store settings; off when not set). Fires once per abandonment, again after the contact changes the cart.",
    details: ["No other field.", 'Example: `{"type":"cartAbandoned"}`'],
  },
  newOrder: {
    title: "New order",
    group: "store",
    webhookEvent: "new_order",
    summary:
      "An order is placed (web shop, app or API). An online-payment order fires once it is paid.",
    details: ["No other field.", 'Example: `{"type":"newOrder"}`'],
  },
  channelOrderCreated: {
    title: "New order from Meta Business Suite",
    group: "store",
    webhookEvent: "channel_order_created",
    summary:
      "A Page creates an order for a contact in its own Meta Business Suite inbox (today only Messenger). Not a web shop order.",
    details: ["No other field.", 'Example: `{"type":"channelOrderCreated"}`'],
  },
  orderAccepted: {
    title: "Order accepted",
    group: "store",
    webhookEvent: "order_accepted",
    summary: "An order's status becomes accepted. Fires once per order.",
    details: ["No other field.", 'Example: `{"type":"orderAccepted"}`'],
  },
  orderShipped: {
    title: "Order shipped",
    group: "store",
    webhookEvent: "order_shipped",
    summary: "An order's status becomes shipped. Fires once per order.",
    details: ["No other field.", 'Example: `{"type":"orderShipped"}`'],
  },
  orderConcluded: {
    title: "Order concluded",
    group: "store",
    webhookEvent: "order_concluded",
    summary:
      "An order's status becomes concluded (delivered, done). Fires once per order.",
    details: ["No other field.", 'Example: `{"type":"orderConcluded"}`'],
  },
  orderCancelled: {
    title: "Order cancelled",
    group: "store",
    webhookEvent: "order_cancelled",
    summary: "An order's status becomes cancelled. Fires once per order.",
    details: ["No other field.", 'Example: `{"type":"orderCancelled"}`'],
  },
  orderPaid: {
    title: "Order paid",
    group: "store",
    webhookEvent: "order_paid",
    summary: "An order is marked paid, e.g. its online payment succeeds.",
    details: ["No other field.", 'Example: `{"type":"orderPaid"}`'],
  },
  orderRefunded: {
    title: "Order refunded",
    group: "store",
    webhookEvent: "order_refunded",
    summary:
      "An order's payment is refunded, including a cancel that refunds the payment.",
    details: ["No other field.", 'Example: `{"type":"orderRefunded"}`'],
  },
  pipelineItemCreated: {
    title: "Pipeline item created",
    group: "pipeline",
    webhookEvent: "pipeline_item_created",
    summary: "A new item (deal) is added to a pipeline for a contact.",
    details: PIPELINE_DETAILS("pipelineItemCreated"),
  },
  pipelineItemMovedToStage: {
    title: "Pipeline item moved to stage",
    group: "pipeline",
    webhookEvent: "pipeline_item_moved_to_stage",
    summary: "A pipeline item (deal) moves to another stage.",
    details: [
      "`sourceId` (optional): pipeline id from `pipelines.list`; omit or null for any pipeline.",
      "`value.stageId` (optional): destination stage id from `pipelines.get`; omit or null for a move into any stage.",
      'Example: `{"type":"pipelineItemMovedToStage","sourceId":"12","value":{"stageId":"34"}}`',
    ],
  },
  pipelineItemValueChanged: {
    title: "Pipeline item value changed",
    group: "pipeline",
    webhookEvent: "pipeline_item_value_changed",
    summary: "A pipeline item's (deal's) value amount changes.",
    details: PIPELINE_DETAILS("pipelineItemValueChanged"),
  },
  pipelineItemStatusChanged: {
    title: "Pipeline item status changed",
    group: "pipeline",
    webhookEvent: "pipeline_item_status_changed",
    summary: "A pipeline item's (deal's) status changes, e.g. to won or lost.",
    details: PIPELINE_DETAILS("pipelineItemStatusChanged"),
  },
  pipelineItemPriorityChanged: {
    title: "Pipeline item priority changed",
    group: "pipeline",
    webhookEvent: "pipeline_item_priority_changed",
    summary: "A pipeline item's (deal's) priority changes.",
    details: PIPELINE_DETAILS("pipelineItemPriorityChanged"),
  },
} as const satisfies Record<SharedTriggerEventType, ConditionDoc>

/** The trigger-only lead condition: listed with the trigger's conditions, never a webhook's. */
export const leadReceivedConditionDoc = {
  title: "Lead received",
  group: "leads",
  summary:
    "A lead from an ad arrives, or a conversation is made into a lead, for a contact (leads without a contact never fire).",
  details: [
    "`value.network`, `value.formId`, `value.adAccountId` (each optional, null for any): only leads of that network (`meta`; `none` for a conversation lead), lead form or ad account. A lead whose ad's account is not known yet never matches an ad account.",
    'Example: `{"type":"leadReceived","value":{"network":"meta","formId":"123"}}`',
  ],
} as const satisfies ConditionDoc

/** Every condition a trigger accepts, in the docs table's order. */
export const triggerOnlyConditionDocs = {
  ...triggerConditionDocs,
  leadReceived: leadReceivedConditionDoc,
} as const satisfies Record<TriggerEventType, ConditionDoc>

export const adsAttentionConditionDoc = {
  title: "Ads attention: opened, resolved",
  group: "ads",
  summary:
    "Sends problems on the workspace's ad accounts, campaigns, ad sets and ads as they open and resolve (items of `ads.listAttention`). At most one per webhook.",
  details: [
    {
      text: "`value.events`: one or more, no repeats:",
      items: [
        "`opened` → `attention_opened`: a problem started (for example a rejected ad or an ad account that needs a reconnect).",
        "`resolved` → `attention_resolved`: that problem was fixed.",
      ],
    },
    "`value.networkScope` / `networks`, `accountScope` / `accounts`, `kindScope` / `kinds`: `all` (empty list, also covers values added later) or `selected` (at least one, unique).",
    "During a storm (more than 20 openings per ad account in 5 minutes) the rest arrive as one `attention_summary`; list its items with `webhooks.listAttentionSummaryEvents`.",
  ],
} as const satisfies ConditionDoc

export const messagesConditionDoc = {
  title: "Messages: received, sent, read, failed",
  group: "messages",
  summary:
    "Sends message events of direct conversations (not comments, reviews or reactions). At most one per webhook.",
  details: [
    {
      text: "`value.events`: one or more, no repeats. Each one sends its own delivery:",
      items: [
        "`received` → `message_received`: a contact sent a message.",
        "`sent` → `message_sent`: the channel accepted a message to a contact (from a flow, a team member or the API).",
        "`read` → `message_read`: the channel reported that the contact read an outgoing message.",
        "`failed` → `message_failed`: an outgoing message failed for good.",
      ],
    },
    {
      text: "`value.inboxScope`: which inboxes:",
      items: [
        "`all`: every inbox, including inboxes connected later. `value.inboxIds` must be `[]`.",
        "`selected`: only the inboxes in `value.inboxIds` (1 to 500 ids from `inboxes.list`). Inboxes connected later are not included.",
      ],
    },
    'Example, messages a contact sends in any inbox: `{"type":"messages","value":{"events":["received"],"inboxScope":"all","inboxIds":[]}}`',
    'Example, sent and failed messages of two inboxes: `{"type":"messages","value":{"events":["sent","failed"],"inboxScope":"selected","inboxIds":["111","222"]}}`',
  ],
} as const satisfies ConditionDoc

export const CONDITION_ID_DESCRIPTION =
  "Existing condition id (numeric string) returned by `triggers.get` or `webhooks.get`, to keep that condition; omit for a new condition."

/** Names a condition schema in the API docs: the docs page lists `conditions` items by this title. */
export const withConditionDocs = <T extends z.ZodType>(
  schema: T,
  type: string,
  doc: ConditionDoc,
): T =>
  schema.meta({
    title: `${doc.title} (${type})`,
    description: [doc.summary, ...formatDetails(doc, "")].join("\n"),
  })

const formatDetails = (doc: ConditionDoc, indent: string): string[] =>
  (doc.details ?? []).flatMap((detail) =>
    typeof detail === "string"
      ? [`${indent}- ${detail}`]
      : [
          `${indent}- ${detail.text}`,
          ...detail.items.map((item) => `${indent}  - ${item}`),
        ],
  )

/**
 * The `conditions` array description: every accepted `type`, grouped, each
 * with its one-line summary. Built from the docs table so it never drifts.
 */
export const describeConditionTypes = (
  intro: string,
  docs: Record<string, ConditionDoc>,
  options: { webhookEvents?: boolean } = {},
): string => {
  const sections = Object.entries(conditionGroups).flatMap(
    ([group, heading]) => {
      const lines = Object.entries(docs)
        .filter(([, doc]) => doc.group === group)
        .flatMap(([type, doc]) => [
          `- \`${type}\`: ${doc.summary}`,
          ...(options.webhookEvents && doc.webhookEvent
            ? [`  - Webhook delivery \`event\`: \`${doc.webhookEvent}\`.`]
            : []),
          ...formatDetails(doc, "  "),
        ])
      const note = conditionGroupNotes[group as ConditionGroup]
      return lines.length > 0
        ? [[`**${heading}**`, ...(note ? [note] : []), ...lines].join("\n")]
        : []
    },
  )
  return [
    intro,
    "Pick the item by its `type`; each type lists only the fields it needs.",
    ...sections,
  ].join("\n\n")
}
