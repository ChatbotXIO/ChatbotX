import {
  contactInboxService,
  contactService,
  conversationService,
  integrationWebchatService,
  messageService,
  orderService,
  productService,
} from "@chatbotx.io/business"
import { db } from "@chatbotx.io/database/client"
import { channelPostSyncRepository } from "@chatbotx.io/database/repositories"
import {
  GOOGLE_INVISIBLE_BASE_CODE_POINT,
  GOOGLE_INVISIBLE_CHAR_SET,
} from "@chatbotx.io/utils/google-click"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { comment, conversationIdOf } from "./support/inbox-filters-comments"
import {
  armSend,
  buildMessengerWorld,
  type Customer,
  conversationOf,
  customerSays,
  type InboxFiltersWorld,
  inboxActions,
  type ListFilters,
  listIds,
  membershipIds,
  newCustomer,
  pageReplies,
  sendPrivateReply,
} from "./support/inbox-filters-world"
import { outboundHttp } from "./support/outbound-http"
import { newThumbUrl } from "./support/post-channel-cases"
import { messengerCase } from "./support/post-channel-cases-meta"
import {
  assertThrowawayDatabase,
  closeDatabase,
  hasThrowawayDatabase,
} from "./support/real-database"
import {
  numericId,
  seedAgent,
  seedWebchatChannel,
  seedWhatsappChannel,
} from "./support/seed"
import { deliver as deliverWhatsappBody } from "./support/whatsapp-routing"

/**
 * Where customers came from: ads (Messenger referral and WhatsApp CTWA),
 * website visits and orders, then read back through the list filters.
 *
 * Ads and orders: the conversations are created by signed webhooks (Messenger
 * page webhook, WhatsApp Cloud webhook) through the real integration handlers and
 * the worker's real `receiveMessage`.
 *
 * Website: the webchat HTTP route and its guest token / origin checks are NOT
 * exercised (the harness cannot call a Next.js server action). Everything the
 * action does with the visitor's message is the same code: the guest comes from
 * `integrationWebchatService.findOrCreateGuestConversation` (the guest id lands in
 * `Contact.email`, as in production), the message from `messageService.create`,
 * and the page-set / reopen / activity / unblock block is
 * `integrationWebchatService.recordGuestMessage`, the one function the action calls.
 *
 * Orders: placed through `orderService.place` (what `orders.create` calls) and
 * moved with `orderService.transition` (what accept/ship/conclude/cancel call).
 *
 * Story (workspace A; time = arrival order):
 *  who  channel    events                                                       state
 *  ana  messenger  DM "phone +84 912 345 678" carrying ad 7001; page echo reply  answered, phone
 *  ben  messenger  DM plain; later DM carrying ad 7002; order, then accepted     touch 7002, origin none
 *  cy   messenger  DM ad 7001, DM ad 7002; archived                               touch 7001+7002, origin 7001, closed
 *  eli  messenger  DM plain only; ana also comments on a post (feed webhook)      no source
 *  sam  messenger  DM, order accepted then shipped                                shipped
 *  tom  messenger  DM, order accepted, shipped, concluded                         concluded
 *  uma  messenger  DM, order accepted then cancelled                              cancelled
 *  dot  whatsapp   CTWA message ad 7003; a Google click in a later text; order     meta touch+origin 7003, google touch
 *  wes  webchat    message from /pricing?utm_campaign=spring&utm_source=news     visited pricing, origin pricing
 *  wyn  webchat    message from /pricing, then from /cart?ref=friend              visited both, origin pricing only
 */

type Story = {
  A: InboxFiltersWorld
  B: InboxFiltersWorld
  byName: Record<string, string>
  anaCommentConversation: string
  postId: string
}
let story: Story

const messengerReferral = (adId: string) => ({
  ads_context_data: { ad_title: `Ad ${adId}` },
  ad_id: adId,
  source: "ADS",
  type: "OPEN_THREAD",
})

/** A WhatsApp text through the real webhook handler and `receiveMessage` (shared signing helper). */
const deliverWhatsapp = async (
  phoneNumberId: string,
  waId: string,
  text: string,
  referral?: Record<string, unknown>,
) => {
  await deliverWhatsappBody({
    entry: [
      {
        changes: [
          {
            field: "messages",
            value: {
              contacts: [{ profile: { name: "Dot Dunn" }, wa_id: waId }],
              messages: [
                {
                  from: waId,
                  id: `wamid.${numericId()}`,
                  text: { body: text },
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: "text",
                  ...(referral ? { referral } : {}),
                },
              ],
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "15550001111",
                phone_number_id: phoneNumberId,
              },
            },
          },
        ],
        id: `waba-${phoneNumberId}`,
      },
    ],
    object: "whatsapp_business_account",
  })
}

/** Google's Click-to-Message payload: JSON hidden in invisible characters of the starter text. */
const googleClickText = (gclid: string, visible: string): string =>
  `${visible} ${[...JSON.stringify({ gclid })]
    .map((char) =>
      String.fromCodePoint(
        GOOGLE_INVISIBLE_BASE_CODE_POINT +
          GOOGLE_INVISIBLE_CHAR_SET.indexOf(char),
      ),
    )
    .join("")}`

type WebchatSite = { inboxId: string; ownerId: string; workspaceId: string }

/**
 * One visitor message on the widget, in the order `create-webchat-message.action.ts`
 * runs it: find or create the guest (`findLatestBySource` / `findOrCreateGuestConversation`,
 * `conversationService.findOrCreate`, `contactService.findById`), store the message
 * (`messageService.create`), then `integrationWebchatService.recordGuestMessage` (the
 * business function the action itself calls).
 */
const webchatVisit = async (
  site: WebchatSite,
  guestConversationId: string,
  parentUrl: string,
  text: string,
) => {
  const known = await contactInboxService.findLatestBySource({
    inboxId: site.inboxId,
    sourceId: guestConversationId,
    workspaceId: site.workspaceId,
  })
  const created = known
    ? null
    : await integrationWebchatService.findOrCreateGuestConversation({
        guestConversationId,
        integration: { inboxId: site.inboxId },
        parentUrl,
        workspace: { ownerId: site.ownerId },
        workspaceId: site.workspaceId,
      })
  const contactInbox = known ?? created?.contactInbox
  if (!contactInbox) {
    throw new Error("guest was not created")
  }
  const conversation =
    created?.conversation ??
    (await conversationService.findOrCreate({
      contactId: contactInbox.contactId,
      sourceId: null,
      workspaceId: site.workspaceId,
    }))
  const contact =
    created?.contact ??
    (await contactService.findById({
      id: contactInbox.contactId,
      workspaceId: site.workspaceId,
    }))
  if (!contact) {
    throw new Error("guest contact missing")
  }
  const now = new Date()
  const message = {
    ...(await messageService.create({
      contactInboxId: contactInbox.id,
      contentType: "text",
      conversationId: conversation.id,
      createdAt: now,
      messageType: "incoming",
      senderId: conversation.contactId,
      senderType: "contact",
      text,
      workspaceId: conversation.workspaceId,
    })),
    attachments: [],
  }
  await integrationWebchatService.recordGuestMessage({
    contact,
    contactInbox,
    conversation,
    guestWebTouches: created?.webTouches,
    message,
    now,
    parentUrl,
    storageUrl: "https://storage.example.test",
  })
  return conversation.id
}

const buildStory = async (): Promise<Story> => {
  const A = await buildMessengerWorld()
  const B = await buildMessengerWorld()
  const act = inboxActions(A)
  armSend([A.pageId, B.pageId])
  const phoneNumberId = numericId()
  await seedWhatsappChannel(A.workspaceId, phoneNumberId)
  const web = await seedWebchatChannel(A.workspaceId)
  const customers: Record<string, Customer> = {}
  for (const name of ["ana", "ben", "cy", "eli", "sam", "tom", "uma"]) {
    customers[name] = newCustomer(
      `${name[0]?.toUpperCase()}${name.slice(1)} Ad`,
    )
  }
  const c = (n: string) => customers[n] as Customer

  await customerSays(
    A,
    c("ana"),
    new Date(),
    "Hi, my phone is +84 912 345 678",
    { referral: messengerReferral("7001") },
  )
  await pageReplies(A, c("ana"), new Date(), "Welcome ana")
  await customerSays(A, c("ben"), new Date(), "Hello")
  await customerSays(A, c("ben"), new Date(), "Is the offer still on?", {
    referral: messengerReferral("7002"),
  })
  await customerSays(A, c("cy"), new Date(), "Interested", {
    referral: messengerReferral("7001"),
  })
  await customerSays(A, c("cy"), new Date(), "And this one?", {
    referral: messengerReferral("7002"),
  })
  await act.archive(c("cy"))
  await customerSays(A, c("eli"), new Date(), "Just browsing")

  for (const name of ["sam", "tom", "uma"]) {
    await customerSays(A, c(name), new Date(), "I want to buy")
  }

  // A real wa_id is at most 15 digits (E.164).
  const waId = `84${numericId().slice(-9)}`
  await deliverWhatsapp(phoneNumberId, waId, "Hi from the ad", {
    body: "Offer body",
    ctwa_clid: "click-9",
    headline: "Offer",
    source_id: "7003",
    source_type: "ad",
    source_url: "https://fb.me/offer",
  })
  // The same customer later arrives through a Google Click-to-Message ad.
  await deliverWhatsapp(
    phoneNumberId,
    waId,
    googleClickText("EAIaIQobChMIgclid_e2e_0123456789", "Hello again"),
  )

  // ana also comments on a post: a comment thread of the same contact.
  await channelPostSyncRepository.ensureRows({
    inboxes: [{ channel: "messenger", id: A.inboxId }],
    now: new Date(),
    workspaceId: A.workspaceId,
  })
  outboundHttp.onHost(
    "PUT",
    new URL(process.env.S3_ENDPOINT ?? "https://s3.invalid").host,
    () => new Response(null, { headers: { ETag: '"e2e"' }, status: 200 }),
  )
  const post = {
    externalId: messengerCase.newPostId(A.pageId),
    thumbUrl: newThumbUrl(),
  }
  const postWorld = {
    accountId: A.pageId,
    inboxId: A.inboxId,
    postId: post.externalId,
    thumbUrl: post.thumbUrl,
    workspaceId: A.workspaceId,
  }
  outboundHttp.on("GET", messengerCase.detailUrl(postWorld), (request) =>
    messengerCase.ok(postWorld, request),
  )
  await comment(A, post, "none", c("ana"), "Nice ad!")
  const anaCommentConversation = await conversationIdOf(
    A,
    c("ana"),
    post.externalId,
  )
  const grace = await seedAgent(A.workspaceId, "Grace")
  await sendPrivateReply(
    A,
    c("ana"),
    anaCommentConversation,
    grace.id,
    "Thanks ana",
  )
  const postRow = await db.query.channelPostModel.findFirst({
    where: { externalPostId: post.externalId, workspaceId: A.workspaceId },
  })

  // Webchat visitors: the real guest creation, then the action's message sequence.
  const site = {
    inboxId: web.inboxId,
    ownerId: A.ownerId,
    workspaceId: A.workspaceId,
  }
  const guests = { wes: `guest-${numericId()}`, wyn: `guest-${numericId()}` }
  const visitorConversation: Record<string, string> = {}
  visitorConversation.wes = await webchatVisit(
    site,
    guests.wes,
    "https://shop.example.com/pricing?utm_campaign=spring&utm_source=news",
    "Price?",
  )
  visitorConversation.wyn = await webchatVisit(
    site,
    guests.wyn,
    "https://shop.example.com/pricing",
    "Hi",
  )
  await webchatVisit(
    site,
    guests.wyn,
    "https://shop.example.com/cart?ref=friend",
    "Cart question",
  )

  // Orders: one customer per status, so no test has to move an order.
  const product = await productService.create({
    data: { name: "Widget", price: 10, workspaceId: A.workspaceId },
  })
  const dotContact = await db.query.contactInboxModel.findFirst({
    where: {
      inboxId:
        (
          await db.query.integrationWhatsappModel.findFirst({
            where: { workspaceId: A.workspaceId },
          })
        )?.inboxId ?? "",
      sourceId: waId,
    },
  })
  const place = async (contactId: string) =>
    await orderService.place({
      actor: { type: "apiToken" },
      contact: { contactId },
      items: [{ productId: product.id, quantity: 1 }],
      source: "api",
      workspaceId: A.workspaceId,
    })
  const move = async (
    orderId: string,
    to: "accepted" | "shipped" | "concluded" | "cancelled",
  ) =>
    await orderService.transition({
      actor: { type: "apiToken" },
      orderId,
      to,
      workspaceId: A.workspaceId,
    })
  const orderOf: Record<string, string> = {}
  const contactOf = async (name: string) =>
    (await conversationOf(A, c(name))).contactId
  orderOf.ana = (await place(await contactOf("ana"))).id
  orderOf.ben = (await place(await contactOf("ben"))).id
  await move(orderOf.ben, "accepted")
  orderOf.dot = (await place(dotContact?.contactId ?? "")).id
  orderOf.sam = (await place(await contactOf("sam"))).id
  await move(orderOf.sam, "accepted")
  await move(orderOf.sam, "shipped")
  orderOf.tom = (await place(await contactOf("tom"))).id
  await move(orderOf.tom, "accepted")
  await move(orderOf.tom, "shipped")
  await move(orderOf.tom, "concluded")
  orderOf.uma = (await place(await contactOf("uma"))).id
  await move(orderOf.uma, "accepted")
  await move(orderOf.uma, "cancelled")

  // Workspace B: the same ad id and page from look-alike customers.
  await customerSays(
    B,
    newCustomer("Ana Ad"),
    new Date(),
    "Hi, my phone is +84 912 345 678",
    { referral: messengerReferral("7001") },
  )

  const byName: Record<string, string> = {}
  for (const name of Object.keys(customers)) {
    byName[name] = (await conversationOf(A, c(name))).id
  }
  const dotConversation = await db.query.conversationModel.findFirst({
    where: {
      contactId: dotContact?.contactId ?? "",
      workspaceId: A.workspaceId,
    },
  })
  byName.dot = dotConversation?.id ?? ""
  byName.wes = visitorConversation.wes ?? ""
  byName.wyn = visitorConversation.wyn ?? ""
  return {
    A,
    B,
    anaCommentConversation,
    byName,
    postId: postRow?.id ?? "",
  }
}

const nameOf = (id: string): string => {
  if (id === story.anaCommentConversation) {
    return "ana@post"
  }
  const found = Object.entries(story.byName).find(([, value]) => value === id)
  if (!found) {
    throw new Error(`unknown conversation ${id}`)
  }
  return found[0]
}
/** Direct conversations by default: ana also has a comment thread, which only the tests that ask for it list. */
const readSet = async (filters: ListFilters = {}) =>
  (await listIds(story.A, { kind: "direct", resolution: "all", ...filters }))
    .map(nameOf)
    .sort()
const set = (...n: string[]) => n.sort()

describe.skipIf(!hasThrowawayDatabase())(
  "inbox filters over ads, website visits and orders",
  () => {
    beforeAll(async () => {
      await assertThrowawayDatabase()
      outboundHttp.start()
      outboundHttp.reset()
      story = await buildStory()
    }, 180_000)
    afterAll(async () => {
      expect(outboundHttp.unexpected()).toEqual([])
      outboundHttp.stop()
      await closeDatabase()
    })

    test("adIds touch: any ad the customer came across", async () => {
      expect(await readSet({ adIds: ["7001"] })).toEqual(set("ana", "cy"))
      expect(await readSet({ adIds: ["7002"] })).toEqual(set("ben", "cy"))
      expect(await readSet({ adIds: ["7003"] })).toEqual(["dot"])
      expect(await readSet({ adIds: ["999"] })).toEqual([])
    })

    test("adMatch any / all with two ads", async () => {
      expect(
        await readSet({ adIds: ["7001", "7002"], adMatch: "any" }),
      ).toEqual(set("ana", "ben", "cy"))
      expect(
        await readSet({ adIds: ["7001", "7002"], adMatch: "all" }),
      ).toEqual(["cy"])
    })

    test("adRelation origin: only where the customer FIRST came from (ben's first message had no ad)", async () => {
      expect(await readSet({ adIds: ["7001"], adRelation: "origin" })).toEqual(
        set("ana", "cy"),
      )
      expect(await readSet({ adIds: ["7002"], adRelation: "origin" })).toEqual(
        [],
      )
      expect(await readSet({ adIds: ["7003"], adRelation: "origin" })).toEqual([
        "dot",
      ])
    })

    test("adProviders: meta lists every Meta ad customer on both channels; google lists dot, who also arrived with a Google click", async () => {
      expect(await readSet({ adProviders: ["meta"] })).toEqual(
        set("ana", "ben", "cy", "dot"),
      )
      expect(
        await readSet({ adProviders: ["meta"], adRelation: "origin" }),
      ).toEqual(set("ana", "cy", "dot"))
      expect(await readSet({ adProviders: ["google"] })).toEqual(["dot"])
    })

    test("website: pages and parameters, any / all, touch / origin", async () => {
      const pricing = "https://shop.example.com/pricing"
      const cart = "https://shop.example.com/cart"
      expect(await readSet({ websiteUrls: [pricing] })).toEqual(
        set("wes", "wyn"),
      )
      expect(await readSet({ websiteUrls: [cart] })).toEqual(["wyn"])
      expect(await readSet({ websiteParams: ["utm_campaign=spring"] })).toEqual(
        ["wes"],
      )
      expect(await readSet({ websiteParams: ["ref=friend"] })).toEqual(["wyn"])
      expect(
        await readSet({
          websiteUrls: [pricing],
          websiteParams: ["ref=friend"],
          websiteMatch: "any",
        }),
      ).toEqual(set("wes", "wyn"))
      expect(
        await readSet({
          websiteUrls: [pricing],
          websiteParams: ["ref=friend"],
          websiteMatch: "all",
        }),
      ).toEqual(["wyn"])
      expect(
        await readSet({ websiteUrls: [pricing], websiteRelation: "origin" }),
      ).toEqual(set("wes", "wyn"))
      expect(
        await readSet({ websiteUrls: [cart], websiteRelation: "origin" }),
      ).toEqual([])
      expect(
        await readSet({
          websiteParams: ["ref=friend"],
          websiteRelation: "origin",
        }),
      ).toEqual([])
      expect(
        await readSet({ websiteUrls: ["https://shop.example.com/never"] }),
      ).toEqual([])
    })

    test("orders: hasOrder and every status, set by orderService.place and orderService.transition", async () => {
      expect(await readSet({ hasOrder: true })).toEqual(
        set("ana", "ben", "dot", "sam", "tom", "uma"),
      )
      expect(await readSet({ hasOrder: false })).toEqual(
        set("cy", "eli", "wes", "wyn"),
      )
      expect(await readSet({ orderStatuses: ["pending"] })).toEqual(
        set("ana", "dot"),
      )
      expect(await readSet({ orderStatuses: ["accepted"] })).toEqual(["ben"])
      expect(await readSet({ orderStatuses: ["shipped"] })).toEqual(["sam"])
      expect(await readSet({ orderStatuses: ["concluded"] })).toEqual(["tom"])
      expect(await readSet({ orderStatuses: ["cancelled"] })).toEqual(["uma"])
      expect(
        await readSet({ orderStatuses: ["shipped", "concluded"] }),
      ).toEqual(set("sam", "tom"))
      // Excluding a status still lists customers with no order at all.
      expect(await readSet({ excludeOrderStatuses: ["pending"] })).toEqual(
        set("ben", "cy", "eli", "sam", "tom", "uma", "wes", "wyn"),
      )
      expect(
        await readSet({ excludeOrderStatuses: ["cancelled", "concluded"] }),
      ).toEqual(set("ana", "ben", "cy", "dot", "eli", "sam", "wes", "wyn"))
    })

    test("source filters list only the direct conversation of a contact that also has a comment thread (ana)", async () => {
      const all = async (filters: ListFilters) =>
        (await listIds(story.A, { resolution: "all", ...filters }))
          .map(nameOf)
          .sort()
      expect(await all({ adIds: ["7001"] })).toEqual(set("ana", "cy"))
      expect(await all({ adProviders: ["meta"] })).not.toContain("ana@post")
      expect(
        await all({
          postIds: [story.postId],
          postSourceMode: "privateReplyDm",
        }),
      ).toEqual(["ana"])
      // The comment thread is reachable only through the comment filters.
      expect(await all({ kind: "comment" })).toEqual(["ana@post"])
      expect(
        await all({ postIds: [story.postId], postSourceMode: "commentThread" }),
      ).toEqual(["ana@post"])
      expect(await all({ postIds: [story.postId] })).toEqual(["ana@post"])
    })

    test("a webchat guest's id is stored in Contact.email, so hasEmail=true lists the guests", async () => {
      expect(await readSet({ hasEmail: true })).toEqual(set("wes", "wyn"))
    })

    test("combined: ad 7001 + has phone + answered (page replied) + open", async () => {
      expect(
        await readSet({
          adIds: ["7001"],
          hasPhone: true,
          resolution: "open",
          replyState: "unreplied",
        }),
      ).toEqual([])
      expect(
        await readSet({ adIds: ["7001"], hasPhone: true, resolution: "open" }),
      ).toEqual(["ana"])
      expect(await readSet({ adIds: ["7001"], resolution: "closed" })).toEqual([
        "cy",
      ])
    })

    test("combined: meta ads + no phone + created today, with and without the reply state", async () => {
      const from = new Date(Date.now() - 3_600_000)
      const to = new Date(Date.now() + 3_600_000)
      // dot's WhatsApp contact has its wa_id as the phone number (filled when the contact was created), so it is listed under hasPhone=true, not false.
      expect(
        await readSet({
          adProviders: ["meta"],
          dateField: "created",
          from,
          hasPhone: true,
          to,
        }),
      ).toEqual(set("ana", "dot"))
      expect(
        await readSet({
          adProviders: ["meta"],
          dateField: "created",
          from,
          hasPhone: false,
          to,
        }),
      ).toEqual(set("ben", "cy"))
      // Placing an order sends the customer's confirmation, which counts as an answer:
      // ana (page echo + order), ben and dot (order) are answered; only cy waits.
      expect(
        await readSet({
          adProviders: ["meta"],
          dateField: "created",
          from,
          hasPhone: false,
          replyState: "unreplied",
          to,
        }),
      ).toEqual(["cy"])
      expect(
        await readSet({
          adProviders: ["meta"],
          dateField: "created",
          from: new Date(Date.now() - 7_200_000),
          to: new Date(Date.now() - 3_600_000),
        }),
      ).toEqual([])
    })

    test("combined: website + order is empty (no visitor has an order); channel filters narrow ads", async () => {
      expect(
        await readSet({
          hasOrder: true,
          websiteUrls: ["https://shop.example.com/pricing"],
        }),
      ).toEqual([])
      expect(
        await readSet({ adProviders: ["meta"], channel: "whatsapp" }),
      ).toEqual(["dot"])
      expect(
        await readSet({ adProviders: ["meta"], channel: "messenger" }),
      ).toEqual(set("ana", "ben", "cy"))
    })

    test("wiring: listInboxMembership and listInboxPage use the same predicate for source and order filters", async () => {
      const all = Object.values(story.byName)
      for (const filters of [
        { adIds: ["7001"] },
        { adProviders: ["meta"] },
        { websiteUrls: ["https://shop.example.com/pricing"] },
        { hasOrder: true },
      ] as ListFilters[]) {
        const listed = (
          await listIds(story.A, { resolution: "all", ...filters })
        ).sort()
        expect(
          (
            await membershipIds(story.A, { resolution: "all", ...filters }, all)
          ).sort(),
        ).toEqual(listed)
      }
    })

    test("workspace B's look-alike ad customer never shows in A", async () => {
      expect(await listIds(story.B, { adIds: ["7001"] })).toHaveLength(1)
      expect(
        (await listIds(story.B, { resolution: "all" })).some((id) =>
          Object.values(story.byName).includes(id),
        ),
      ).toBe(false)
    })

    test("adProviders google: origin is where the customer FIRST came from (dot's first message was a Meta ad); meta+google all", async () => {
      expect(
        await readSet({ adProviders: ["google"], adRelation: "origin" }),
      ).toEqual([])
      expect(
        await readSet({ adProviders: ["meta", "google"], adMatch: "all" }),
      ).toEqual(["dot"])
      expect(
        await readSet({ adProviders: ["meta", "google"], adMatch: "any" }),
      ).toEqual(set("ana", "ben", "cy", "dot"))
    })
  },
)
