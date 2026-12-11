// @vitest-environment node

/**
 * The remaining combination families of the inbox list on real rows: the
 * channel provider's AI state x the conversation's own AI state x the channel,
 * and the source filters (ad, website page, private reply) x presence x member
 * scope. Each block seeds a disposable workspace with the full cross product of
 * the conditions it combines; the expectations come from hand-written
 * predicates over the seed. Every request is checked through the list, the
 * membership read and cursor walks (`expectMatches`).
 *
 * Run it with
 * `pnpm --filter @chatbotx.io/business test:db:parallel inbox-list-combinations-ai-sources-db.test.ts`.
 */

import { db, inArray } from "@chatbotx.io/database/client"
import type {
  InboxProviderAiState,
  ThreadAiExitReason,
} from "@chatbotx.io/database/partials"
import {
  contactActivityRepository,
  contactActivityTextReferenceRepository,
} from "@chatbotx.io/database/repositories/contact-activity"
import {
  channelPostModel,
  contactActivityModel,
  contactActivityTextReferenceModel,
  contactInboxModel,
  inboxModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  addConversation,
  at,
  createWorld,
  type InboxListRequestFilters,
  inspect,
  memberScopeOf,
  realDatabaseUrl,
  removeWorlds,
  T0,
  type World,
} from "./support/inbox-list-world"

const HOUR = 60 * 60 * 1000
const agoMs = (ms: number): Date => new Date(Date.now() - ms)

const activityWorkspaces: string[] = []

afterAll(async () => {
  if (activityWorkspaces.length > 0) {
    await Promise.all([
      db
        .delete(contactActivityModel)
        .where(inArray(contactActivityModel.workspaceId, activityWorkspaces)),
      db
        .delete(contactActivityTextReferenceModel)
        .where(
          inArray(
            contactActivityTextReferenceModel.workspaceId,
            activityWorkspaces,
          ),
        ),
    ])
  }
  await removeWorlds()
})

describe.skipIf(!realDatabaseUrl())(
  "provider AI state x conversation AI state x channel",
  () => {
    type Channel = "whatsapp" | "messenger"
    type Provider = InboxProviderAiState | "none"
    type Local = "enabled" | "manual" | "aiHandoff" | "lapsed"
    type Routed = { channel: Channel; provider: Provider; expired?: boolean }
    type Seed = { name: string; inboxes: Routed[]; local: Local }

    let world: World
    let list: ReturnType<typeof inspect>
    const seeds: Seed[] = []
    const inboxIds: Record<Channel, string> = { whatsapp: "", messenger: "" }

    const PROVIDERS: Provider[] = [
      "handling",
      "turnedOff",
      "handedOver",
      "none",
    ]
    const LOCALS: Local[] = ["enabled", "manual", "aiHandoff", "lapsed"]
    const CHANNELS: Channel[] = ["whatsapp", "messenger"]

    const routing = (provider: Provider, expired: boolean) => {
      const idle = agoMs(expired ? 48 * HOUR : HOUR)
      const base = {
        threadControlUpdatedAt: idle,
        lastIncomingMessageAt: idle,
      }
      if (provider === "handling") {
        return {
          ...base,
          threadControlState: "standby" as const,
          threadOwnerRole: "ai_agent" as const,
          threadOwnerRoleSource: "metaEvent" as const,
          threadOwnerRoleObservedAt: idle,
        }
      }
      if (provider === "none") {
        return {
          ...base,
          threadControlState: "standby" as const,
          threadOwnerRole: "escalation" as const,
          threadOwnerRoleSource: "metaEvent" as const,
          threadOwnerRoleObservedAt: idle,
        }
      }
      return {
        ...base,
        threadControlState: "owned" as const,
        threadAiExitReason: provider as ThreadAiExitReason,
      }
    }

    const PAUSE_REASON = {
      enabled: null,
      lapsed: "manual",
      manual: "manual",
      aiHandoff: "aiHandoff",
    } as const satisfies Record<Local, "manual" | "aiHandoff" | null>

    const localSpec = (local: Local) => ({
      botEnabled: local === "enabled",
      botPauseReason: PAUSE_REASON[local],
      botResumeAt: local === "lapsed" ? agoMs(HOUR) : null,
    })

    const seed = async (s: Seed) => {
      seeds.push(s)
      await addConversation(world, s.name, {
        lastActivityAt: at(seeds.length),
        ...localSpec(s.local),
      })
      const contactId = world.contactByName.get(s.name) ?? ""
      for (const routed of s.inboxes) {
        await db.insert(contactInboxModel).values({
          id: createId(),
          contactId,
          originalContactId: contactId,
          inboxId: inboxIds[routed.channel],
          channel: routed.channel,
          source: "direct",
          sourceId: `${s.name}-${routed.channel}-${createId()}`,
          ...routing(routed.provider, routed.expired ?? false),
        })
      }
    }

    beforeAll(async () => {
      world = await createWorld("provider")
      list = inspect(world)
      const [whatsapp] = await db
        .insert(inboxModel)
        .values({
          workspaceId: world.id,
          name: "wa",
          channel: "whatsapp",
          sourceId: `ilc-wa-${world.id}`,
        })
        .returning({ id: inboxModel.id })
      inboxIds.whatsapp = whatsapp.id
      inboxIds.messenger = world.inbox.comment

      for (const provider of PROVIDERS) {
        for (const local of LOCALS) {
          for (const channel of CHANNELS) {
            await seed({
              name: `${provider}|${local}|${channel}`,
              inboxes: [{ channel, provider }],
              local,
            })
          }
        }
      }
      // the provider state and the channel must hold on the same inbox
      await seed({
        name: "cross|whatsapp-handling|messenger-handedOver",
        inboxes: [
          { channel: "whatsapp", provider: "handling" },
          { channel: "messenger", provider: "handedOver" },
        ],
        local: "enabled",
      })
      await seed({
        name: "cross|whatsapp-turnedOff|messenger-handling",
        inboxes: [
          { channel: "whatsapp", provider: "turnedOff" },
          { channel: "messenger", provider: "handling" },
        ],
        local: "manual",
      })
      // a provider state past its window is no state
      await seed({
        name: "expired|handling",
        inboxes: [{ channel: "whatsapp", provider: "handling", expired: true }],
        local: "enabled",
      })
      await seed({
        name: "expired|handedOver",
        inboxes: [
          { channel: "messenger", provider: "handedOver", expired: true },
        ],
        local: "manual",
      })
      // the contact's comment and email threads never carry the provider state
      for (const [suffix, sourceId] of [
        ["comment", "ext-post-1"],
        ["email", "email:thread"],
      ] as const) {
        await addConversation(world, `threads|${suffix}`, {
          contactOf: "handling|enabled|whatsapp",
          sourceId,
          lastActivityAt: at(500),
          botEnabled: true,
        })
      }
    })

    const providerHolds = (
      s: Seed,
      state: InboxProviderAiState,
      channel: Channel | undefined,
    ) =>
      s.inboxes.some(
        (routed) =>
          !routed.expired &&
          routed.provider === state &&
          (channel === undefined || routed.channel === channel),
      )
    const localHolds = (s: Seed, aiState: string | undefined) => {
      const paused = s.local === "manual" || s.local === "aiHandoff"
      switch (aiState) {
        case undefined:
          return true
        case "handling":
          return !paused
        case "paused":
          return paused
        case "turnedOff":
          return s.local === "manual"
        default:
          return s.local === "aiHandoff"
      }
    }

    const CASES = (["handling", "turnedOff", "handedOver"] as const).flatMap(
      (providerAiState) =>
        [undefined, "handling", "paused", "turnedOff", "handedOver"].flatMap(
          (aiState) =>
            [undefined, ...CHANNELS].map((channel) => ({
              providerAiState,
              aiState,
              channel,
            })),
        ),
    )

    test.each(
      CASES,
    )("provider $providerAiState with local $aiState on $channel", async ({
      providerAiState,
      aiState,
      channel,
    }) => {
      const filters: InboxListRequestFilters = {
        providerAiState,
        resolution: "all",
        ...(aiState
          ? {
              aiState: aiState as
                | "handling"
                | "paused"
                | "turnedOff"
                | "handedOver",
            }
          : {}),
        ...(channel ? { channel } : {}),
      }
      const expected = seeds
        .filter(
          (s) =>
            providerHolds(s, providerAiState, channel) &&
            localHolds(s, aiState),
        )
        .map((s) => s.name)

      await list.expectMatches(filters, expected, { pageSizes: [3, 7] })
    })

    test("the matrix has matching rows", () => {
      const sizes = CASES.map(
        ({ providerAiState, aiState, channel }) =>
          seeds.filter(
            (s) =>
              providerHolds(s, providerAiState, channel) &&
              localHolds(s, aiState),
          ).length,
      )

      expect(sizes.some((size) => size > 0)).toBe(true)
    })
  },
)

describe.skipIf(!realDatabaseUrl())(
  "ad x website x private reply x phone x member scope",
  () => {
    const AD = "7101"
    const PAGE = "https://example.test/pricing"
    type Level = "none" | "touch" | "origin" | "both"
    const LEVELS: Level[] = ["none", "touch", "origin", "both"]
    type Seed = {
      name: string
      ad: Level
      page: Level
      reply: boolean
      phone: boolean
      mine: boolean
    }

    let world: World
    let list: ReturnType<typeof inspect>
    const seeds: Seed[] = []
    let pageId = ""
    let postId = ""

    const touches = (seed: Seed, contactId: string) => {
      const record = (
        activityType:
          | "adClicked"
          | "webPageVisited"
          | "originatedFrom"
          | "privateReplyReceived",
        referenceType: "ad" | "webPage" | "channelPost",
        referenceId: string,
      ) => ({
        activityType,
        contactId,
        occurredAt: T0,
        parentReferenceId: "0",
        referenceId,
        referenceType,
      })
      return [
        ...(seed.ad === "touch" || seed.ad === "both"
          ? [record("adClicked", "ad", AD)]
          : []),
        ...(seed.ad === "origin" || seed.ad === "both"
          ? [record("originatedFrom", "ad", AD)]
          : []),
        ...(seed.page === "touch" || seed.page === "both"
          ? [record("webPageVisited", "webPage", pageId)]
          : []),
        ...(seed.page === "origin" || seed.page === "both"
          ? [record("originatedFrom", "webPage", pageId)]
          : []),
        ...(seed.reply
          ? [record("privateReplyReceived", "channelPost", postId)]
          : []),
      ]
    }

    beforeAll(async () => {
      world = await createWorld("sources")
      activityWorkspaces.push(world.id)
      list = inspect(world)
      const [post] = await db
        .insert(channelPostModel)
        .values({
          workspaceId: world.id,
          inboxId: world.inbox.comment,
          channel: "messenger",
          integrationId: "1",
          sourceAccountId: "acct",
          externalPostId: "ilc-post",
        })
        .returning({ id: channelPostModel.id })
      postId = post.id
      const [dictionaryRow] =
        await contactActivityTextReferenceRepository.insertIgnoringConflicts({
          workspaceId: world.id,
          values: [{ referenceType: "webPage", value: PAGE }],
        })
      pageId = dictionaryRow.id

      for (const ad of LEVELS) {
        for (const page of LEVELS) {
          for (const reply of [false, true]) {
            for (const phone of [false, true]) {
              for (const mine of [false, true]) {
                const seed: Seed = {
                  name: `ad:${ad}|page:${page}|${reply ? "reply" : "-"}|${phone ? "phone" : "-"}|${mine ? "mine" : "-"}`,
                  ad,
                  page,
                  reply,
                  phone,
                  mine,
                }
                seeds.push(seed)
                await addConversation(world, seed.name, {
                  lastActivityAt: at(Math.ceil(seeds.length / 2)),
                  assignedUserId: mine ? world.userA : null,
                  contact: { phoneNumber: phone ? "+84900000001" : null },
                })
                await contactActivityRepository.upsertActivities(
                  {
                    workspaceId: world.id,
                    records: touches(
                      seed,
                      world.contactByName.get(seed.name) ?? "",
                    ),
                  },
                  db,
                )
              }
            }
          }
        }
      }
      // The comment and email threads of a contact that matched everything
      // never match a source filter: only its direct chat does.
      const everything = "ad:both|page:both|reply|phone|mine"
      for (const [suffix, sourceId] of [
        ["comment", "ext-post-1"],
        ["email", "email:thread"],
      ] as const) {
        await addConversation(world, `thread|${suffix}`, {
          contactOf: everything,
          sourceId,
          lastActivityAt: at(900),
        })
      }
    })

    type Option = {
      label: string
      filters: Partial<InboxListRequestFilters>
      holds: (seed: Seed) => boolean
    }
    const levelHolds = (level: Level, relation: "touch" | "origin") =>
      level === "both" || level === relation
    const adOptions: Option[] = [
      { label: "any ad", filters: {}, holds: () => true },
      {
        label: "ad touch",
        filters: { adIds: [AD] },
        holds: (s) => levelHolds(s.ad, "touch"),
      },
      {
        label: "ad origin",
        filters: { adIds: [AD], adRelation: "origin" },
        holds: (s) => levelHolds(s.ad, "origin"),
      },
    ]
    const pageOptions: Option[] = [
      { label: "any page", filters: {}, holds: () => true },
      {
        label: "page touch",
        filters: { websiteUrls: [PAGE] },
        holds: (s) => levelHolds(s.page, "touch"),
      },
      {
        label: "page origin",
        filters: { websiteUrls: [PAGE], websiteRelation: "origin" },
        holds: (s) => levelHolds(s.page, "origin"),
      },
    ]
    const replyOptions: Option[] = [
      { label: "any reply", filters: {}, holds: () => true },
      {
        label: "private reply",
        filters: { postSourceMode: "privateReplyDm" },
        holds: (s) => s.reply,
      },
    ]
    const PHONES = [undefined, true, false] as const

    const CASES = adOptions
      .flatMap((adOption) =>
        pageOptions.flatMap((pageOption) =>
          replyOptions.flatMap((replyOption) =>
            PHONES.flatMap((hasPhone) =>
              [false, true].map((scoped) => ({
                adOption,
                pageOption,
                replyOption,
                hasPhone,
                scoped,
              })),
            ),
          ),
        ),
      )
      .filter(
        ({ adOption, pageOption, replyOption }) =>
          adOption.filters.adIds ||
          pageOption.filters.websiteUrls ||
          replyOption.filters.postSourceMode,
      )

    test.each(
      CASES,
    )("$adOption.label + $pageOption.label + $replyOption.label (phone: $hasPhone, scope: $scoped)", async ({
      adOption,
      pageOption,
      replyOption,
      hasPhone,
      scoped,
    }) => {
      const filters: InboxListRequestFilters = {
        resolution: "all",
        ...adOption.filters,
        ...pageOption.filters,
        ...replyOption.filters,
        ...(replyOption.filters.postSourceMode ? { postIds: [postId] } : {}),
        ...(hasPhone === undefined ? {} : { hasPhone }),
      }
      const expected = seeds
        .filter(
          (s) =>
            adOption.holds(s) &&
            pageOption.holds(s) &&
            replyOption.holds(s) &&
            (hasPhone === undefined || s.phone === hasPhone) &&
            (!scoped || s.mine),
        )
        .map((s) => s.name)

      await list.expectMatches(filters, expected, {
        scopeWhere: scoped ? memberScopeOf(world) : undefined,
        pageSizes: [3],
      })
    })

    test("the three-way intersection and an empty intersection are both exercised", async () => {
      const everything = await list.names({
        resolution: "all",
        adIds: [AD],
        websiteUrls: [PAGE],
        postSourceMode: "privateReplyDm",
        postIds: [postId],
      })
      const emptyIntersection = await list.names({
        resolution: "all",
        adIds: [AD],
        adRelation: "origin",
        websiteUrls: [PAGE],
        websiteRelation: "touch",
        postSourceMode: "privateReplyDm",
        postIds: [postId],
        hasPhone: false,
        assignedIds: [`u_${world.userB}`],
      })

      expect(everything.length).toBeGreaterThan(0)
      expect(emptyIntersection).toEqual([])
      expect(everything.some((name) => name.startsWith("thread"))).toBe(false)
    })
  },
)
