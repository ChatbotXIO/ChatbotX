import {
  type ChannelType,
  type CountMode,
  requiresRecentInteractionWindow,
} from "@chatbotx.io/database/partials"
import type {
  ContactFilterCriteriaInput,
  ContactInboxScope,
} from "@chatbotx.io/database/queries"
import { contactRepository } from "@chatbotx.io/database/repositories"
import type { ContactModel } from "@chatbotx.io/database/types"
import { getPaginationWithDefaults } from "@chatbotx.io/database/utils"
import type { BroadcastSubaction } from "@chatbotx.io/utils/broadcast"
import { type CountOutcome, countByMode } from "../count-mode"
import { inboxService } from "../inbox/service"
import { logger } from "../logger"
import type { ContactAccessScope } from "./service"
import { maskContactEmailAndPhone } from "./utils"

const CONTACTS_DEFAULT_PER_PAGE = 50
const CONTACT_LIST_COUNT_CAP = 10_000

export type ContactListScope = ContactAccessScope & {
  canViewEmailAndPhone: boolean
}

export type ContactListInclude =
  | "tags"
  | "customFields"
  | "inboxes"
  | "conversation"

export type ListContactsInput = {
  workspaceId: string
  keyword?: string
  contactFilter?: ContactFilterCriteriaInput
  /** Restrict to contacts with an inbox on one of these channels. */
  channels?: ChannelType[] | null
  /** Restrict to contacts with a conversation inbox in this list. */
  inboxIds?: string[] | null
  integrationWhatsappId?: string | null
  integrationMessengerId?: string | null
  /** Broadcast recipient sub-action; recent-interaction ones add the 24h window. */
  subaction?: BroadcastSubaction | null
  page?: number | null
  perPage?: number | null
  sort?: { desc: boolean; id: string }[] | null
}

/** Row shape returned when `projection: "table"` is passed to `list`. */
export type ContactTableListRow = Awaited<
  ReturnType<typeof contactRepository.listTableRows>
>[number]

/** Row shape returned for the default ("full") projection. */
type ContactFullListRow = Awaited<
  ReturnType<typeof contactRepository.listWithRelations>
>[number]

export type ContactListResult<T> = {
  data: T[]
  pageCount: number
  totalCount: number
  totalCountCapped: boolean
}

/**
 * The workspace-token (public API) surface is not scoped to a workspace
 * member: it sees full PII and every contact. Callers must opt out of member
 * scoping with this explicit literal rather than by omitting `scope`, so the
 * restriction can never be dropped by accident on a PII-bearing read.
 */
export const UNSCOPED = "unscoped" as const

type ContactListScopeInput = ContactListScope | typeof UNSCOPED

const resolveScope = (
  scope: ContactListScopeInput,
): ContactListScope | undefined => (scope === UNSCOPED ? undefined : scope)

type ListInput = ListContactsInput & {
  scope: ContactListScopeInput
  /** "table" uses the contacts-table relation set; "full" is the default
   * public/API relation set. */
  projection?: "full" | "table"
  include?: readonly ContactListInclude[]
  withCount?: boolean
}

type CountInput = ListContactsInput & {
  scope: ContactListScopeInput
}

/**
 * `include`/`withCount` narrow the *response payload*, not the query —
 * Drizzle's relational query builder infers each row's type from the literal
 * `with` object at the call site, so a dynamically-built `with` would erase
 * that inference (every relation becomes optional/untyped). The DB still
 * joins every relation; this only strips fields the caller didn't ask for
 * before the response goes over the wire.
 */
function stripUnrequestedContactRelations<
  T extends {
    tags?: unknown
    contactCustomFields?: unknown
    contactInboxes?: unknown
    conversation?: unknown
  },
>(contact: T, include: readonly string[] | undefined): T {
  if (!include) {
    return contact
  }
  const selected = new Set(include)
  const result = { ...contact }
  if (!selected.has("tags")) {
    result.tags = undefined
  }
  if (!selected.has("customFields")) {
    result.contactCustomFields = undefined
  }
  if (!selected.has("inboxes")) {
    result.contactInboxes = undefined
  }
  if (!selected.has("conversation")) {
    result.conversation = undefined
  }
  return result
}

async function resolveCount(props: {
  withCount: boolean
  where: Record<string, unknown>
}): Promise<{ total: number; capped: boolean }> {
  const { withCount, where } = props
  if (!withCount) {
    return { total: 0, capped: false }
  }
  return await contactRepository.countCapped({
    cap: CONTACT_LIST_COUNT_CAP,
    where,
  })
}

/**
 * The `getTotalContactsFromStats` shortcut used for the no-filter path is
 * deliberately an approximation (aggregated from `InboxContactStats`, not a
 * live COUNT) — folding it into every count call is a separate, measured
 * decision for the cache/perf pass.
 */
function hasInboxKeys(input: ListContactsInput): boolean {
  return Boolean(
    input.channels?.length ||
      input.inboxIds?.length ||
      input.integrationWhatsappId ||
      input.integrationMessengerId,
  )
}

/**
 * Turns the audience-style keys (`channels`, `inboxIds`, integration ids,
 * `subaction`) into a where-builder scope. Inbox resolution is shared with
 * broadcast audiences so both surfaces agree on which inboxes a key means.
 */
async function resolveInboxScope(
  input: ListContactsInput,
): Promise<ContactInboxScope | undefined> {
  const requireRecentInteraction = requiresRecentInteractionWindow(
    input.subaction,
  )
  if (!hasInboxKeys(input)) {
    return requireRecentInteraction ? { requireRecentInteraction } : undefined
  }
  const inboxIds = await inboxService.resolveBroadcastInboxIds({
    workspaceId: input.workspaceId,
    channels: input.channels,
    // An empty list means "no restriction" for a filter (unlike a broadcast
    // audience, where it means nobody), so it must not win over `channels`.
    inboxIds: input.inboxIds?.length ? input.inboxIds : undefined,
    integrationWhatsappId: input.integrationWhatsappId,
    integrationMessengerId: input.integrationMessengerId,
  })
  return { inboxIds, requireRecentInteraction }
}

function toListWhereInput(
  input: ListContactsInput,
  scope: ContactListScope | undefined,
  inboxScope: ContactInboxScope | undefined,
): Parameters<typeof contactRepository.buildListWhere>[0] {
  return {
    workspaceId: input.workspaceId,
    keyword: input.keyword,
    contactFilter: input.contactFilter,
    inboxScope,
    restrictToAssignedUserId: scope?.restrictToAssignedUserId,
    restrictToTeamIds: scope?.restrictToTeamIds,
    includeEmailAndPhone: scope?.canViewEmailAndPhone !== false,
  }
}

async function getTotalContactsFromStats(
  workspaceId: string,
): Promise<{ total: number }> {
  try {
    const total =
      await contactRepository.sumTotalContactsFromInboxStats(workspaceId)
    return { total }
  } catch (error) {
    logger.error({ err: error }, "Error getting total contacts from stats")
    return { total: 0 }
  }
}

/**
 * "table" is the contacts page's column-level projection (email and phone are
 * selected only to stand in for a missing name, and are masked like the full
 * projection). Otherwise
 * `listWithInboxesAndConversation` is the "full" relation set minus
 * tags/customFields — used when `include` omits both.
 */
function listRows(
  query: Parameters<typeof contactRepository.listWithRelations>[0],
  options: Pick<ListInput, "projection" | "include">,
) {
  const { projection, include } = options
  if (projection === "table") {
    return contactRepository.listTableRows(query)
  }
  if (
    include &&
    !include.includes("tags") &&
    !include.includes("customFields")
  ) {
    return contactRepository.listWithInboxesAndConversation(query)
  }
  return contactRepository.listWithRelations(query)
}

async function runList(input: ListInput) {
  const { projection = "full", include, withCount = true } = input
  const scope = resolveScope(input.scope)
  const normalizedInput = {
    ...input,
    perPage: input.perPage ?? CONTACTS_DEFAULT_PER_PAGE,
  }

  const where = contactRepository.buildListWhere(
    toListWhereInput(input, scope, await resolveInboxScope(input)),
  )

  const pagination = getPaginationWithDefaults(normalizedInput)
  const orderBy = contactRepository.resolveOrderBy(normalizedInput)

  const [data, countResult] = await Promise.all([
    listRows({ where, ...pagination, orderBy }, { projection, include }),
    resolveCount({ withCount, where }),
  ])

  const pageCount = withCount
    ? Math.ceil(countResult.total / pagination.limit)
    : 0

  return { data, pageCount, scope, include, countResult }
}

export async function list(
  input: ListInput & { projection: "table" },
): Promise<ContactListResult<ContactTableListRow>>
export async function list(
  input: ListInput & { projection?: "full" },
): Promise<ContactListResult<ContactModel>>
export async function list(
  input: ListInput,
): Promise<ContactListResult<ContactTableListRow | ContactModel>> {
  const { data, pageCount, scope, include, countResult } = await runList(input)
  // Unscoped (token) callers see PII; scoped members only when permitted.
  const masksPii = Boolean(scope && !scope.canViewEmailAndPhone)

  if (input.projection === "table") {
    const tableData = data as ContactTableListRow[]
    return {
      data: masksPii ? tableData.map(maskContactEmailAndPhone) : tableData,
      pageCount,
      totalCount: countResult.total,
      totalCountCapped: countResult.capped,
    }
  }

  const fullData = data as ContactFullListRow[]
  const maskedData = masksPii
    ? fullData.map(maskContactEmailAndPhone)
    : fullData
  const visibleData: ContactFullListRow[] = include
    ? maskedData.map((contact) =>
        stripUnrequestedContactRelations<ContactFullListRow>(contact, include),
      )
    : maskedData

  return {
    data: visibleData,
    pageCount,
    totalCount: countResult.total,
    totalCountCapped: countResult.capped,
  }
}

export async function count(
  input: CountInput & { countMode?: CountMode },
): Promise<CountOutcome> {
  const scope = resolveScope(input.scope)
  const inboxScope = await resolveInboxScope(input)
  if (
    !(
      input.keyword ||
      input.contactFilter ||
      inboxScope ||
      scope?.restrictToAssignedUserId ||
      scope?.restrictToTeamIds !== undefined
    )
  ) {
    // The stats shortcut is an O(1) read, so it is exact in either mode.
    return {
      ...(await getTotalContactsFromStats(input.workspaceId)),
      totalCountCapped: false,
    }
  }

  const where = contactRepository.buildListWhere(
    toListWhereInput(input, scope, inboxScope),
  )

  return await countByMode({
    mode: input.countMode,
    exact: (client) => contactRepository.count({ client, where }),
    bounded: (cap, client) =>
      contactRepository.countCapped({ client, where, cap }),
  })
}

// Back-compat for the deprecated `contacts.findByCustomField` alias — use
// `contacts.list` with a `contactFilter` instead. `email`/`phone` are the
// two magic `customFieldId` values the pre-consolidation endpoint accepted,
// mapped onto their native columns; anything else addresses a real custom
// field row.
export async function listByCustomFieldValue(input: {
  workspaceId: string
  customFieldId: string
  value: string
  /** The caller's contact scope (assigned / team), or `UNSCOPED`, as the list takes it. */
  scope: ContactListScopeInput
}) {
  const { workspaceId, customFieldId, value } = input
  const scope = resolveScope(input.scope)
  const where: Record<string, unknown> = contactRepository.buildListWhere({
    workspaceId,
    restrictToAssignedUserId: scope?.restrictToAssignedUserId,
    restrictToTeamIds: scope?.restrictToTeamIds,
    includeEmailAndPhone: scope?.canViewEmailAndPhone !== false,
  })
  if (customFieldId === "email") {
    where.email = value
  } else if (customFieldId === "phone") {
    where.phoneNumber = value
  } else {
    where.contactCustomFields = { customFieldId, value }
  }

  return await contactRepository.listPublicByCustomField({
    where,
    limit: 100,
    orderBy: { updatedAt: "desc" },
  })
}
