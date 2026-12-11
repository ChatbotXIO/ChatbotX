/**
 * A disposable fake workspace for the inbox list combination tests: owner,
 * a second member, a team, three tags, a DM inbox and a comment inbox, plus a
 * runner that checks one filter set three ways (list, membership, cursor walks
 * in every applicable order) against an explicit expectation.
 *
 * Every row belongs to a workspace this module created; `removeWorlds` deletes
 * them (the workspace cascades to everything below it).
 */

import { db, inArray } from "@chatbotx.io/database/client"
import type { OrderStatus } from "@chatbotx.io/database/partials"
import { INBOX_MEMBERSHIP_MAX_IDS } from "@chatbotx.io/database/partials"
import type { InboxListCursor } from "@chatbotx.io/database/repositories"
import {
  contactModel,
  contactsToTagsModel,
  conversationModel,
  inboxModel,
  inboxTeamModel,
  orderModel,
  tagModel,
  userModel,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { expect } from "vitest"
import { conversationMemberScope } from "../../../src/conversation/member-scope"

const { listInboxMembership, listInboxPage } = await import(
  "../../../src/conversation/inbox-list"
)

export type InboxListRequestFilters = Parameters<
  typeof listInboxPage
>[0]["filters"]

/** The shared Vitest preset uses a non-routable port so DB suites self-skip. */
export const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

const MEMBERSHIP_CHUNK = INBOX_MEMBERSHIP_MAX_IDS

export const T0 = new Date("2026-10-18T09:00:00.000Z")
export const at = (minutes: number): Date =>
  new Date(T0.getTime() + minutes * 60_000)

const workspaceIds: string[] = []
const userIds: string[] = []

export type World = {
  id: string
  /** The owner, a member (`userB`) and the team the member scope tests use. */
  userA: string
  userB: string
  team: string
  tag: Record<"t1" | "t2" | "t3", string>
  inbox: { dm: string; comment: string }
  idByName: Map<string, string>
  nameById: Map<string, string>
  contactByName: Map<string, string>
}

const newUser = async (label: string): Promise<string> => {
  const [user] = await db
    .insert(userModel)
    .values({
      email: `ilc-${label}-${Date.now()}-${Math.random()}@example.test`,
    })
    .returning({ id: userModel.id })
  userIds.push(user.id)
  return user.id
}

export const createWorld = async (label: string): Promise<World> => {
  const userA = await newUser(`${label}-a`)
  const userB = await newUser(`${label}-b`)
  const [workspace] = await db
    .insert(workspaceModel)
    .values({ name: `ilc-${label}`, ownerId: userA })
    .returning({ id: workspaceModel.id })
  workspaceIds.push(workspace.id)
  await db.insert(workspaceMemberModel).values([
    { id: createId(), workspaceId: workspace.id, userId: userA, role: "owner" },
    { id: createId(), workspaceId: workspace.id, userId: userB, role: "agent" },
  ])
  const inbox = async (name: string, channel: "telegram" | "messenger") => {
    const [row] = await db
      .insert(inboxModel)
      .values({
        workspaceId: workspace.id,
        name,
        channel,
        sourceId: `ilc-${name}-${workspace.id}`,
      })
      .returning({ id: inboxModel.id })
    return row.id
  }
  const [team] = await db
    .insert(inboxTeamModel)
    .values({ workspaceId: workspace.id, name: "team" })
    .returning({ id: inboxTeamModel.id })
  const tags = await db
    .insert(tagModel)
    .values(
      ["t1", "t2", "t3"].map((name) => ({ workspaceId: workspace.id, name })),
    )
    .returning({ id: tagModel.id, name: tagModel.name })
  const tagId = (name: string) => tags.find((t) => t.name === name)?.id ?? ""
  return {
    id: workspace.id,
    userA,
    userB,
    team: team.id,
    tag: { t1: tagId("t1"), t2: tagId("t2"), t3: tagId("t3") },
    inbox: {
      dm: await inbox("dm", "telegram"),
      comment: await inbox("comment", "messenger"),
    },
    idByName: new Map(),
    nameById: new Map(),
    contactByName: new Map(),
  }
}

export type ConversationSpec = {
  /** Reuse the contact of an earlier seed (a contact has a DM and threads). */
  contactOf?: string
  sourceId?: string | null
  lastActivityAt?: Date | null
  contactRepliedAt?: Date | null
  adminRepliedAt?: Date | null
  agentLastReadAt?: Date | null
  firstCustomerMessageAt?: Date | null
  inboxStateChangedAt?: Date | null
  archived?: boolean
  assignedUserId?: string | null
  assignedInboxTeamId?: string | null
  botEnabled?: boolean
  botPauseReason?: "manual" | "memberReply" | "flow" | "aiHandoff" | null
  botResumeAt?: Date | null
  contact?: {
    tagIds?: string[]
    phoneNumber?: string | null
    tagsChangedAt?: Date | null
  }
  orders?: OrderStatus[]
}

export const addConversation = async (
  world: World,
  name: string,
  spec: ConversationSpec,
): Promise<string> => {
  let contactId = spec.contactOf
    ? world.contactByName.get(spec.contactOf)
    : undefined
  if (contactId === undefined) {
    const [contact] = await db
      .insert(contactModel)
      .values({
        workspaceId: world.id,
        phoneNumber: spec.contact?.phoneNumber ?? null,
        tagsChangedAt: spec.contact?.tagsChangedAt ?? null,
      })
      .returning({ id: contactModel.id })
    contactId = contact.id
    if (spec.contact?.tagIds?.length) {
      await db
        .insert(contactsToTagsModel)
        .values(spec.contact.tagIds.map((tagId) => ({ contactId, tagId })))
    }
  }
  world.contactByName.set(name, contactId)
  const [conversation] = await db
    .insert(conversationModel)
    .values({
      workspaceId: world.id,
      contactId,
      sourceId: spec.sourceId ?? null,
      lastActivityAt: spec.lastActivityAt ?? null,
      contactRepliedAt: spec.contactRepliedAt ?? null,
      adminRepliedAt: spec.adminRepliedAt ?? null,
      agentLastReadAt: spec.agentLastReadAt ?? null,
      firstCustomerMessageAt: spec.firstCustomerMessageAt ?? null,
      inboxStateChangedAt: spec.inboxStateChangedAt ?? null,
      archivedAt: spec.archived ? at(1) : null,
      assignedUserId: spec.assignedUserId ?? null,
      assignedInboxTeamId: spec.assignedInboxTeamId ?? null,
      ...(spec.botEnabled === undefined ? {} : { botEnabled: spec.botEnabled }),
      botPauseReason: spec.botPauseReason ?? null,
      botResumeAt: spec.botResumeAt ?? null,
    })
    .returning({ id: conversationModel.id })
  world.idByName.set(name, conversation.id)
  world.nameById.set(conversation.id, name)
  for (const [index, status] of (spec.orders ?? []).entries()) {
    await db.insert(orderModel).values({
      workspaceId: world.id,
      conversationId: conversation.id,
      number: Number(`${conversation.id.slice(-6)}${index}`),
      source: "manual",
      status,
      currency: "USD",
      subtotal: 0,
      discountTotal: 0,
      shippingTotal: 0,
      serviceFeeTotal: 0,
      taxTotal: 0,
      total: 0,
    })
  }
  return conversation.id
}

export const removeWorlds = async (): Promise<void> => {
  if (workspaceIds.length > 0) {
    await db
      .delete(workspaceModel)
      .where(inArray(workspaceModel.id, workspaceIds))
  }
  if (userIds.length > 0) {
    await db.delete(userModel).where(inArray(userModel.id, userIds))
  }
}

export const memberScopeOf = (world: World): Record<string, unknown> =>
  conversationMemberScope.where({
    chatScope: "assigned",
    teamIds: [world.team],
    userId: world.userA,
  })

type Row = {
  id: string
  lastActivityAt: Date | null
  contactRepliedAt: Date | null
}

const idDiff = (a: string, b: string): number => {
  const diff = BigInt(a) - BigInt(b)
  if (diff === 0n) {
    return 0
  }
  return diff > 0n ? 1 : -1
}

/** Newest activity first, no activity last, ties by descending id. */
const recentOrder = (a: Row, b: Row): number => {
  if (a.lastActivityAt === null || b.lastActivityAt === null) {
    if (a.lastActivityAt === b.lastActivityAt) {
      return -idDiff(a.id, b.id)
    }
    return a.lastActivityAt === null ? 1 : -1
  }
  const byTime = b.lastActivityAt.getTime() - a.lastActivityAt.getTime()
  return byTime === 0 ? -idDiff(a.id, b.id) : byTime
}

/** Oldest unanswered contact message first, ties by ascending id. */
const waitingOrder = (a: Row, b: Row): number => {
  const byTime =
    (a.contactRepliedAt?.getTime() ?? 0) - (b.contactRepliedAt?.getTime() ?? 0)
  return byTime === 0 ? idDiff(a.id, b.id) : byTime
}

export type CheckOptions = {
  scopeWhere?: Record<string, unknown>
  /** Page sizes besides 1, 2 and the whole list; one should cross a tie. */
  pageSizes?: number[]
}

/** Runs one request three ways and returns helpers over a world. */
export const inspect = (world: World) => {
  const page = async (
    filters: InboxListRequestFilters,
    options: {
      cursor?: InboxListCursor | null
      limit?: number
      scopeWhere?: Record<string, unknown>
    } = {},
  ) =>
    await listInboxPage({
      workspaceId: world.id,
      filters,
      cursor: options.cursor ?? null,
      access: {
        includeEmailAndPhone: true,
        scopeWhere: options.scopeWhere,
      },
      limit: options.limit ?? 500,
      with: {},
    })

  const nameOf = (id: string) => world.nameById.get(id) ?? id

  const names = async (
    filters: InboxListRequestFilters,
    scopeWhere?: Record<string, unknown>,
  ): Promise<string[]> =>
    (await page(filters, { scopeWhere })).rows
      .map((row) => nameOf(row.id))
      .sort()

  const walk = async (
    filters: InboxListRequestFilters,
    limit: number,
    scopeWhere?: Record<string, unknown>,
  ) => {
    const rows: Row[] = []
    let cursor: InboxListCursor | null = null
    for (let pageNumber = 0; pageNumber < 200; pageNumber++) {
      const result = await page(filters, { cursor, limit, scopeWhere })
      rows.push(...result.rows)
      if (!result.nextCursor) {
        return rows
      }
      cursor = result.nextCursor
    }
    throw new Error("the cursor never ended")
  }

  const members = async (
    filters: InboxListRequestFilters,
    asked: string[],
    scopeWhere?: Record<string, unknown>,
  ): Promise<string[]> => {
    // The membership read answers for at most 50 ids at a time.
    const found: string[] = []
    for (let start = 0; start < asked.length; start += MEMBERSHIP_CHUNK) {
      const rows = await listInboxMembership({
        workspaceId: world.id,
        filters,
        conversationIds: asked.slice(start, start + MEMBERSHIP_CHUNK),
        access: { includeEmailAndPhone: true, scopeWhere },
      })
      found.push(...rows.map((row) => nameOf(row.id)))
    }
    return found.sort()
  }

  /**
   * The list, the membership read over every conversation of the world and a
   * cursor walk at several page sizes (in `waitingLongest` as well when the
   * request has a reply state) all return exactly `expected`.
   */
  const expectMatches = async (
    filters: InboxListRequestFilters,
    expected: string[],
    options: CheckOptions = {},
  ): Promise<void> => {
    const sorted = [...expected].sort()
    const { scopeWhere } = options
    expect(await names(filters, scopeWhere)).toEqual(sorted)
    expect(
      await members(filters, [...world.idByName.values()], scopeWhere),
    ).toEqual(sorted)

    const orders = [
      { order: "recentActivity" as const, compare: recentOrder },
      ...(filters.replyState
        ? [{ order: "waitingLongest" as const, compare: waitingOrder }]
        : []),
    ]
    for (const { order, compare } of orders) {
      const ordered = { ...filters, order }
      const whole = await walk(ordered, 500, scopeWhere)
      expect(whole.map((row) => nameOf(row.id)).sort()).toEqual(sorted)
      expect(whole.map((row) => row.id)).toEqual(
        [...whole].sort(compare).map((row) => row.id),
      )
      for (const size of [1, 2, ...(options.pageSizes ?? [3])]) {
        const paged = await walk(ordered, size, scopeWhere)
        expect(paged.map((row) => row.id)).toEqual(whole.map((row) => row.id))
      }
    }
  }

  return { page, names, walk, members, expectMatches, nameOf }
}
