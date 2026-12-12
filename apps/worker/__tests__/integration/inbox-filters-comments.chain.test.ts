import { db } from "@chatbotx.io/database/client"
import { channelPostSyncRepository } from "@chatbotx.io/database/repositories"
import type { IntegrationJobReceiveComment } from "@chatbotx.io/worker-config"
import { afterAll, beforeAll, describe, expect, test } from "vitest"

import {
  comment,
  conversationIdOf,
  type LiveBehaviour,
  postWorld,
} from "./support/inbox-filters-comments"
import {
  armSend,
  buildMessengerWorld,
  type Customer,
  customerSays,
  type InboxFiltersWorld,
  type ListFilters,
  listIds,
  membershipIds,
  newCustomer,
  sendPrivateReply,
} from "./support/inbox-filters-world"
import { outboundHttp } from "./support/outbound-http"
import { PNG_1X1 } from "./support/post-channel-case-types"
import { newThumbUrl } from "./support/post-channel-cases"
import {
  instagramLoginCase,
  messengerCase,
} from "./support/post-channel-cases-meta"
import {
  assertThrowawayDatabase,
  closeDatabase,
  hasThrowawayDatabase,
} from "./support/real-database"
import {
  numericId,
  seedAgent,
  seedInstagramChannel,
  seedWorkspace,
} from "./support/seed"

/**
 * Comments on Facebook Page posts, end to end: every comment conversation is
 * created ONLY by a signed `feed` webhook through the real Messenger handler
 * and the worker's real `receiveComment` (post lookup, live lookup and
 * commenter profile faked over HTTP with msw). A member's private reply goes
 * through the real `createOutgoing` and the chat worker's `sendMessageToChannel`
 * (Graph `/me/messages` faked). The list is read through `listInboxPage`.
 *
 * Story (workspace A, one Page; "x@P" = the comment conversation of customer x
 * on post P). The live answer is whatever the faked Graph says for the comment:
 *  post  Graph answer for its comments                      stored live state
 *  P1    ordinary (no live timestamp)                        notLive
 *  P2    ordinary                                            notLive
 *  PL    live_broadcast_timestamp + object.live_status LIVE  live
 *  PE    timestamp + LIVE_STOPPED (broadcast has ended)      live ("ended" counts as live)
 *  PU    timestamp, then the live-status read FAILS          unknown (matches neither)
 *
 *  1 amy comments on P1      5 eli comments on PL
 *  2 ben comments on P1      6 fox comments on PE
 *  3 cat comments on P2      7 gil comments on PU
 *  4 dee comments on PL      8 amy comments on P2 (a second thread of the same person)
 *  hana sends a plain DM (a direct conversation: no comment filter may list it)
 *  member Grace marks amy@P1 and dee@PL as orders, and privately replies to amy@P1 and dee@PL.
 */

type PostKey = "P1" | "P2" | "PL" | "PE" | "PU"
const LIVE_OF: Record<PostKey, LiveBehaviour> = {
  P1: "none",
  P2: "none",
  PE: "ended",
  PL: "live",
  PU: "unknown",
}

type Story = {
  A: InboxFiltersWorld
  B: InboxFiltersWorld
  /** comment conversation id by "who@post" */
  comment: Record<string, string>
  /** direct conversation id by customer */
  direct: Record<string, string>
  posts: Record<PostKey, string>
  /** An Instagram-only workspace: comment conversations by "who@post". */
  D: { world: InboxFiltersWorld; comment: Record<string, string> }
}
let story: Story

/**
 * Instagram Login comments through the real Instagram webhook handler: one on the
 * `comments` field and one on `live_comments` (Instagram flags a live comment on
 * the webhook itself). Kept in its own workspace so the Facebook story's sets do
 * not change.
 */
const buildInstagramWorkspace = async () => {
  const { owner, workspace } = await seedWorkspace()
  const igId = numericId()
  const channel = await seedInstagramChannel(workspace.id, igId)
  const world: InboxFiltersWorld = {
    inboxId: channel.inboxId,
    ownerId: owner.id,
    pageId: igId,
    workspaceId: workspace.id,
  }
  await channelPostSyncRepository.ensureRows({
    inboxes: [{ channel: "instagram", id: channel.inboxId }],
    now: new Date(),
    workspaceId: workspace.id,
  })
  const commentConv: Record<string, string> = {}
  for (const [who, post, field] of [
    ["ivo", "IG1", "comments"],
    ["ida", "IG2", "live_comments"],
  ] as const) {
    const customer = newCustomer(`${who} Insta`)
    const caseWorld = {
      accountId: igId,
      inboxId: channel.inboxId,
      postId: instagramLoginCase.newPostId(igId),
      thumbUrl: newThumbUrl(),
      workspaceId: workspace.id,
    }
    const comment = {
      commentId: `17${numericId()}`,
      commenterId: customer.psid,
      text: "Love it",
    }
    outboundHttp.on(
      "GET",
      caseWorld.thumbUrl,
      () =>
        new Response(PNG_1X1, {
          headers: {
            "content-length": String(PNG_1X1.length),
            "content-type": "image/png",
          },
        }),
    )
    outboundHttp.on("GET", instagramLoginCase.detailUrl(caseWorld), (request) =>
      instagramLoginCase.ok(caseWorld, request),
    )
    instagramLoginCase.incidental(caseWorld, comment)
    const queued = await instagramLoginCase.deliver(caseWorld, comment, {
      field,
    })
    const { receiveComment } = await import(
      "../../src/integration/handlers/received-message"
    )
    expect(queued).toHaveLength(1)
    await receiveComment(queued[0] as IntegrationJobReceiveComment["data"])
    commentConv[`${who}@${post}`] = await conversationIdOf(
      world,
      customer,
      caseWorld.postId,
    )
  }
  return { comment: commentConv, world }
}

const buildStory = async (): Promise<Story> => {
  outboundHttp.onHost(
    "PUT",
    new URL(process.env.S3_ENDPOINT ?? "https://s3.invalid").host,
    () => new Response(null, { headers: { ETag: '"e2e"' }, status: 200 }),
  )
  const A = await buildMessengerWorld()
  const B = await buildMessengerWorld()
  armSend([A.pageId, B.pageId])
  const grace = await seedAgent(A.workspaceId, "Grace")
  for (const world of [A, B]) {
    await channelPostSyncRepository.ensureRows({
      inboxes: [{ channel: "messenger", id: world.inboxId }],
      now: new Date(),
      workspaceId: world.workspaceId,
    })
  }
  const posts = {} as Record<PostKey, { externalId: string; thumbUrl: string }>
  for (const key of ["P1", "P2", "PL", "PE", "PU"] as PostKey[]) {
    const externalId = messengerCase.newPostId(A.pageId)
    const thumbUrl = newThumbUrl()
    posts[key] = { externalId, thumbUrl }
    outboundHttp.on(
      "GET",
      messengerCase.detailUrl(postWorld(A, externalId, thumbUrl)),
      (request) =>
        messengerCase.ok(postWorld(A, externalId, thumbUrl), request),
    )
  }
  const customers: Record<string, Customer> = {}
  for (const name of [
    "amy",
    "ben",
    "cat",
    "dee",
    "eli",
    "fox",
    "gil",
    "hana",
  ]) {
    customers[name] = newCustomer(
      `${name[0]?.toUpperCase()}${name.slice(1)} Tester`,
    )
  }
  const c = (name: string) => customers[name] as Customer
  const say = async (who: string, post: PostKey, text: string) => {
    await comment(A, posts[post], LIVE_OF[post], c(who), text)
  }

  await say("amy", "P1", "Great post!")
  await say("ben", "P1", "Price?")
  await say("cat", "P2", "I want one")
  await say("dee", "PL", "Hello from the live")
  await say("eli", "PL", "Nice stream")
  await say("fox", "PE", "I watched the replay")
  await say("gil", "PU", "Is this live?")
  await say("amy", "P2", "Another one")
  await customerSays(A, c("hana"), new Date(), "plain direct message")

  const commentConv: Record<string, string> = {}
  for (const [who, post] of [
    ["amy", "P1"],
    ["ben", "P1"],
    ["cat", "P2"],
    ["dee", "PL"],
    ["eli", "PL"],
    ["fox", "PE"],
    ["gil", "PU"],
    ["amy", "P2"],
  ] as const) {
    commentConv[`${who}@${post}`] = await conversationIdOf(
      A,
      c(who),
      posts[post].externalId,
    )
  }

  // Member actions on comment conversations: order marks and private replies.
  const { conversationService } = await import("@chatbotx.io/business")
  for (const key of ["amy@P1", "dee@PL"]) {
    const conversation = await db.query.conversationModel.findFirst({
      where: { id: commentConv[key] ?? "" },
    })
    if (!conversation) {
      throw new Error(key)
    }
    await conversationService.applyOrderMark({
      conversation,
      marked: true,
      workspaceId: A.workspaceId,
    })
  }
  await sendPrivateReply(
    A,
    c("amy"),
    commentConv["amy@P1"] as string,
    grace.id,
    "Thanks amy, check your DMs",
  )
  await sendPrivateReply(
    A,
    c("dee"),
    commentConv["dee@PL"] as string,
    grace.id,
    "Thanks dee, here is the code",
  )

  // Workspace B: a look-alike live comment that must never show in A.
  const lookAlike = newCustomer("Amy Tester")
  const bPostId = messengerCase.newPostId(B.pageId)
  const bThumb = newThumbUrl()
  outboundHttp.on(
    "GET",
    messengerCase.detailUrl(postWorld(B, bPostId, bThumb)),
    (request) => messengerCase.ok(postWorld(B, bPostId, bThumb), request),
  )
  await comment(
    B,
    { externalId: bPostId, thumbUrl: bThumb },
    "live",
    lookAlike,
    "Great post!",
  )

  const postRows = {} as Record<PostKey, string>
  for (const key of Object.keys(posts) as PostKey[]) {
    const row = await db.query.channelPostModel.findFirst({
      where: {
        externalPostId: posts[key].externalId,
        workspaceId: A.workspaceId,
      },
    })
    if (!row) {
      throw new Error(`no ChannelPost for ${key}`)
    }
    postRows[key] = row.id
  }
  const direct: Record<string, string> = {
    hana: await conversationIdOf(A, c("hana"), null),
  }
  for (const who of ["amy", "dee"]) {
    direct[who] = await conversationIdOf(A, c(who), null)
  }
  const D = await buildInstagramWorkspace()
  return {
    A,
    B,
    comment: commentConv,
    D,
    direct,
    posts: postRows,
  }
}

const label = (id: string): string => {
  for (const [key, value] of Object.entries(story.comment)) {
    if (value === id) {
      return key
    }
  }
  for (const [key, value] of Object.entries(story.direct)) {
    if (value === id) {
      return `dm:${key}`
    }
  }
  throw new Error(`unknown conversation ${id}`)
}
const readSet = async (filters: ListFilters = {}) =>
  (await listIds(story.A, filters)).map(label).sort()
const set = (...names: string[]) => names.sort()

/** `notSent` is every comment thread nobody privately replied to. */
const NOT_SENT = set("ben@P1", "cat@P2", "eli@PL", "fox@PE", "gil@PU", "amy@P2")

const ALL_COMMENTS = set(
  "amy@P1",
  "ben@P1",
  "cat@P2",
  "dee@PL",
  "eli@PL",
  "fox@PE",
  "gil@PU",
  "amy@P2",
)

describe.skipIf(!hasThrowawayDatabase())(
  "inbox filters over comment conversations created by Facebook feed webhooks",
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

    test("kind: comment lists the eight comment threads, direct lists the DMs, nothing from workspace B", async () => {
      expect(await readSet({ kind: "comment" })).toEqual(ALL_COMMENTS)
      expect(await readSet({ kind: "direct" })).toEqual(
        set("dm:hana", "dm:amy", "dm:dee"),
      )
    })

    test("postIds: one post, two posts; the same person under two posts is two threads", async () => {
      expect(await readSet({ postIds: [story.posts.P1] })).toEqual(
        set("amy@P1", "ben@P1"),
      )
      expect(await readSet({ postIds: [story.posts.P2] })).toEqual(
        set("cat@P2", "amy@P2"),
      )
      expect(
        await readSet({ postIds: [story.posts.P1, story.posts.P2] }),
      ).toEqual(set("amy@P1", "ben@P1", "cat@P2", "amy@P2"))
    })

    test("excludePostIds lists the other comment threads and no direct conversation", async () => {
      expect(await readSet({ excludePostIds: [story.posts.P1] })).toEqual(
        set("cat@P2", "dee@PL", "eli@PL", "fox@PE", "gil@PU", "amy@P2"),
      )
    })

    test("postLiveState: live (live and ended broadcasts), notLive (ordinary posts), unknown matches neither", async () => {
      expect(await readSet({ postLiveState: "live" })).toEqual(
        set("dee@PL", "eli@PL", "fox@PE"),
      )
      expect(await readSet({ postLiveState: "notLive" })).toEqual(
        set("amy@P1", "ben@P1", "cat@P2", "amy@P2"),
      )
    })

    test("orderMarked: true lists the marked threads, false the rest of the comment threads only", async () => {
      expect(await readSet({ orderMarked: true })).toEqual(
        set("amy@P1", "dee@PL"),
      )
      expect(await readSet({ orderMarked: false })).toEqual(
        set("ben@P1", "cat@P2", "eli@PL", "fox@PE", "gil@PU", "amy@P2"),
      )
    })

    test("privateReplyStatus: sent after the member's private replies, notSent for the others", async () => {
      expect(await readSet({ privateReplyStatus: "sent" })).toEqual(
        set("amy@P1", "dee@PL"),
      )
      expect(await readSet({ privateReplyStatus: "notSent" })).toEqual(NOT_SENT)
    })

    test("postSourceMode=privateReplyDm lists the DM of the customer who was privately messaged from that post", async () => {
      expect(
        await readSet({
          postIds: [story.posts.P1],
          postSourceMode: "privateReplyDm",
        }),
      ).toEqual(["dm:amy"])
      expect(
        await readSet({
          postIds: [story.posts.PL],
          postSourceMode: "privateReplyDm",
        }),
      ).toEqual(["dm:dee"])
      expect(
        await readSet({
          postIds: [story.posts.P2],
          postSourceMode: "privateReplyDm",
        }),
      ).toEqual([])
    })

    test("comment-only filters never list a direct conversation (hana, amy's DM)", async () => {
      for (const filters of [
        { orderMarked: false },
        { postLiveState: "notLive" },
        { privateReplyStatus: "notSent" },
        { postIds: [story.posts.P1] },
      ] as ListFilters[]) {
        expect(
          (await readSet(filters)).some((name) => name.startsWith("dm:")),
        ).toBe(false)
      }
    })

    test("combined: live + order marked + privately messaged is only dee on the live post", async () => {
      expect(
        await readSet({
          orderMarked: true,
          postLiveState: "live",
          privateReplyStatus: "sent",
        }),
      ).toEqual(["dee@PL"])
      expect(
        await readSet({ orderMarked: false, postLiveState: "live" }),
      ).toEqual(set("eli@PL", "fox@PE"))
      expect(
        await readSet({
          postIds: [story.posts.PL],
          privateReplyStatus: "notSent",
        }),
      ).toEqual(NOT_SENT.filter((name) => name.endsWith("@PL")))
      expect(
        await readSet({
          excludePostIds: [story.posts.PL],
          orderMarked: true,
          postLiveState: "notLive",
        }),
      ).toEqual(["amy@P1"])
    })

    test("Instagram: channel=instagram lists its comment threads, a live_comments webhook is live and a comments webhook is not", async () => {
      const { world, comment } = story.D
      const names = async (filters: ListFilters) => {
        const ids = await listIds(world, { kind: "comment", ...filters })
        return ids
          .map((id) => Object.entries(comment).find(([, v]) => v === id)?.[0])
          .sort()
      }
      expect(await names({ channel: "instagram" })).toEqual(
        set("ida@IG2", "ivo@IG1"),
      )
      expect(await names({ postLiveState: "live" })).toEqual(["ida@IG2"])
      expect(await names({ postLiveState: "notLive" })).toEqual(["ivo@IG1"])
      // No Instagram channel in the Facebook workspace, no Messenger one here.
      expect(await listIds(story.A, { channel: "instagram" })).toEqual([])
      expect(await listIds(world, { channel: "messenger" })).toEqual([])
    })

    test("wiring: listInboxMembership and listInboxPage use the same predicate", async () => {
      const all = [
        ...Object.values(story.comment),
        ...Object.values(story.direct),
      ]
      for (const filters of [
        { kind: "comment" },
        { postLiveState: "live" },
        { orderMarked: true },
        { privateReplyStatus: "sent" },
        { postIds: [story.posts.P1] },
      ] as ListFilters[]) {
        expect((await membershipIds(story.A, filters, all)).sort()).toEqual(
          (await listIds(story.A, filters)).sort(),
        )
      }
    })

    test("workspace B's live comment is not listed in A, and A's post ids are unknown ids in B", async () => {
      expect((await listIds(story.B, { postLiveState: "live" })).length).toBe(1)
      const aIds = [
        ...Object.values(story.comment),
        ...Object.values(story.direct),
      ]
      expect(
        (await listIds(story.B, { resolution: "all" })).some((id) =>
          aIds.includes(id),
        ),
      ).toBe(false)
      await expect(
        listIds(story.B, { postIds: [story.posts.P1] }),
      ).rejects.toThrow("postIds: unknown post ids in this workspace")
    })
  },
)
