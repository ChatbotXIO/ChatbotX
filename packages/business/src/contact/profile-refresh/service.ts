import type { ChannelType } from "@chatbotx.io/database/partials"
import type {
  ContactInboxModel,
  ContactModel,
} from "@chatbotx.io/database/types"
import { uploader } from "@chatbotx.io/filesystem"
import type { IncomingContact } from "@chatbotx.io/sdk"
import { contactInboxService } from "../../contact-inbox/service"
import {
  finalizeContactProfile,
  normalizeStoredTimezone,
} from "../../contact-locale"
import { logProviderErrorForChannel } from "../../error-log/service"
import { logger } from "../../logger"
import type { ContactAccessScope } from "../service"
import { contactService } from "../service"
import {
  claimFullNameLookup,
  isContactProfileRefreshCoolingDown,
  startContactProfileRefreshCooldown,
} from "./cooldown"
import {
  type ChannelNames,
  hasGuessedNames,
  type NameGuardMode,
} from "./name-guard"
import {
  buildContactProfileUpdate,
  COOLDOWN_BY_PROFILE_SOURCE,
  type ContactProfileNameSource,
  type ContactProfileUpdate,
  hasEmptyProfileName,
  hasOnDemandProfileApi,
  hasProfileName,
  isMissingChannelFullName,
  isMissingLateProfileDetails,
} from "./rules"

/**
 * Strategy supplied by the app. It must do ALL channel resolution lazily
 * (integration row, `buildContext`, registry lookup, Graph call) so that any
 * failure along the way surfaces inside `refresh()` as `failed` + cooldown —
 * nothing channel-related happens before the service decides to fetch.
 */
export type ContactProfileFetcher = (options?: {
  /** `false` when the picture is not needed, so none is downloaded or stored. */
  includeAvatar?: boolean
}) => Promise<IncomingContact | null | undefined>

export type ContactProfileRefreshResult =
  | {
      status: "updated"
      contact: ContactModel
      /** The language this refresh stored on the contact inbox, if any. */
      language?: string
    }
  | {
      status: "skipped"
      reason: "profileComplete" | "coolingDown" | "channelNotCapable"
    }
  | { status: "unavailable" } // fetched (or nullish), but no usable name → nothing written, cooldown started
  | { status: "failed" } // fetch/resolution error or write error → recorded, cooldown started, never thrown

export type RefreshContactProfileInput = {
  workspaceId: string
  contactId: string
  contactInbox: Pick<
    ContactInboxModel,
    "id" | "channel" | "contactId" | "language" | "sourceId"
  >
  source: ContactProfileNameSource // decides cooldown policy via COOLDOWN_BY_PROFILE_SOURCE
  accessScope?: ContactAccessScope // builder passes it; worker omits
  fetchProfile: ContactProfileFetcher // strategy — the app's channel call or the parsed payload
  /**
   * `automatic` (default): fills a nameless contact, or only the details of a
   * named one. `explicit`: a member or API caller asked for a refresh, so a
   * named contact is looked up too: the names no member edited and the avatar
   * are replaced (a hand-set avatar stays); gender, locale, timezone
   * and language are filled only while empty.
   */
  mode?: "automatic" | "explicit"
}

const EXTERNAL_URL_PATTERN = /^https?:\/\//

/**
 * True when `avatar` is an object we uploaded to our own storage (an
 * `.../avatars/<id>` key), so it is safe to delete when superseded. External
 * URLs (http/https) and non-avatar paths are left untouched.
 */
const isManagedAvatarObject = (avatar: string): boolean =>
  !EXTERNAL_URL_PATTERN.test(avatar) && avatar.includes("/avatars/")

/**
 * An avatar a member or API caller uploaded for the contact, as opposed to the
 * channel's own picture. Uploads go to `.../contacts/<id>/avatar/<id>`
 * (`ContactService.resolveAvatarPath`), the channel profile lookups to
 * `.../avatars/<id>` or a channel URL, so a refresh can leave the first kind
 * alone.
 */
export const isHandSetAvatar = (avatar: string | null): boolean =>
  Boolean(
    avatar &&
      !EXTERNAL_URL_PATTERN.test(avatar) &&
      avatar.includes("/contacts/") &&
      avatar.includes("/avatar/"),
  )

/**
 * Best-effort deletion of a managed avatar object this attempt just uploaded
 * (via the channel's `getProfile` handler) but is about to discard — either
 * because the profile carried no usable name, or because the subsequent
 * write failed. A delete error is logged and ignored.
 */
const discardUploadedAvatar = async (avatar: string | null | undefined) => {
  if (!(avatar && isManagedAvatarObject(avatar))) {
    return
  }
  try {
    await uploader.deleteObject(avatar)
  } catch (error) {
    logger.warn(
      { error, avatar },
      "discardUploadedAvatar: failed to delete avatar object",
    )
  }
}

/**
 * Applies the SAME `locale`/`timezone` normalization the contact-creation
 * path applies (`finalizeContactProfile`), but WITHOUT `phoneHint` or
 * `fallbackLocale` — the contact already exists, so a phone-derived or
 * fallback guess must never overwrite real stored data. Only `channelApi`
 * refreshes call this (invariant: `payload` stays name+avatar only — see
 * `PAYLOAD_NAME_FIELDS` in the worker's fetcher). Each field is normalized
 * independently, on the STRICT reading of "only fields the channel
 * returned":
 * - `locale` is only replaced when the channel returned a `locale`.
 * - `timezone` is only replaced when the channel returned a `timezone` AND
 *   that raw value itself normalizes (`normalizeStoredTimezone`) — a
 *   blank/unnormalizable channel timezone must NOT be silently swapped for
 *   a locale-region-derived one; `finalizeContactProfile` would otherwise
 *   fall back to `timezoneFromLocaleRegion(locale)` for a blank timezone,
 *   which is correct at contact-creation time but not here.
 * - `language` is derived the same way creation derives it
 *   (`finalizeContactProfile` → `languageFromLocale`) even when the channel
 *   returned no locale at all (e.g. an explicit `language` field).
 */
const normalizeChannelApiProfile = (
  profile: IncomingContact,
  update: ContactProfileUpdate,
): { update: ContactProfileUpdate; language: string | undefined } => {
  const { locale: rawLocale, timezone: rawTimezone, ...restUpdate } = update
  const finalized = finalizeContactProfile({
    locale: rawLocale,
    language: profile.language,
    timezone: rawTimezone,
  })
  // A channel timezone that was returned but is blank/unnormalizable must
  // NOT fall back to `finalized.timezone` — `finalizeContactProfile` would
  // otherwise derive one from the locale's region
  // (`timezoneFromLocaleRegion`), which is correct at contact-creation time
  // (no timezone at all yet) but not here: the channel DID answer the
  // `timezone` field, it just didn't normalize to anything.
  const channelTimezoneNormalizes =
    rawTimezone !== undefined && normalizeStoredTimezone(rawTimezone) !== null

  return {
    // Rebuilt from `restUpdate` (raw `locale`/`timezone` stripped out), not
    // spread from `update` — a raw, unnormalized value must never leak
    // through when its normalized counterpart is intentionally omitted.
    update: {
      ...restUpdate,
      ...(rawLocale !== undefined && { locale: finalized.locale }),
      ...(channelTimezoneNormalizes && { timezone: finalized.timezone }),
    },
    language: finalized.language ?? undefined,
  }
}

/**
 * Best-effort `ContactInbox.language` write, guarded so an operator- or
 * channel-set language can never be clobbered by a refresh: only writes when
 * the inbox's CURRENT language is empty/null (creation could set it
 * unconditionally only because the row was new). The in-memory check below
 * is only a fast path (skips the round trip in the common case) — the real
 * guarantee against a language set concurrently between this snapshot and
 * the write is `updateLanguageIfEmpty`'s WHERE-clause emptiness predicate
 * (see `contact-inbox/service.ts`), which folds the same check into the
 * UPDATE itself. A failure — or a lost race (zero rows matched) — is
 * logged at `warn`/no-op respectively and never changes the refresh
 * result — the `updated` outcome and the write to `Contact` already
 * succeeded. Returns the language only when this call stored it.
 */
const writeContactInboxLanguageIfEmpty = async (props: {
  workspaceId: string
  contactInbox: Pick<ContactInboxModel, "id" | "contactId" | "language">
  language: string | undefined
}): Promise<string | undefined> => {
  const { workspaceId, contactInbox, language } = props
  if (!(language && !contactInbox.language)) {
    return
  }

  try {
    const updated = await contactInboxService.updateLanguageIfEmpty({
      workspaceId,
      contactId: contactInbox.contactId,
      contactInboxId: contactInbox.id,
      language,
    })
    return updated?.language ?? undefined
  } catch (error) {
    logger.warn(
      { error, contactInboxId: contactInbox.id, workspaceId },
      "writeContactInboxLanguageIfEmpty: failed to update ContactInbox.language",
    )
  }
}

const startCooldownIfApplicable = async (
  source: ContactProfileNameSource,
  contactInboxId: string,
): Promise<void> => {
  if (!COOLDOWN_BY_PROFILE_SOURCE[source]) {
    return
  }
  await startContactProfileRefreshCooldown(contactInboxId)
}

/**
 * Wraps `logProviderErrorForChannel` in its own `try/catch` + `logger.warn`
 * so an Error-Log write failure can never surface — every caller here is
 * already inside a `failed` branch. Exported for the worker's creation-path
 * fetch (`received-message.ts`), which has no `contactId` yet at the point
 * of failure — the contact row does not exist until after `getProfile`
 * would have populated it.
 */
export const recordProfileRefreshFailure = async (input: {
  channel: string
  workspaceId: string
  contactId?: string
  /**
   * The contact's channel-side id (`ContactInbox.sourceId`). The creation-path
   * caller has this and no `contactId` — the contact row does not exist until
   * after the `getProfile` that just failed would have populated it — so this
   * is the only identity such a row carries.
   */
  sourceId?: string | null
  error: unknown
}): Promise<void> => {
  try {
    await logProviderErrorForChannel(input.channel, {
      workspaceId: input.workspaceId,
      contactId: input.contactId,
      sourceId: input.sourceId,
      error: input.error,
    })
  } catch (error) {
    logger.warn(
      { error, channel: input.channel, workspaceId: input.workspaceId },
      "recordProfileRefreshFailure: failed to record error log",
    )
  }
}

export type ApplyContactProfileInput = {
  workspaceId: string
  contactId: string
  accessScope?: ContactAccessScope
  update: ContactProfileUpdate
}

type ContactWriteContext = {
  workspaceId: string
  id: string
  accessScope?: ContactAccessScope
}

/**
 * Shared core of the profile writes: runs `write`, then best-effort cleans up
 * the discarded or superseded managed avatar. `knownPreviousAvatar` replaces
 * the lookup of the previous one. `write` returning `undefined` (a guarded
 * write that matched no row) is passed straight through.
 */
const applyProfile = async (
  input: ApplyContactProfileInput,
  write: (
    ctx: ContactWriteContext,
    update: ContactProfileUpdate,
  ) => Promise<ContactModel | undefined>,
  knownPreviousAvatar?: string | null,
): Promise<ContactModel | undefined> => {
  const { workspaceId, contactId, accessScope, update } = input

  // `getProfile` uploads the fetched picture to a fresh `avatars/<id>` object
  // on every run, so capture the current avatar first and delete it once the
  // new one is persisted — otherwise repeated syncs orphan storage objects.
  const previousAvatar =
    knownPreviousAvatar === undefined && update.avatar !== undefined
      ? (
          await contactService.findById({
            workspaceId,
            id: contactId,
            accessScope,
          })
        )?.avatar
      : knownPreviousAvatar

  const updated = await write(
    { workspaceId, id: contactId, accessScope },
    update,
  )

  if (!updated) {
    return
  }

  // A guarded write can leave the stored avatar alone (a picture set while the
  // lookup was in flight): the object just uploaded is then the orphan, and
  // the one now stored is not ours to delete.
  if (update.avatar && updated.avatar !== update.avatar) {
    await discardUploadedAvatar(update.avatar)
    return updated
  }

  // No picture was written, so nothing was superseded.
  if (update.avatar === undefined) {
    return updated
  }

  if (
    previousAvatar &&
    previousAvatar !== updated.avatar &&
    isManagedAvatarObject(previousAvatar)
  ) {
    try {
      await uploader.deleteObject(previousAvatar)
    } catch (error) {
      logger.warn(
        { error, path: previousAvatar },
        "applyProfile: failed to delete superseded avatar",
      )
    }
  }

  return updated
}

/**
 * Unconditional write — `contactService.update` never returns falsy, so
 * this always resolves. Used by the `updateMessengerContactData` flow step,
 * which deliberately overwrites an existing name.
 */
export const applyContactProfile = async (
  input: ApplyContactProfileInput,
): Promise<ContactModel> =>
  (await applyProfile(input, (ctx, update) =>
    contactService.update(ctx, update),
  )) as ContactModel

/**
 * Conditional write via `contactService.updateIfProfileNameEmpty` — a single
 * atomic UPDATE that only lands if the contact's name is STILL empty at
 * write time, closing the TOCTOU race between an earlier eligibility check
 * and this write. Resolves `undefined` when the write matched zero rows
 * (the name was filled concurrently).
 */
export const applyContactProfileIfNameEmpty = async (
  input: ApplyContactProfileInput,
): Promise<ContactModel | undefined> =>
  await applyProfile(input, (ctx, update) =>
    contactService.updateIfProfileNameEmpty(ctx, update),
  )

/** The one names write a lookup may make (see `fillMissingDetails`), if any. */
const namesWriteMode = (
  contact: ContactModel,
  names: ChannelNames,
): NameGuardMode | undefined => {
  if (!contact.displayName && names.displayName) {
    return "notEdited"
  }
  return hasGuessedNames(contact, names) ? "guessedOnly" : undefined
}

/**
 * One avatar-free lookup fills a named contact's empty details and language,
 * and its eligible names (`namesWriteMode`). Failures are warning-only: no
 * Error Log row and no cooldown.
 */
const fillMissingDetails = async (
  input: RefreshContactProfileInput,
  contact: ContactModel,
): Promise<ContactProfileRefreshResult> => {
  const { workspaceId, contactId, contactInbox, accessScope, fetchProfile } =
    input
  try {
    const profile = await fetchProfile({ includeAvatar: false })
    if (!profile) {
      return { status: "unavailable" }
    }
    const { update, language } = normalizeChannelApiProfile(
      profile,
      buildContactProfileUpdate(profile),
    )
    const { gender, locale, timezone, firstName, lastName, displayName } =
      update
    const names = { firstName, lastName, displayName }
    // One names write per lookup: the full name the channel gives a contact
    // that has none, else the correction of a guessed split of it.
    const namesMode = namesWriteMode(contact, names)
    const correctedNames = namesMode
      ? await contactService.updateProfileUnlessNamesEdited(
          { workspaceId, id: contactId, accessScope },
          { update: names, mode: namesMode, guardInWhere: true },
        )
      : undefined
    const otherwise = (
      result: ContactProfileRefreshResult,
    ): ContactProfileRefreshResult =>
      correctedNames ? { status: "updated", contact: correctedNames } : result
    if (!(gender || locale || timezone)) {
      return otherwise({ status: "unavailable" })
    }
    const filled = await contactService.fillEmptyProfileDetails(
      { workspaceId, id: contactId, accessScope },
      { gender, locale, timezone },
    )
    if (!filled) {
      return otherwise({ status: "skipped", reason: "profileComplete" })
    }
    const storedLanguage = await writeContactInboxLanguageIfEmpty({
      workspaceId,
      contactInbox,
      language,
    })
    return { status: "updated", contact: filled, language: storedLanguage }
  } catch (error) {
    logger.warn(
      { err: error, workspaceId, contactId, channel: contactInbox.channel },
      "fillMissingDetails: profile lookup failed",
    )
    return { status: "failed" }
  }
}

/**
 * Whether an automatic refresh of a named contact looks the channel up: it has
 * no gender, locale or timezone the channel would share, or no full name the
 * channel gives. The late-details reason alone is as often as the caller asks;
 * whenever the full-name reason applies the lookup is limited to one a day per
 * contact inbox, claimed before the call even if late details are also missing.
 */
const shouldFillMissingDetails = async (
  { source, contactInbox }: RefreshContactProfileInput,
  contact: ContactModel,
): Promise<boolean> => {
  if (source !== "channelApi") {
    return false
  }
  const channel = contactInbox.channel as ChannelType
  if (isMissingChannelFullName(channel, contact)) {
    return await claimFullNameLookup(contactInbox.id)
  }
  return isMissingLateProfileDetails(channel, contact)
}

/**
 * Linear pipeline, each step returns early with a typed result. Most channel
 * eligibility is decided by the caller from the capability table (which
 * `source` to fetch with) — the one exception is the `channelApi` on-demand
 * capability gate below, checked here so both the builder's manual-refresh
 * trigger and the worker's inbound `channelApi` fetch share one enforcement
 * point instead of each re-deriving it from `contactInbox.channel`.
 */
const refresh = async (
  input: RefreshContactProfileInput,
): Promise<ContactProfileRefreshResult> => {
  const {
    workspaceId,
    contactId,
    contactInbox,
    source,
    accessScope,
    fetchProfile,
    mode = "automatic",
  } = input
  const isExplicit = mode === "explicit"

  if (
    source === "channelApi" &&
    !hasOnDemandProfileApi(contactInbox.channel as ChannelType)
  ) {
    return { status: "skipped", reason: "channelNotCapable" }
  }

  const contact = await contactService.findByIdOrFail({
    workspaceId,
    id: contactId,
    accessScope,
  })
  if (!(isExplicit || hasEmptyProfileName(contact))) {
    return (await shouldFillMissingDetails(input, contact))
      ? await fillMissingDetails(input, contact)
      : { status: "skipped", reason: "profileComplete" }
  }

  const cooldownGated = COOLDOWN_BY_PROFILE_SOURCE[source]
  if (
    cooldownGated &&
    (await isContactProfileRefreshCoolingDown(contactInbox.id))
  ) {
    return { status: "skipped", reason: "coolingDown" }
  }

  let profile: IncomingContact | null | undefined
  try {
    profile = await fetchProfile()
  } catch (error) {
    await recordProfileRefreshFailure({
      channel: contactInbox.channel,
      workspaceId,
      contactId,
      sourceId: contactInbox.sourceId,
      error,
    })
    await startCooldownIfApplicable(source, contactInbox.id)
    return { status: "failed" }
  }

  if (profile == null) {
    await startCooldownIfApplicable(source, contactInbox.id)
    return { status: "unavailable" }
  }

  const update = buildContactProfileUpdate(profile)
  if (!hasProfileName(update)) {
    // A nameless write would leave the contact eligible forever and
    // re-upload an avatar on every attempt — discard everything instead.
    await discardUploadedAvatar(update.avatar)
    await startCooldownIfApplicable(source, contactInbox.id)
    return { status: "unavailable" }
  }

  // Only `channelApi` refreshes get the creation-path locale/timezone
  // normalization and language derivation — `payload` stays name+avatar
  // only (its raw values are exactly what this normalization protects
  // against clobbering).
  const { update: finalizedUpdate, language: finalizedLanguage } =
    source === "channelApi"
      ? normalizeChannelApiProfile(profile, update)
      : { update, language: undefined }

  // A picture a member uploaded is not the channel's to replace.
  const keepsHandSetAvatar = isExplicit && isHandSetAvatar(contact.avatar)
  if (keepsHandSetAvatar) {
    await discardUploadedAvatar(finalizedUpdate.avatar)
  }
  const writeUpdate = keepsHandSetAvatar
    ? { ...finalizedUpdate, avatar: undefined }
    : finalizedUpdate

  try {
    // The atomic conditional write folds the "name still empty" check (or, for
    // an explicit refresh, "no member edited the names") into the write itself
    // instead of a separate read before the write — an operator or a
    // concurrent refresh changing the name while `fetchProfile` was in flight
    // can no longer be clobbered: the automatic write simply matches zero
    // rows, surfaced here as `undefined`.
    const writeInput = {
      workspaceId,
      contactId,
      accessScope,
      update: writeUpdate,
    }
    // `seen` is the avatar read before the lookup: the new one is stored only
    // while it is still the stored one, and it is the one to delete once superseded.
    const updatedContact = isExplicit
      ? await applyProfile(
          writeInput,
          (ctx, { avatar, ...names }) =>
            contactService.updateProfileUnlessNamesEdited(ctx, {
              update: names,
              mode: "notEdited",
              avatar:
                avatar === undefined
                  ? undefined
                  : { value: avatar, seen: contact.avatar },
            }),
          contact.avatar,
        )
      : await applyContactProfileIfNameEmpty(writeInput)
    if (!updatedContact) {
      // Raced, not failed — no cooldown.
      await discardUploadedAvatar(writeUpdate.avatar)
      return { status: "skipped", reason: "profileComplete" }
    }
    // An explicit refresh leaves the contact eligible for the next one, so a
    // repeated call (an API client in a loop) would call the channel and
    // upload an avatar every time: it waits like a failed attempt does. An
    // automatic one is done once the name is filled.
    if (isExplicit) {
      await startCooldownIfApplicable(source, contactInbox.id)
    }
    const storedLanguage = await writeContactInboxLanguageIfEmpty({
      workspaceId,
      contactInbox,
      language: finalizedLanguage,
    })
    return {
      status: "updated",
      contact: updatedContact,
      language: storedLanguage,
    }
  } catch (error) {
    await discardUploadedAvatar(writeUpdate.avatar)
    await recordProfileRefreshFailure({
      channel: contactInbox.channel,
      workspaceId,
      contactId,
      sourceId: contactInbox.sourceId,
      error,
    })
    await startCooldownIfApplicable(source, contactInbox.id)
    return { status: "failed" }
  }
}

export const contactProfileRefreshService = { refresh }
