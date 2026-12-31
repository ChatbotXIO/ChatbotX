import { macAnalyticsService } from "@chatbotx.io/analytics"
import {
  eventUsageMonth,
  toUsageAccount,
} from "@chatbotx.io/analytics/mac-period"
import {
  type AnyColumn,
  and,
  type DatabaseClient,
  db,
  eq,
  findOrFail,
  inArray,
  isNull,
  or,
  type SQL,
  sql,
} from "@chatbotx.io/database/client"
import {
  type ContactSource,
  channelTypes,
} from "@chatbotx.io/database/partials"
import {
  buildContactWhere,
  type ContactFilterCriteriaInput,
  contactFilterHasPredicate,
} from "@chatbotx.io/database/queries"
import {
  contactInboxRepository,
  contactRepository,
  phoneAutoFillableSql,
  pipelineActivityRepository,
} from "@chatbotx.io/database/repositories"
import { adsLeadErasureRepository } from "@chatbotx.io/database/repositories/ads-lead"
import { advertisingAttributionFactRepository } from "@chatbotx.io/database/repositories/advertising-attribution-fact"
import { contactInfoCaptureRepository } from "@chatbotx.io/database/repositories/contact-info-capture"
import {
  contactInboxModel,
  contactModel,
  conversationModel,
  inboxModel,
} from "@chatbotx.io/database/schema"
import type {
  ContactInboxModel,
  ContactModel,
  ConversationModel,
} from "@chatbotx.io/database/types"
import { emit } from "@chatbotx.io/event-bus"
import { emitContactCreated } from "@chatbotx.io/events"
import { uploadFileFromUrl } from "@chatbotx.io/filesystem"
import { invalidateCacheByTags, withCache } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import { resolveIdentityPhoneNumber } from "@chatbotx.io/utils/contact-identifier"
import { enqueueStoredImageOptimizations } from "@chatbotx.io/worker-config"
import { assertLeadCapability } from "../ads-lead/capability"
import { dispatchAuditRecord } from "../audit/dispatcher"
import { BaseService } from "../base.service"
import { contactActivityService } from "../contact-activity/service"
import { contactInboxPostService } from "../contact-inbox-post/service"
import { ChatbotXException, notFoundException } from "../errors"
import { logger } from "../logger"
import { NO_AVATAR_SENTINEL_KEY } from "../media/no-avatar-sentinel"
import { messageCleanupService } from "../message-cleanup/service"
import { quotaEnforcementService } from "../quota-enforcement/service"
import { userQuotaService } from "../user-quota/service"
import { resolveWorkingHoursTimezone } from "../working-hours/timezone"
import { workspaceService } from "../workspace/service"
import { workspaceUsageService } from "../workspace-usage/service"
import {
  type ContactInfoProvenance,
  emitContactInfoChangeEvents,
  phoneClearMarkerPatch,
} from "./contact-info-changes"
import type { ContactInfoGaps } from "./contact-info-discovery"
import { createContactWithInbox } from "./create-with-inbox"
import { assertMayWriteEmailAndPhone } from "./email-phone-write-guard"
import {
  type InsertImportedContactBatchInput,
  type InsertImportedContactBatchResult,
  insertImportedContactBatch,
} from "./insert-imported-batch"
import {
  type ContactListScope as ContactListScopeType,
  count as countContacts,
  listByCustomFieldValue,
  list as listContacts,
} from "./list"
import {
  nationalPhoneForms,
  normalizePhoneToE164,
  storedPhoneMatchesE164,
} from "./phone"

/**
 * Explicit opt-out of workspace-member scoping for the workspace-token
 * (public API) surface — see `./list`. Re-exported here so callers get it
 * from the same barrel as `contactService`.
 */
export { type ContactTableListRow, UNSCOPED } from "./list"

import {
  guardedNameAssignments,
  type NameGuardMode,
  nameEmptySql,
  namesNotEditedSql,
} from "./profile-refresh/name-guard"
import type { ContactProfileUpdate } from "./profile-refresh/rules"
import { updateFieldsAndCustomFields } from "./update-fields"
import { parseContactIdentifier, resolveFullNameWrite } from "./utils"
import { writeContactInfo } from "./write-contact-info"

// One DELETE per chunk keeps each statement's lock scope and cascade work
// bounded (mirrors CONTACT_CHUNK_SIZE in tag/service.ts).
const CONTACT_DELETE_CHUNK_SIZE = 50

const digitsOnly = (value: string): string => value.replace(/\D/g, "")
const LEADING_PLUS = /^\+/

// Only a WhatsApp identity rotation adopts a phone (the callers are the
// `phone_number_changed` webhook and the identity sync of a known wa_id).
const PHONE_ADOPTION_CHANNEL = "whatsapp"

/**
 * The phone to write on a rotation, or `undefined` when there is none to fill.
 * A stored phone keeps its style (`+` or bare digits); an EMPTY phone is filled
 * through the shared identity rule (`+<wa_id>`), like every other automatic fill.
 */
const resolveAdoptedPhone = (
  storedPhone: string | null,
  newPhone: string,
): string | undefined => {
  if (!storedPhone) {
    // Only an optional leading `+` is dropped: stripping every non-digit would
    // turn a BSUID ("US.1349…") or any id with digits into a phone number.
    return resolveIdentityPhoneNumber(PHONE_ADOPTION_CHANNEL, {
      sourceId: newPhone.trim().replace(LEADING_PLUS, ""),
    })
  }
  return storedPhone.trim().startsWith("+")
    ? `+${digitsOnly(newPhone)}`
    : newPhone
}

/** A phone as given, digits only and `+digits`: the formats a contact may store it in. */
const phoneVariants = (phoneNumber: string): string[] => {
  const digits = digitsOnly(phoneNumber)
  return digits
    ? [...new Set([phoneNumber, digits, `+${digits}`])]
    : [phoneNumber].filter(Boolean)
}

/**
 * How to find the contacts that own an inbound phone (an SMS sender, always
 * E.164). A direct SMS texts `normalizePhoneToE164(contact.phoneNumber,
 * targetCountry)`, so a contact storing the national form (`4155550123`,
 * `0912 345 678`) owns the sender too. `candidates` are the exact strings to
 * look up (the index serves an `IN`); `accepts` confirms a row: the literal
 * variants as before, or a stored phone that normalizes to the same E.164 in
 * the workspace's country.
 */
const phoneMatcher = (
  phoneNumber: string,
  targetCountry: string | null | undefined,
): { candidates: string[]; accepts: (stored: string | null) => boolean } => {
  const literal = phoneVariants(phoneNumber)
  const e164 = digitsOnly(phoneNumber)
    ? normalizePhoneToE164(phoneNumber, targetCountry)
    : null
  const candidates = [
    ...new Set([
      ...literal,
      ...(e164 ? [e164, ...nationalPhoneForms(e164)] : []),
    ]),
  ]
  return {
    candidates,
    accepts: (stored) =>
      stored !== null &&
      (literal.includes(stored) ||
        (e164 !== null && storedPhoneMatchesE164(stored, e164, targetCountry))),
  }
}

/**
 * Why `smsOptIn` changed. Only `flowStep`, `keyword` and `publicApi` may write
 * `true`; `carrierOptOut` (Twilio 21610 / STOP) may only write `false`.
 */
export type SmsOptInSource =
  | "flowStep"
  | "keyword"
  | "publicApi"
  | "carrierOptOut"

type ContactWriteData = Partial<
  Pick<
    ContactModel,
    | "firstName"
    | "lastName"
    | "displayName"
    | "email"
    | "phoneNumber"
    | "gender"
    | "country"
    | "city"
    | "blockedAt"
    | "emailOptIn"
    | "emailVerified"
    | "timezone"
    | "locale"
    | "avatar"
    | "location"
  >
>

/** Registers a callback to run once the caller's transaction has committed. */
type AfterCommit = (callback: () => Promise<void>) => void

/**
 * A profile write: everything but the phone and the email. Those two go through
 * `updateWithInfo`, which asks where the value came from.
 */
type ContactProfileWriteData = Omit<
  ContactWriteData,
  "email" | "phoneNumber"
> & {
  email?: never
  phoneNumber?: never
}

const richSystemContactFields = [
  "phone",
  "phone_number",
  "email",
  "full_name",
  "first_name",
  "last_name",
] as const

const NAME_PARTS_RE = /\s+/

/**
 * The full name as stored: trimmed the way JavaScript trims, and blank means
 * none. The Contact trigger only strips ASCII spaces, so a name padded with
 * other whitespace would otherwise stay "set".
 */
const withTrimmedDisplayName = <
  TData extends Pick<ContactWriteData, "displayName">,
>(
  data: TData,
): TData =>
  data.displayName
    ? { ...data, displayName: data.displayName.trim() || null }
    : data

export type RichSystemContactField = (typeof richSystemContactFields)[number]

export function isRichSystemContactField(
  fieldName: string,
): fieldName is RichSystemContactField {
  return richSystemContactFields.includes(fieldName as RichSystemContactField)
}

type ContactWithInboxes = ContactModel & { contactInboxes: ContactInboxModel[] }

export type ContactAccessScope = {
  restrictToAssignedUserId?: string
  restrictToTeamIds?: string[]
}

export type ContactListScope = ContactListScopeType

class ContactService extends BaseService {
  createWithInbox = createContactWithInbox
  updateFieldsAndCustomFields = updateFieldsAndCustomFields
  list = listContacts
  count = countContacts
  listByCustomFieldValue = listByCustomFieldValue
  /**
   * Runs on every contact-addressed public request. Safe to cache: every
   * contact write path (update, delete, custom-field writes, tag writes)
   * invalidates `contacts:{id}`, and `withCache` never caches a negative
   * (undefined) result, so a not-yet-existing contact is never stuck
   * unresolvable.
   */
  async resolveIdByIdentifier(input: {
    workspaceId: string
    identifier: string
  }): Promise<string> {
    const { where } = parseContactIdentifier(input.identifier)
    const key = `contacts:${input.workspaceId}:identity:${input.identifier}`

    const id = await withCache(
      key,
      async () => {
        const contact = await contactRepository.findIdByIdentityWhere({
          workspaceId: input.workspaceId,
          ...where,
        })
        return contact?.id
      },
      {
        dynamicTags: (result) => (result ? [`contacts:${result}`] : undefined),
      },
    )

    if (!id) {
      throw notFoundException("Contact not found")
    }
    return id
  }
  async deleteAndRecord(ctx: {
    triggerSource: string
    workspaceId: string
    ids: string[]
    accessScope?: ContactAccessScope
  }): Promise<{ processedContactIds: string[]; skippedContactIds: string[] }> {
    const contacts = await contactService.delete(ctx)

    if (contacts.length > 0) {
      await dispatchAuditRecord({
        workspaceId: ctx.workspaceId,
        action: "delete",
        detail: `deleted contact${contacts.length > 1 ? "s" : ""} (${contacts.map((contact) => `#${contact.id}`).join(", ")})`,
      })
    }

    const occurredAt = new Date()
    for (const contact of contacts) {
      for (const contactInbox of contact.contactInboxes) {
        emit("analytics:dashboard", {
          eventType: "contact:deleted",
          workspaceId: ctx.workspaceId,
          contactId: contact.id,
          occurredAt,
          source: contactInbox.source,
          channel: contactInbox.channel,
          inboxId: contactInbox.inboxId,
          sourceId: contactInbox.sourceId,
          metadata: {
            triggerContext: {
              triggerSource: ctx.triggerSource,
              triggerHandler: "deleteContact",
              triggerType: "contact_deleted",
            },
          },
        })
      }
    }

    const processedSet = new Set(contacts.map((contact) => contact.id))
    return {
      processedContactIds: [...processedSet],
      skippedContactIds: ctx.ids.filter((id) => !processedSet.has(id)),
    }
  }

  async blockAndRecord(ctx: {
    workspaceId: string
    id: string
    accessScope?: ContactAccessScope
  }) {
    const contact = await contactService.block(ctx)

    // One event per inbox, like delete, so a channel/inbox filter attributes the
    // block; a contact without inboxes still records one unattributed event.
    // The block is already committed: a failed lookup must not fail it, only
    // leave the event unattributed.
    const contactInboxes = await contactInboxRepository
      .listAnalyticsAttributionByContact({
        workspaceId: ctx.workspaceId,
        contactId: contact.id,
      })
      .catch((err: unknown) => {
        logger.warn(
          { err, contactId: contact.id },
          "Block analytics attribution lookup failed; event stays unattributed",
        )
        return []
      })
    const occurredAt = contact.blockedAt ?? new Date()
    const attributions =
      contactInboxes.length > 0
        ? contactInboxes
        : [{ inboxId: null, channel: null, source: null, sourceId: null }]

    for (const attribution of attributions) {
      emit("analytics:dashboard", {
        eventType: "contact:blocked",
        workspaceId: ctx.workspaceId,
        contactId: contact.id,
        occurredAt,
        country: contact.country,
        channel: attribution.channel,
        inboxId: attribution.inboxId,
        source: attribution.source,
        sourceId: attribution.sourceId,
        metadata: {
          triggerContext: {
            triggerSource: "api",
            triggerHandler: "blockContactAction",
            triggerType: "contact_blocked",
            origin: "manual",
          },
        },
      })
    }
  }

  async unblockAndRecord(ctx: {
    workspaceId: string
    id: string
    accessScope?: ContactAccessScope
  }) {
    await contactService.unblock(ctx)
  }

  // ─── Legacy generic find (preserved for backward compat) ────────────────
  async findBy(props: {
    tx?: DatabaseClient
    where: Partial<{ id: string }>
  }): Promise<ContactModel | undefined> {
    const { tx = db, where } = props
    const key = `contacts:${JSON.stringify(where)}`

    return await withCache(
      key,
      async () => await tx.query.contactModel.findFirst({ where }),
      {
        dynamicTags: (result) =>
          result ? [`contacts:${result.id}`] : undefined,
      },
    )
  }

  // ─── Reads (cached) ──────────────────────────────────────────────────────
  async findById(props: {
    workspaceId: string
    id: string
    accessScope?: ContactAccessScope
    tx?: DatabaseClient
  }): Promise<ContactModel | undefined> {
    const { workspaceId, id, accessScope, tx = db } = props
    return await tx.query.contactModel.findFirst({
      where: withContactAccessScope({ id, workspaceId }, accessScope),
    })
  }

  async findByIdOrFail(props: {
    workspaceId: string
    id: string
    accessScope?: ContactAccessScope
    tx?: DatabaseClient
  }): Promise<ContactModel> {
    const contact = await this.findById(props)
    if (!contact) {
      throw notFoundException("Contact not found")
    }
    return contact
  }

  /**
   * The public-API "get full contact with relations" read — shared by
   * `get`/`create`/`upsert` in `contacts/api/public/crud.ts` so the
   * "findPublicById or 404" pair isn't repeated at each call site.
   */
  async findPublicContactOrFail(props: { workspaceId: string; id: string }) {
    const contact = await contactRepository.findPublicById(props)
    if (!contact) {
      throw notFoundException("Contact not found")
    }
    return contact
  }

  /**
   * The contact-detail read shared by the private `get-contact.query.ts`
   * adapter: applies `restrictToAssignedUserId` against
   * `conversation.assignedUserId` so that rule lives in one place, alongside
   * `withContactAccessScope`.
   */
  async findDetailOrFail(props: {
    workspaceId: string
    id: string
    accessScope?: ContactAccessScope
  }) {
    const { workspaceId, id, accessScope } = props
    const contact = await contactRepository.findDetailById({ workspaceId, id })

    if (!contact) {
      throw notFoundException("Contact not found")
    }

    if (!isContactWithinAccessScope(accessScope, contact.conversation)) {
      throw notFoundException("Contact not found")
    }

    return contact
  }

  async matchesContactFilter(props: {
    workspaceId: string
    contactId: string
    contactFilter: ContactFilterCriteriaInput
  }): Promise<boolean> {
    const { workspaceId, contactId, contactFilter } = props
    if (
      contactFilter.conditions.length > 0 &&
      !contactFilterHasPredicate(contactFilter, workspaceId)
    ) {
      return false
    }

    const where = buildContactWhere({
      workspaceId,
      contactFilter: await this.withWorkingHoursTimezone(
        workspaceId,
        contactFilter,
      ),
    })
    const match = await db.query.contactModel.findFirst({
      columns: { id: true },
      where: { ...where, id: contactId },
    })

    return Boolean(match)
  }

  /**
   * `isWithinWorkingHours` reads `now()` in the workspace timezone; resolve it
   * here (cached workspace row, same rule as routing) instead of looking the
   * zone up in SQL. Only paid when the filter actually uses the field.
   */
  private async withWorkingHoursTimezone(
    workspaceId: string,
    contactFilter: ContactFilterCriteriaInput,
  ): Promise<ContactFilterCriteriaInput> {
    const usesWorkingHours = contactFilter.conditions.some(
      (condition) =>
        (condition as { field?: string }).field === "isWithinWorkingHours",
    )
    if (!usesWorkingHours) {
      return contactFilter
    }
    const workspace = await workspaceService.find({
      where: { id: workspaceId },
    })
    return {
      ...contactFilter,
      workingHoursTimezone: resolveWorkingHoursTimezone(
        workspace ?? { id: workspaceId },
      ),
    }
  }

  // ─── Reads (NO cache — write-path only) ─────────────────────────────────
  async findManyByIds(props: {
    workspaceId: string
    ids: string[]
    accessScope?: ContactAccessScope
    tx?: DatabaseClient
  }): Promise<{ id: string }[]> {
    const { workspaceId, ids, accessScope, tx = db } = props
    return await tx.query.contactModel.findMany({
      where: withContactAccessScope(
        { workspaceId, id: { in: ids } },
        accessScope,
      ),
      columns: { id: true },
    })
  }

  async findByPhone(props: {
    workspaceId: string
    phoneNumber: string
  }): Promise<ContactModel | undefined> {
    return await db.query.contactModel.findFirst({
      where: { workspaceId: props.workspaceId, phoneNumber: props.phoneNumber },
    })
  }

  /**
   * The contact with this email, whatever its letter case (emails are stored as typed). `ILIKE`
   * without wildcards (they are escaped) keeps the trigram index of the column usable.
   */
  async findByEmail(props: {
    workspaceId: string
    email: string
  }): Promise<ContactModel | undefined> {
    const escaped = props.email.replace(/[\\%_]/g, "\\$&")
    return await db.query.contactModel.findFirst({
      where: {
        workspaceId: props.workspaceId,
        RAW: (table, { sql }) => sql`${table.email} ILIKE ${escaped}`,
      },
    })
  }

  /**
   * The contact whose phone is `phoneNumber` in any stored format, preferring
   * the format as given, then digits only, then `+digits`. One query.
   */
  async findByPhoneVariants(props: {
    workspaceId: string
    phoneNumber: string
  }): Promise<ContactModel | undefined> {
    const workspace = await workspaceService.find({
      where: { id: props.workspaceId },
    })
    const { candidates, accepts } = phoneMatcher(
      props.phoneNumber,
      workspace?.targetCountry,
    )
    if (candidates.length === 0) {
      return
    }
    const rows = (
      await db.query.contactModel.findMany({
        where: {
          workspaceId: props.workspaceId,
          phoneNumber: { in: candidates },
        },
      })
    ).filter((row) => accepts(row.phoneNumber))
    // The closest format wins: as given, then digits, `+digits`, then E.164
    // and the national forms.
    for (const candidate of candidates) {
      const match = rows.find((row) => row.phoneNumber === candidate)
      if (match) {
        return match
      }
    }
    return
  }

  // ─── Writes ──────────────────────────────────────────────────────────────
  async insert(props: {
    workspaceId: string
    data: Omit<ContactWriteData, "blockedAt" | "emailOptIn" | "smsOptIn"> &
      Record<string, unknown>
    tx?: DatabaseClient
  }): Promise<ContactModel> {
    const { workspaceId, data, tx = db } = props
    // `smsOptIn` is consent: only `setSmsOptIn` may write it, so strip it even
    // when it arrives through the untyped `Record<string, unknown>` part.
    const { smsOptIn: _smsOptIn, ...safeData } = data
    const [contact] = await tx
      .insert(contactModel)
      .values({
        id: createId(),
        workspaceId,
        ...withTrimmedDisplayName(safeData),
      })
      .returning()
    await this.invalidate({ workspaceId })
    return contact
  }

  async update(
    ctx: { workspaceId: string; id: string; accessScope?: ContactAccessScope },
    data: ContactProfileWriteData,
    tx: DatabaseClient = db,
  ): Promise<ContactModel> {
    return await this.writeContact(ctx, data, null, tx)
  }

  /**
   * `update` for a write that may set the phone or the email. `provenance` says
   * where the value came from; a value a customer gave or a member entered is a
   * `contactInfoProvided` occurrence, stored in the same transaction as the write.
   */
  async updateWithInfo(
    ctx: { workspaceId: string; id: string; accessScope?: ContactAccessScope },
    data: ContactWriteData,
    provenance: ContactInfoProvenance,
    tx: DatabaseClient = db,
    afterCommit?: AfterCommit,
  ): Promise<ContactModel> {
    return await this.writeContact(ctx, data, provenance, tx, afterCommit)
  }

  private async writeContact(
    ctx: { workspaceId: string; id: string; accessScope?: ContactAccessScope },
    rawData: ContactWriteData,
    provenance: ContactInfoProvenance | null,
    tx: DatabaseClient,
    afterCommit?: AfterCommit,
  ): Promise<ContactModel> {
    const data = withTrimmedDisplayName(rawData)
    const ownsTransaction = tx === db
    const existing = await this.findByIdOrFail({
      workspaceId: ctx.workspaceId,
      id: ctx.id,
      accessScope: ctx.accessScope,
      tx,
    })
    const updated = await writeContactInfo({
      workspaceId: ctx.workspaceId,
      contactId: ctx.id,
      before: existing,
      provenance,
      tx,
      afterCommit,
      intended: {
        phoneNumber: data.phoneNumber ?? existing.phoneNumber,
        email: data.email ?? existing.email,
      },
      write: async (client) => {
        const [row] = await client
          .update(contactModel)
          .set({
            ...data,
            ...phoneClearMarkerPatch(data.phoneNumber, provenance),
          })
          .where(eq(contactModel.id, ctx.id))
          .returning()
        return row
      },
    })
    if (!updated) {
      throw notFoundException("Contact not found")
    }
    await this.invalidate({ workspaceId: ctx.workspaceId, ids: [ctx.id] })
    if (data.avatar && data.avatar !== existing.avatar) {
      await scheduleAvatarOptimization({
        workspaceId: ctx.workspaceId,
        contactId: ctx.id,
        avatar: data.avatar,
      })
    }
    if (ownsTransaction) {
      await emitContactInfoChangeEvents(
        ctx.workspaceId,
        ctx.id,
        existing,
        updated,
      )
    }
    return updated
  }

  /**
   * Conditional write closing the TOCTOU race a plain read-then-`update`
   * leaves open: checking `hasEmptyProfileName` and then calling `update`
   * has a window between the two where a concurrent write (an operator
   * edit, or another refresh attempt) can fill the name and get silently
   * overwritten. This folds the "firstName, lastName and displayName are all
   * still empty" predicate into the UPDATE's own WHERE clause — matching
   * `hasEmptyProfileName`'s semantics exactly (NULL or whitespace-only
   * counts as empty) — so the write only lands if the row still qualifies
   * at the instant of the write. Returns `undefined` when zero rows matched
   * (the name was filled concurrently) instead of throwing, so callers can
   * distinguish "raced, skip" from "wrote".
   *
   * `accessScope` authorization is handled the same way `update()` handles
   * it: via the `findByIdOrFail` read below, which throws if the contact is
   * outside the caller's scope. Unlike the name predicate, accessScope has
   * no race to close here, so it is not folded into the WHERE.
   */
  async updateIfProfileNameEmpty(
    ctx: { workspaceId: string; id: string; accessScope?: ContactAccessScope },
    rawData: ContactProfileWriteData,
    tx: DatabaseClient = db,
  ): Promise<ContactModel | undefined> {
    const data = withTrimmedDisplayName(rawData)
    const ownsTransaction = tx === db
    const existing = await this.findByIdOrFail({
      workspaceId: ctx.workspaceId,
      id: ctx.id,
      accessScope: ctx.accessScope,
      tx,
    })

    const [updated] = await tx
      .update(contactModel)
      .set(data)
      .where(
        and(
          eq(contactModel.id, ctx.id),
          eq(contactModel.workspaceId, ctx.workspaceId),
          nameEmptySql(),
        ),
      )
      .returning()

    if (!updated) {
      return
    }

    await this.invalidateAfterCommittedWrite(ctx)
    if (data.avatar && data.avatar !== existing.avatar) {
      await scheduleAvatarOptimization({
        workspaceId: ctx.workspaceId,
        contactId: ctx.id,
        avatar: data.avatar,
      })
    }
    if (ownsTransaction) {
      await emitContactInfoChangeEvents(
        ctx.workspaceId,
        ctx.id,
        existing,
        updated,
      )
    }
    return updated
  }

  /**
   * The one guarded write of a channel's names (`namesNotEditedSql` sits in the
   * UPDATE itself, so a member's concurrent edit wins). `guessedOnly` and
   * `guardInWhere` reject the whole write when the guard fails; otherwise only
   * the name assignments are guarded. Details fill only empty fields; `avatar`
   * replaces the stored picture only while it still equals `seen`. A scoped read
   * enforces `accessScope`. `undefined` means no row was written.
   */
  async updateProfileUnlessNamesEdited(
    ctx: { workspaceId: string; id: string; accessScope?: ContactAccessScope },
    input: {
      update: Omit<ContactProfileUpdate, "avatar">
      mode: NameGuardMode
      avatar?: { value: string | null; seen: string | null }
      /** Only the automatic names-only write: names the guard refuses match no row. */
      guardInWhere?: boolean
    },
  ): Promise<ContactModel | undefined> {
    const { update, mode, avatar } = input
    if (!(await this.findById(ctx))) {
      return
    }
    const guard = namesNotEditedSql(update, mode)
    const guardInWhere = mode === "guessedOnly" || input.guardInWhere === true
    // The caller passes the column, or `nullif(column, '')` for a text column
    // cleared to "" (the field update keeps that), which is empty too.
    const fillIfEmpty = (current: SQL | AnyColumn, value?: string | null) =>
      value ? sql`coalesce(${current}, ${value})` : undefined
    const [updated] = await db
      .update(contactModel)
      .set({
        // Where the guard is the WHERE clause, every matched row passes it.
        ...guardedNameAssignments(update, guardInWhere ? undefined : guard),
        ...(avatar && {
          avatar: sql`CASE WHEN ${contactModel.avatar} IS NOT DISTINCT FROM ${avatar.seen} THEN ${avatar.value} ELSE ${contactModel.avatar} END`,
        }),
        gender: fillIfEmpty(contactModel.gender, update.gender),
        locale: fillIfEmpty(
          sql`nullif(${contactModel.locale}, '')`,
          update.locale,
        ),
        timezone: fillIfEmpty(
          sql`nullif(${contactModel.timezone}, '')`,
          update.timezone,
        ),
      })
      .where(
        and(
          eq(contactModel.id, ctx.id),
          eq(contactModel.workspaceId, ctx.workspaceId),
          guardInWhere ? guard : undefined,
        ),
      )
      .returning()
    if (!updated) {
      return
    }
    await this.invalidateAfterCommittedWrite(ctx)
    if (avatar?.value && updated.avatar === avatar.value) {
      await scheduleAvatarOptimization({
        workspaceId: ctx.workspaceId,
        contactId: ctx.id,
        avatar: avatar.value,
      })
    }
    return updated
  }

  /**
   * Writes the details only while gender, locale and timezone are all still
   * NULL, decided inside the UPDATE so a concurrent operator edit wins.
   * `undefined` when one of them was known by then, or the contact is gone or
   * outside the caller's scope.
   */
  async fillEmptyProfileDetails(
    ctx: { workspaceId: string; id: string; accessScope?: ContactAccessScope },
    details: Partial<Pick<ContactModel, "gender" | "locale" | "timezone">>,
  ): Promise<ContactModel | undefined> {
    if (!(await this.findById(ctx))) {
      return
    }
    const [updated] = await db
      .update(contactModel)
      .set(details)
      .where(
        and(
          eq(contactModel.id, ctx.id),
          eq(contactModel.workspaceId, ctx.workspaceId),
          isNull(contactModel.gender),
          isNull(contactModel.locale),
          isNull(contactModel.timezone),
        ),
      )
      .returning()
    if (updated) {
      await this.invalidate({ workspaceId: ctx.workspaceId, ids: [ctx.id] })
    }
    return updated
  }

  /**
   * Adopt a channel-reported phone transition without overwriting a concurrent
   * operator or message update. Eligibility uses digit equality, while the
   * write guards the exact stored value observed by this method.
   */
  async adoptPhoneNumberIfSafe(props: {
    workspaceId: string
    id: string
    previousPhone?: string
    newPhone: string
  }): Promise<ContactModel | undefined> {
    const adoption = await this.adoptPhoneNumberIfSafeInTransaction(props, db)
    if (!adoption || "suppressed" in adoption) {
      return
    }
    await this.finalizePhoneNumberAdoption({
      workspaceId: props.workspaceId,
      id: props.id,
      ...adoption,
    })
    return adoption.updated
  }

  async adoptPhoneNumberIfSafeInTransaction(
    props: {
      workspaceId: string
      id: string
      previousPhone?: string
      newPhone: string
    },
    tx: DatabaseClient,
  ): Promise<
    | { existing: ContactModel; updated: ContactModel }
    // The empty profile phone was cleared on purpose: the identity change is
    // fine, only the profile phone stays unwritten.
    | { suppressed: true }
    | undefined
  > {
    const existing = await this.findByIdOrFail({
      workspaceId: props.workspaceId,
      id: props.id,
      tx,
    })
    const storedPhone = existing.phoneNumber
    // An empty phone is filled only by the shared rule (`phoneAutoFillableSql`):
    // `''` is an older member clear, and the marker a recorded one.
    if (!storedPhone && (storedPhone === "" || existing.phoneNumberClearedAt)) {
      return { suppressed: true }
    }
    const canAdopt =
      !storedPhone ||
      (props.previousPhone !== undefined &&
        digitsOnly(storedPhone) === digitsOnly(props.previousPhone))
    if (!canAdopt) {
      return
    }

    const phoneNumber = resolveAdoptedPhone(storedPhone, props.newPhone)
    if (!phoneNumber) {
      // The new identity is not a phone: the identity change stands, the empty
      // profile phone stays unwritten.
      return { suppressed: true }
    }
    const exactStoredPhoneGuard =
      storedPhone === null
        ? isNull(contactModel.phoneNumber)
        : eq(contactModel.phoneNumber, storedPhone)
    const [updated] = await tx
      .update(contactModel)
      .set({ phoneNumber })
      .where(
        and(
          eq(contactModel.id, props.id),
          eq(contactModel.workspaceId, props.workspaceId),
          exactStoredPhoneGuard,
          // Filling an empty phone never overrides a clear made on purpose,
          // nor refills a phone the contact once had (a capture row).
          storedPhone ? undefined : phoneAutoFillableSql("Contact"),
        ),
      )
      .returning()

    if (!updated) {
      if (!storedPhone) {
        // Zero rows because a clear landed after the read above?
        const current = await this.findByIdOrFail({
          workspaceId: props.workspaceId,
          id: props.id,
          tx,
        })
        if (!current.phoneNumber) {
          return { suppressed: true }
        }
      }
      return
    }

    return { existing, updated }
  }

  /**
   * The fields a history read may still fill, per contact inbox, in one query.
   * A contact inbox with nothing to fill (or outside this workspace and inbox)
   * is absent from the map.
   */
  async findEnrichableContactInfo(props: {
    workspaceId: string
    inboxId: string
    contactInboxIds: string[]
  }): Promise<Map<string, ContactInfoGaps>> {
    const rows = await contactRepository.findEnrichableContactInfo(props)
    return new Map(
      rows
        .filter((row) => row.phoneNumber || row.email)
        .map((row) => [
          row.contactInboxId,
          { phoneNumber: row.phoneNumber, email: row.email },
        ]),
    )
  }

  /**
   * Fills a phone the contact never had (NULL, no clear marker, no phone
   * capture: `phoneAutoFillableSql`, the rule the identity-phone backfill
   * shares; `''` is an older member clear and stays) with one guarded UPDATE and
   * no read: `existing` is the
   * row the caller already holds. A phone written in between (a member's edit,
   * a message) makes the guard miss, so it always wins. The phone is the
   * channel's own identity, not something the customer provided or changed, so
   * this only invalidates the cache and emits nothing (no `contactInfoUpdated`: a
   * Trigger on it with `sendMetaCapiEvent` is the Lead rule's duplicate), as creating a contact with a phone
   * emits only `contactCreated`.
   */
  async fillEmptyPhoneNumber(props: {
    workspaceId: string
    existing: Pick<ContactModel, "id">
    phoneNumber: string
  }): Promise<ContactModel | undefined> {
    const updated = await contactRepository.fillEmptyPhone({
      workspaceId: props.workspaceId,
      id: props.existing.id,
      phoneNumber: props.phoneNumber,
    })
    if (!updated) {
      return
    }
    await this.invalidate({
      workspaceId: props.workspaceId,
      ids: [props.existing.id],
    })
    return updated
  }

  async finalizePhoneNumberAdoption(props: {
    workspaceId: string
    id: string
    existing: ContactModel
    updated: ContactModel
  }): Promise<void> {
    await this.invalidate({ workspaceId: props.workspaceId, ids: [props.id] })
    // Filling an empty phone is the channel's own identity, as in
    // `fillEmptyPhoneNumber`: no `contactInfoUpdated` (it fires fake Meta Lead
    // triggers). Only a change from one phone to another is a real update.
    if (!props.existing.phoneNumber) {
      return
    }
    await emitContactInfoChangeEvents(
      props.workspaceId,
      props.id,
      props.existing,
      props.updated,
    )
  }

  /**
   * Conditional write for the flow-step broadcast subscribe/unsubscribe
   * handlers. Subscribing keeps the `isNull(broadcastSubscribedAt)` idempotency
   * guard folded into the WHERE (matches the pre-migration worker behavior);
   * unsubscribing has no such guard since it is always safe to re-clear.
   */
  async setBroadcastSubscription(ctx: {
    workspaceId: string
    id: string
    subscribed: boolean
  }): Promise<ContactModel | undefined> {
    const [updated] = await db
      .update(contactModel)
      .set({ broadcastSubscribedAt: ctx.subscribed ? new Date() : null })
      .where(
        and(
          eq(contactModel.id, ctx.id),
          eq(contactModel.workspaceId, ctx.workspaceId),
          ctx.subscribed
            ? isNull(contactModel.broadcastSubscribedAt)
            : undefined,
        ),
      )
      .returning()

    if (!updated) {
      return
    }

    await this.invalidate({ workspaceId: ctx.workspaceId, ids: [ctx.id] })
    return updated
  }

  async block(ctx: {
    workspaceId: string
    id: string
    accessScope?: ContactAccessScope
  }): Promise<ContactModel> {
    return await this.update(ctx, { blockedAt: new Date() })
  }

  async unblock(ctx: {
    workspaceId: string
    id: string
    accessScope?: ContactAccessScope
  }): Promise<ContactModel> {
    return await this.update(ctx, { blockedAt: null })
  }

  async setRichSystemFieldByKey(input: {
    workspaceId: string
    contactId: string
    fieldName: RichSystemContactField
    value: string
    /** Where the value came from, when the field is the phone or the email. */
    provenance: ContactInfoProvenance
    /**
     * The caller means a blank phone as a deliberate erase (an agent set it to
     * empty): it takes the unset path, so it is recorded as a clear and the
     * identity fill never refills it. Without it a blank value is written as
     * given, like an imported blank.
     */
    blankPhoneClears?: boolean
    tx?: DatabaseClient
    /** Runs the callback after `tx` commits (see `updateWithInfo`). */
    afterCommit?: AfterCommit
  }): Promise<ContactModel> {
    const {
      workspaceId,
      contactId,
      fieldName,
      value,
      provenance,
      tx = db,
      afterCommit,
    } = input
    if (
      input.blankPhoneClears &&
      (fieldName === "phone" || fieldName === "phone_number") &&
      !value.trim()
    ) {
      return await this.unsetRichSystemFieldByKey({
        workspaceId,
        contactId,
        fieldName,
        tx,
      })
    }
    return await this.updateWithInfo(
      { workspaceId, id: contactId },
      richSystemFieldToContactData(fieldName, value),
      provenance,
      tx,
      afterCommit,
    )
  }

  /**
   * Writes several rich system fields in ONE update. Fields are applied in key
   * order and later ones win where they overlap (`full_name` after `first_name`
   * sets both name columns), exactly as sequential `setRichSystemFieldByKey`
   * calls would — but without a read-modify-write and event round trip each.
   */
  async applyRichSystemFields(input: {
    workspaceId: string
    contactId: string
    fields: Partial<Record<RichSystemContactField, string>>
    /** Where the values came from, when they include the phone or the email. */
    provenance: ContactInfoProvenance
    tx?: DatabaseClient
  }): Promise<ContactModel | null> {
    const { workspaceId, contactId, fields, provenance, tx = db } = input
    const data = mergeRichSystemFields(fields)
    if (Object.keys(data).length === 0) {
      return null
    }
    return await this.updateWithInfo(
      { workspaceId, id: contactId },
      data,
      provenance,
      tx,
    )
  }

  async unsetRichSystemFieldByKey(input: {
    workspaceId: string
    contactId: string
    fieldName: RichSystemContactField
    tx?: DatabaseClient
  }): Promise<ContactModel> {
    const { workspaceId, contactId, fieldName, tx = db } = input
    return await this.updateWithInfo(
      { workspaceId, id: contactId },
      richSystemFieldToContactData(fieldName, null),
      "erased",
      tx,
    )
  }

  async unblockIfBlocked(
    ctx: { workspaceId: string; id: string },
    contact?: ContactModel | null,
  ): Promise<ContactModel | null> {
    const current = contact ?? (await this.findById(ctx))
    if (!current?.blockedAt) {
      return null
    }
    return await this.unblock(ctx)
  }

  async delete(props: {
    workspaceId: string
    ids: string[]
    accessScope?: ContactAccessScope
  }): Promise<ContactWithInboxes[]> {
    const { workspaceId, ids, accessScope } = props
    const contacts = await db.query.contactModel.findMany({
      where: withContactAccessScope(
        { workspaceId, id: { in: ids } },
        accessScope,
      ),
      with: { contactInboxes: true },
    })

    if (contacts.length === 0) {
      return []
    }

    // Fetched directly (not via the `conversation` "one" relation) because a
    // contact can own multiple Conversation rows.
    const conversations = await db
      .select({
        id: conversationModel.id,
        contactId: conversationModel.contactId,
      })
      .from(conversationModel)
      .where(
        inArray(
          conversationModel.contactId,
          contacts.map((c) => c.id),
        ),
      )
    const conversationIdsByContact = new Map<string, string[]>()
    for (const conversation of conversations) {
      const list = conversationIdsByContact.get(conversation.contactId) ?? []
      list.push(conversation.id)
      conversationIdsByContact.set(conversation.contactId, list)
    }

    // Message/Attachment no longer cascade from Contact (compressed TimescaleDB
    // hypertables), so each chunk atomically records tombstones in
    // MessageCleanup before deleting the contacts. Chunks are deliberately NOT
    // wrapped in one outer transaction: each chunk stays bounded, and a
    // mid-batch failure leaves every committed chunk with its tombstones.
    for (let i = 0; i < contacts.length; i += CONTACT_DELETE_CHUNK_SIZE) {
      const chunk = contacts.slice(i, i + CONTACT_DELETE_CHUNK_SIZE)
      const entries = chunk.flatMap((contact) =>
        contact.contactInboxes.map((contactInbox) => ({
          contactId: contact.id,
          contactInboxId: contactInbox.id,
          inboxId: contactInbox.inboxId,
          sourceId: contactInbox.sourceId,
          conversationIds: conversationIdsByContact.get(contact.id) ?? [],
        })),
      )

      await db.transaction(async (tx) => {
        const contactIds = chunk.map((contact) => contact.id)
        await contactInboxPostService.deleteForContacts({
          contactIds,
          tx,
          workspaceId,
        })
        await contactActivityService.deleteForContacts({
          contactIds,
          tx,
          workspaceId,
        })
        // The contacts are already locked FOR UPDATE and the workspace fence is
        // held (taken by the activity delete above), so no lock is re-taken.
        await contactInfoCaptureRepository.deleteByContactIds(
          { contactIds, workspaceId },
          tx,
        )
        await advertisingAttributionFactRepository.deleteByContactIds(
          { contactIds, workspaceId },
          tx,
        )
        // Lead tombstones and scrub, before the delete nulls the leads' contact link: a
        // lead the person asked us to forget is never stored again when its network
        // redelivers it. Same transaction, so a failure keeps the contact.
        // A build older than the maintenance floor must not erase: it would not invalidate
        // the exports (a refusal aborts this whole transaction and keeps the contact).
        await assertLeadCapability(tx, "maintenance")
        await adsLeadErasureRepository.eraseForContacts(
          { contactIds, workspaceId },
          tx,
        )
        await messageCleanupService.record({ workspaceId, entries, tx })
        await tx
          .delete(contactModel)
          .where(inArray(contactModel.id, contactIds))
        // Pipeline history outlives the contact (it has no FK) for analytics;
        // only the item titles that may name the contact are cleared. After
        // the delete: its item cascade waited for any writer holding an item
        // lock, so history that writer added is cleared too.
        await pipelineActivityRepository.scrubContactTitles(
          { workspaceId, contactIds: chunk.map((contact) => contact.id) },
          tx,
        )
      })
    }

    await this.invalidate({
      workspaceId,
      ids: contacts.map((c) => c.id),
    })

    await this.releaseQuotaForDeletedContacts({ workspaceId, contacts })

    return contacts
  }

  /**
   * Best-effort quota release for contacts just deleted. `contacts` is
   * released for every deleted contact; `mac` is released only for a contact
   * that has a `ContactActiveMonthly` row for the CURRENT billing period —
   * releasing `mac` for a contact that was never MAC-active this period would
   * over-release the pool. Never blocks/rolls back the delete: the nightly
   * reconcile self-heals if this fails.
   */
  private async releaseQuotaForDeletedContacts(props: {
    workspaceId: string
    contacts: ContactWithInboxes[]
  }): Promise<void> {
    const { workspaceId, contacts } = props
    try {
      const workspace = await workspaceService.find({
        where: { id: workspaceId },
      })
      if (!workspace) {
        return
      }

      const quota = await userQuotaService.getForUser(workspace.ownerId)
      let macActiveContactCount = 0
      if (quota?.periodStart) {
        const { start: periodStart } = eventUsageMonth(
          new Date(),
          toUsageAccount(quota, quota.periodStart),
        )
        const contactInboxIds = contacts.flatMap((contact) =>
          contact.contactInboxes.map((contactInbox) => contactInbox.id),
        )
        const activeContactInboxIds =
          await macAnalyticsService.getActiveContactInboxIds({
            workspaceId,
            periodStart,
            contactInboxIds,
          })
        macActiveContactCount = contacts.filter((contact) =>
          contact.contactInboxes.some((contactInbox) =>
            activeContactInboxIds.has(contactInbox.id),
          ),
        ).length
      }

      await quotaEnforcementService.releaseBy({
        userId: workspace.ownerId,
        metric: "contacts",
        count: contacts.length,
      })
      // Display-only breakdown, mirroring the `contacts`/`mac` release above.
      // Never let a failure here affect the authoritative counters.
      await workspaceUsageService
        .decrement(workspaceId, "contacts", contacts.length)
        .catch((usageErr) => {
          logger.warn(
            { err: usageErr, workspaceId },
            "contact delete: workspace usage contacts decrement failed",
          )
        })

      if (macActiveContactCount > 0) {
        await quotaEnforcementService.releaseBy({
          userId: workspace.ownerId,
          metric: "mac",
          count: macActiveContactCount,
        })
        await workspaceUsageService
          .decrement(workspaceId, "mac", macActiveContactCount)
          .catch((usageErr) => {
            logger.warn(
              { err: usageErr, workspaceId },
              "contact delete: workspace usage mac decrement failed",
            )
          })
      }
    } catch (err) {
      logger.warn({ err, workspaceId }, "contact delete: quota release failed")
    }
  }

  // ─── Cache ───────────────────────────────────────────────────────────────
  async invalidate(props: {
    workspaceId: string
    ids?: string[]
  }): Promise<void> {
    const tags = [
      "contacts",
      `contacts:${props.workspaceId}`,
      ...(props.ids?.map((id) => `contacts:${id}`) ?? []),
    ]
    await this.invalidateCacheTags(tags)
  }

  /**
   * Cache drop for a write that is already committed (a profile refresh, a
   * phone or email filled from messages). The row is written, so a Redis
   * failure must not reach the caller: it would discard what the row now holds
   * (an avatar) or retry a write that is done. The stale entry expires on its
   * own with the cache TTL (24 hours by default).
   */
  async invalidateAfterCommittedWrite(ctx: {
    workspaceId: string
    id: string
  }): Promise<void> {
    await this.invalidate({
      workspaceId: ctx.workspaceId,
      ids: [ctx.id],
    }).catch((err) => {
      logger.warn(
        { err, workspaceId: ctx.workspaceId, contactId: ctx.id },
        "contact written but its cache could not be invalidated",
      )
    })
  }

  /**
   * Drops one contact's cached reads (`contacts:{id}`) and leaves the
   * workspace-wide list caches alone: for a write that changes fields of that
   * contact only.
   */
  async invalidateCachedContact(contactId: string): Promise<void> {
    await this.invalidateCacheTags([`contacts:${contactId}`])
  }

  async upsertByIdentifier(props: {
    workspaceId: string
    identifier: string
    data: Omit<ContactWriteData, "blockedAt" | "emailOptIn" | "smsOptIn">
    source: ContactSource
    avatar?: string
    /** `false` for a member without `emailAndPhone`; omitted means unscoped. */
    canViewEmailAndPhone?: boolean
  }): Promise<{ contact: ContactModel; isNew: boolean }> {
    const { workspaceId, identifier, data, source, avatar } = props

    const { prefix, value, where } = parseContactIdentifier(identifier)
    const whereClause = { workspaceId, ...where }

    const existing = await db.query.contactModel.findFirst({
      where: whereClause,
      columns: {
        id: true,
        firstName: true,
        lastName: true,
        displayName: true,
        fullName: true,
      },
    })

    // A `phone:` / `email:` identifier that creates a contact is a write too.
    assertMayWriteEmailAndPhone({
      canViewEmailAndPhone: props.canViewEmailAndPhone,
      submitted: existing
        ? data
        : {
            ...data,
            ...(prefix === "phone" && { phoneNumber: value }),
            ...(prefix === "email" && { email: value }),
          },
      mode: existing ? "update" : "create",
    })

    if (existing) {
      const avatarPath = avatar
        ? await this.resolveAvatarPath(avatar, workspaceId, existing.id)
        : undefined
      // The same rule as the field update: a full name that only echoes the
      // name already shown is not stored, so it cannot freeze it; the stored
      // one rides along with the parts this write sets.
      const { displayName: submittedFullName, ...otherData } = data
      const fullNameWrite =
        submittedFullName === undefined
          ? {}
          : resolveFullNameWrite({
              submittedFullName: submittedFullName ?? "",
              existing,
              hasChangedPart:
                (data.firstName !== undefined &&
                  data.firstName !== existing.firstName) ||
                (data.lastName !== undefined &&
                  data.lastName !== existing.lastName),
              hasOtherWrite:
                Object.keys(otherData).length > 0 || avatarPath !== undefined,
            })
      const write = {
        ...otherData,
        ...fullNameWrite,
        ...(avatarPath !== undefined && { avatar: avatarPath }),
      }
      // Nothing left to write (an echoed full name alone): an UPDATE with no
      // columns is an error, so the contact is returned as stored.
      const contact =
        Object.keys(write).length > 0
          ? await this.updateWithInfo(
              { workspaceId, id: existing.id },
              write,
              "operatorEntered",
            )
          : await this.findByIdOrFail({ workspaceId, id: existing.id })
      return { contact, isNew: false }
    }

    if (prefix === "id") {
      throw notFoundException("Contact not found")
    }

    const phoneNumber =
      data.phoneNumber ?? (prefix === "phone" ? value : undefined)
    if (phoneNumber) {
      const phoneConflict = await db.query.contactModel.findFirst({
        where: { workspaceId, phoneNumber },
        columns: { id: true },
      })
      if (phoneConflict) {
        throw new ChatbotXException(
          "Phone number already exists",
          "phoneExists",
          422,
        )
      }
    }

    const workspace = await workspaceService.find({
      where: { id: workspaceId },
    })
    if (!workspace) {
      throw notFoundException("Workspace not found")
    }

    const inbox = await findOrFail({
      table: inboxModel,
      where: { workspaceId, channel: channelTypes.enum.webchat },
      message: "Inbox not found",
    })

    const identifierData =
      prefix === "phone" ? { phoneNumber: value } : { email: value }

    // This is a passive upsert (no message activity): it must not gate on or
    // consume MAC. Only the info-only `contacts` metric is bumped.
    const { contact, contactInbox } =
      await quotaEnforcementService.createContactWithoutMac({
        ownerId: workspace.ownerId,
        workspaceId,
        create: async (tx) => {
          const newContact = await this.insert({
            workspaceId,
            data: { ...identifierData, ...data },
            tx,
          })

          const [newContactInbox] = await tx
            .insert(contactInboxModel)
            .values({
              originalContactId: newContact.id,
              contactId: newContact.id,
              inboxId: inbox.id,
              channel: channelTypes.enum.webchat,
              source,
              sourceId: createId(),
            })
            .returning()
          if (!newContactInbox) {
            throw new ChatbotXException("Contact inbox not found")
          }

          // No cancelByInboxSource here: this path mints a fresh random sourceId,
          // so it can never collide with a MessageCleanup tombstone.
          await tx.insert(conversationModel).values({
            workspaceId,
            contactId: newContact.id,
            id: createId(),
          })

          return { contact: newContact, contactInbox: newContactInbox }
        },
      })

    if (avatar) {
      const avatarPath = await this.resolveAvatarPath(
        avatar,
        workspaceId,
        contact.id,
      )
      await this.update({ workspaceId, id: contact.id }, { avatar: avatarPath })
    }

    await emitContactCreated(
      workspaceId,
      contact.id,
      contact.firstName || undefined,
      contact.phoneNumber || undefined,
      contact.email || undefined,
      contactInbox.id,
    )

    emit("analytics:dashboard", {
      eventType: "contact:created",
      workspaceId,
      contactId: contactInbox.id,
      occurredAt: contact.createdAt,
      source: contactInbox.source,
      sourceId: contactInbox.sourceId,
      channel: inbox.channel,
      inboxId: inbox.id,
      metadata: {
        triggerContext: {
          triggerSource: "api",
          triggerHandler: "upsertContact",
          triggerType: "contact_created",
        },
      },
    })

    return { contact, isNew: true }
  }

  private async resolveAvatarPath(
    avatar: string,
    workspaceId: string,
    contactId: string,
  ): Promise<string> {
    if (!avatar.startsWith("http")) {
      return avatar
    }
    const uploaded = await uploadFileFromUrl(
      avatar,
      `public/space/${workspaceId}/contacts/${contactId}/avatar/${createId()}`,
    )
    return uploaded.originPath
  }

  /**
   * Coexist history sync: date each contact from the oldest message the sync
   * found for them (the first time they chatted with the page) instead of
   * from the moment the sync created the row. Backdate-only; see
   * `contactRepository.backdateCreatedAt`.
   */
  async backdateCreatedAt(props: {
    workspaceId: string
    rows: { contactId: string; createdAt: Date }[]
  }): Promise<void> {
    const { workspaceId, rows } = props
    if (rows.length === 0) {
      return
    }
    // Only contacts the statement really moved get a cache round trip: a
    // replayed coexist chunk changes nothing and must cost nothing in Redis.
    const changedIds = await contactRepository.backdateCreatedAt(
      rows.map((row) => ({ ...row, workspaceId })),
    )
    if (changedIds.length === 0) {
      return
    }
    await this.invalidate({ workspaceId, ids: [...new Set(changedIds)] })
  }

  async unsubscribeEmail(cid: string) {
    await db
      .update(contactModel)
      .set({ emailOptIn: false })
      .where(eq(contactModel.id, cid))
    await invalidateCacheByTags([`contacts:${cid}`])
  }

  /**
   * Thin flow-step flag write (email verified / opt-in / opt-out). Skips the
   * pre-read and `emitContactInfoChangeEvents` that `update()` performs — this
   * is a hot flow-step path and those steps never emitted before — but DOES
   * invalidate the contact cache, which the raw `db.update` this replaces did
   * NOT do. That cache invalidation is a deliberate bug fix; call it out in
   * the PR body. Do not route through `update()` (adds `findByIdOrFail` +
   * `emitContactInfoChangeEvents` on this hot step).
   */
  async setFlowFlags(
    ctx: { workspaceId: string; id: string },
    data: Partial<Pick<ContactModel, "emailVerified" | "emailOptIn">>,
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(contactModel)
      .set(data)
      .where(
        and(
          eq(contactModel.id, ctx.id),
          eq(contactModel.workspaceId, ctx.workspaceId),
        ),
      )
    await this.invalidate({ workspaceId: ctx.workspaceId, ids: [ctx.id] })
  }

  /**
   * The single consent writer for `Contact.smsOptIn`. Only `flowStep`,
   * `keyword` and `publicApi` may write `true`; `carrierOptOut` may only write
   * `false`. An unchanged value writes nothing. The read and the conditional
   * write both run on `tx`, so a caller holding a transaction stays atomic.
   */
  async setSmsOptIn(
    input: {
      workspaceId: string
      id: string
      value: boolean
      source: SmsOptInSource
      actor?: { userId?: string | null; apiTokenId?: string | null }
    },
    tx: DatabaseClient = db,
  ): Promise<{ previous: boolean; current: boolean }> {
    const { workspaceId, id, value, source, actor } = input
    if (value && source === "carrierOptOut") {
      throw new Error("A carrier opt-out cannot set smsOptIn to true")
    }
    const [row] = await tx
      .select({ smsOptIn: contactModel.smsOptIn })
      .from(contactModel)
      .where(
        and(eq(contactModel.id, id), eq(contactModel.workspaceId, workspaceId)),
      )
      .limit(1)
    if (!row) {
      throw notFoundException("Contact not found")
    }
    const previous = row.smsOptIn
    if (previous === value) {
      return { previous, current: value }
    }
    // The previous value is in the WHERE so two concurrent writers cannot both
    // report the same transition.
    const updated = await tx
      .update(contactModel)
      .set({ smsOptIn: value })
      .where(
        and(
          eq(contactModel.id, id),
          eq(contactModel.workspaceId, workspaceId),
          eq(contactModel.smsOptIn, previous),
        ),
      )
      .returning({ id: contactModel.id })
    if (updated.length === 0) {
      return { previous, current: value }
    }
    await this.invalidate({ workspaceId, ids: [id] })
    if (source === "publicApi") {
      logger.info(
        {
          audit: "contact.smsOptIn",
          workspaceId,
          contactId: id,
          old: previous,
          new: value,
          actor,
        },
        "SMS opt-in changed via API",
      )
    }
    return { previous, current: value }
  }

  /**
   * Opts out every opted-in contact of the workspace whose phone is
   * `phoneNumber`, in any stored format (as given, digits only, `+digits`).
   * One phone is one person: a STOP texted from it, or a carrier opt-out, must
   * also stop a flow that texts the same number from another contact (a
   * Messenger contact with that phone). Never opts anyone in. Returns the ids
   * that changed.
   */
  async optOutSmsByPhone(input: {
    workspaceId: string
    phoneNumber: string
    source: Extract<SmsOptInSource, "keyword" | "carrierOptOut">
  }): Promise<string[]> {
    const { workspaceId, phoneNumber } = input
    if (!digitsOnly(phoneNumber)) {
      return []
    }
    const workspace = await workspaceService.find({
      where: { id: workspaceId },
    })
    const { candidates, accepts } = phoneMatcher(
      phoneNumber,
      workspace?.targetCountry,
    )
    const matched = (
      await db
        .select({ id: contactModel.id, phoneNumber: contactModel.phoneNumber })
        .from(contactModel)
        .where(
          and(
            eq(contactModel.workspaceId, workspaceId),
            inArray(contactModel.phoneNumber, candidates),
            eq(contactModel.smsOptIn, true),
          ),
        )
    )
      .filter((row) => accepts(row.phoneNumber))
      .map((row) => row.id)
    if (matched.length === 0) {
      return []
    }
    // A conditional UPDATE: only rows still opted in flip, so concurrent
    // writers cannot both report the same transition (as in `setSmsOptIn`).
    const rows = await db
      .update(contactModel)
      .set({ smsOptIn: false })
      .where(
        and(
          eq(contactModel.workspaceId, workspaceId),
          inArray(contactModel.id, matched),
          eq(contactModel.smsOptIn, true),
        ),
      )
      .returning({ id: contactModel.id })
    const changed = rows.map((row) => row.id)
    if (changed.length > 0) {
      await this.invalidate({ workspaceId, ids: changed })
    }
    return changed
  }

  /**
   * Records an SMS opt-out (a STOP keyword or a carrier 21610): opts out
   * `contactId` when given, then every other contact with the same phone,
   * since one phone is one person whichever contact a flow texts from.
   */
  async recordSmsOptOut(input: {
    workspaceId: string
    contactId?: string
    phoneNumber: string
    source: Extract<SmsOptInSource, "keyword" | "carrierOptOut">
  }): Promise<string[]> {
    const { workspaceId, contactId, phoneNumber, source } = input
    if (contactId) {
      await this.setSmsOptIn({
        workspaceId,
        id: contactId,
        value: false,
        source,
      })
    }
    return await this.optOutSmsByPhone({ workspaceId, phoneNumber, source })
  }

  /**
   * Uncached, workspace-scoped read of `Contact.smsOptIn`; `false` when the
   * contact is missing. Send gates re-read this so a STOP that lands after a
   * job was queued still blocks the send.
   */
  async findSmsOptIn(input: {
    workspaceId: string
    id: string
  }): Promise<boolean> {
    const [row] = await db
      .select({ smsOptIn: contactModel.smsOptIn })
      .from(contactModel)
      .where(
        and(
          eq(contactModel.id, input.id),
          eq(contactModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
    return row?.smsOptIn ?? false
  }

  /**
   * Adds one comment's tag counts to the lifetime counters behind
   * `{{total_tagged}}`/`{{total_new_tagged}}`. A DB-side `col + n`, never
   * read-modify-write, so two comments from the same contact counted at once
   * both land. Once-per-comment is the caller's job (the comment automation
   * stamps the comment message before calling this).
   */
  async incrementTagCounters(
    props: {
      workspaceId: string
      contactId: string
      totalTagged: number
      totalNewTagged: number
    },
    tx: DatabaseClient = db,
  ): Promise<void> {
    const { workspaceId, contactId, totalTagged, totalNewTagged } = props
    if (totalTagged <= 0 && totalNewTagged <= 0) {
      return
    }
    await tx
      .update(contactModel)
      .set({
        totalTagged: sql`${contactModel.totalTagged} + ${totalTagged}`,
        totalNewTagged: sql`${contactModel.totalNewTagged} + ${totalNewTagged}`,
      })
      .where(
        and(
          eq(contactModel.id, contactId),
          eq(contactModel.workspaceId, workspaceId),
        ),
      )
    await this.invalidate({ workspaceId, ids: [contactId] })
  }

  /**
   * Conditional broadcast subscribe — the `isNull(broadcastSubscribedAt)`
   * predicate is a TOCTOU guard and MUST stay in the WHERE clause (mirrors
   * `updateIfProfileNameEmpty`).
   */
  async subscribeBroadcastIfUnsubscribed(
    props: { workspaceId: string; contactId: string },
    tx: DatabaseClient = db,
  ): Promise<void> {
    const { workspaceId, contactId } = props
    await tx
      .update(contactModel)
      .set({ broadcastSubscribedAt: new Date() })
      .where(
        and(
          eq(contactModel.id, contactId),
          eq(contactModel.workspaceId, workspaceId),
          isNull(contactModel.broadcastSubscribedAt),
        ),
      )
  }

  /** Unconditional broadcast unsubscribe. Handler keeps `emitContactUnsubscribed`. */
  async unsubscribeBroadcast(
    props: { workspaceId: string; contactId: string },
    tx: DatabaseClient = db,
  ): Promise<void> {
    const { workspaceId, contactId } = props
    await tx
      .update(contactModel)
      .set({ broadcastSubscribedAt: null })
      .where(
        and(
          eq(contactModel.id, contactId),
          eq(contactModel.workspaceId, workspaceId),
        ),
      )
  }

  /**
   * Conditional avatar write — keeps `isNull(avatar)` in the WHERE clause (a
   * TOCTOU guard, same pattern as `updateIfProfileNameEmpty`).
   */
  async setAvatarIfEmpty(
    props: { workspaceId: string; contactId: string; avatar: string },
    tx: DatabaseClient = db,
  ): Promise<void> {
    const { workspaceId, contactId, avatar } = props
    const [updated] = await tx
      .update(contactModel)
      .set({ avatar, updatedAt: new Date() })
      .where(
        and(
          eq(contactModel.id, contactId),
          eq(contactModel.workspaceId, workspaceId),
          isNull(contactModel.avatar),
        ),
      )
      .returning({ id: contactModel.id })
    if (updated) {
      await this.invalidate({ workspaceId, ids: [contactId] })
      await scheduleAvatarOptimization({ workspaceId, contactId, avatar })
    }
  }

  /**
   * Conditional avatar write that also permits replacing the negative-cache
   * sentinel while protecting a real avatar from concurrent refreshes.
   */
  async setAvatarIfEmptyOrSentinel(
    props: { workspaceId: string; contactId: string; avatar: string },
    tx: DatabaseClient = db,
  ): Promise<void> {
    const { workspaceId, contactId, avatar } = props
    const [updated] = await tx
      .update(contactModel)
      .set({ avatar, updatedAt: new Date() })
      .where(
        and(
          eq(contactModel.id, contactId),
          eq(contactModel.workspaceId, workspaceId),
          or(
            isNull(contactModel.avatar),
            sql`${contactModel.avatar} LIKE ${`${NO_AVATAR_SENTINEL_KEY.replace(/_/g, "\\_")}?time=%`} ESCAPE '\\'`,
          ),
        ),
      )
      .returning({ id: contactModel.id })
    if (updated) {
      await this.invalidate({ workspaceId, ids: [contactId] })
      await scheduleAvatarOptimization({ workspaceId, contactId, avatar })
    }
  }

  /**
   * Bulk-insert a validated batch of imported contacts. Body lives in
   * `./insert-imported-batch` to keep this file's merge surface small.
   */
  insertImportedContactBatch(
    input: InsertImportedContactBatchInput,
  ): Promise<InsertImportedContactBatchResult> {
    return insertImportedContactBatch(input)
  }
}

function richSystemFieldToContactData(
  fieldName: RichSystemContactField,
  value: string | null,
): ContactWriteData {
  switch (fieldName) {
    case "phone":
    case "phone_number":
      return { phoneNumber: value }
    case "email":
      return { email: value }
    case "first_name":
      return { firstName: value }
    case "last_name":
      return { lastName: value }
    case "full_name": {
      // Still split for the first/last name readers, and the exact text is
      // kept as the full name; `null` clears all three.
      if (value === null) {
        return { firstName: null, lastName: null, displayName: null }
      }
      const [firstName, ...rest] = value.trim().split(NAME_PARTS_RE)
      return {
        firstName: firstName || null,
        lastName: rest.length > 0 ? rest.join(" ") : null,
        displayName: value.trim() || null,
      }
    }
    default:
      return {}
  }
}

const NAME_PART_BY_RICH_FIELD: Partial<
  Record<RichSystemContactField, "firstName" | "lastName">
> = { first_name: "firstName", last_name: "lastName" }

/**
 * The merged column writes of rich system fields, in order; later ones win. A
 * first or last name written after a full name that differs from the part it
 * gave leaves that full name stale, so the merge clears it: the same visible
 * result as writing them one at a time (an unchanged part changes nothing).
 */
export function mergeRichSystemFieldEntries(
  entries: ReadonlyArray<readonly [RichSystemContactField, string]>,
): ContactWriteData {
  const merged: ContactWriteData = {}
  for (const [fieldName, value] of entries) {
    const part = NAME_PART_BY_RICH_FIELD[fieldName]
    if (part && "displayName" in merged && value !== merged[part]) {
      merged.displayName = null
    }
    Object.assign(merged, richSystemFieldToContactData(fieldName, value))
  }
  return merged
}

/** The merged column writes of several rich system fields; later ones win. */
export function mergeRichSystemFields(
  fields: Partial<Record<RichSystemContactField, string>>,
): ContactWriteData {
  return mergeRichSystemFieldEntries(
    Object.entries(fields) as [RichSystemContactField, string][],
  )
}

function isContactWithinAccessScope(
  accessScope: ContactAccessScope | undefined,
  conversation:
    | Pick<ConversationModel, "assignedUserId" | "assignedInboxTeamId">
    | null
    | undefined,
): boolean {
  if (
    accessScope?.restrictToAssignedUserId === undefined &&
    accessScope?.restrictToTeamIds === undefined
  ) {
    return true
  }
  if (
    accessScope.restrictToAssignedUserId !== undefined &&
    conversation?.assignedUserId === accessScope.restrictToAssignedUserId
  ) {
    return true
  }
  return Boolean(
    conversation?.assignedInboxTeamId &&
      accessScope.restrictToTeamIds?.includes(conversation.assignedInboxTeamId),
  )
}

function withContactAccessScope<TWhere extends Record<string, unknown>>(
  where: TWhere,
  accessScope?: ContactAccessScope,
) {
  if (
    accessScope?.restrictToAssignedUserId === undefined &&
    accessScope?.restrictToTeamIds === undefined
  ) {
    return where
  }

  const conversation =
    typeof where.conversation === "object" &&
    where.conversation !== null &&
    !Array.isArray(where.conversation)
      ? where.conversation
      : {}
  const assignmentScopes = [
    ...(accessScope.restrictToAssignedUserId === undefined
      ? []
      : [{ assignedUserId: accessScope.restrictToAssignedUserId }]),
    ...(accessScope.restrictToTeamIds === undefined
      ? []
      : [{ assignedInboxTeamId: { in: accessScope.restrictToTeamIds } }]),
  ]

  return {
    ...where,
    conversation: {
      ...conversation,
      OR: assignmentScopes,
    },
  }
}

/**
 * A freshly stored avatar is re-encoded in the background (heavy queue, low
 * priority) and overwritten under the same key, so the stored value never
 * changes. External URLs and sentinels are filtered out by the enqueue.
 */
const scheduleAvatarOptimization = ({
  workspaceId,
  contactId,
  avatar,
}: {
  workspaceId: string
  contactId: string
  avatar: string
}) =>
  enqueueStoredImageOptimizations([
    { kind: "avatar", workspaceId, contactId, objectKey: avatar },
  ])

export const contactService = new ContactService()
