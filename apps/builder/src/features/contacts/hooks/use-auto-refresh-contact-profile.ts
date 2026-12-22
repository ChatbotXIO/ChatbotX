"use client"

import {
  channelGivesFullName,
  FULL_NAME_LOOKUP_CLAIM_SECONDS,
  hasEmptyProfileName,
  isMissingLateProfileDetails,
  newestOnDemandInboxes,
} from "@chatbotx.io/business/contact-profile-rules"
import type { ChannelType } from "@chatbotx.io/database/partials"
import { hasRealAvatar } from "@chatbotx.io/utils/no-avatar-sentinel"
import { useQueryClient } from "@tanstack/react-query"
import { type RefObject, useCallback, useEffect, useRef } from "react"
import type { ListConversationItemResource } from "@/features/conversations/schema/resource"
import { useWorkspaceId } from "@/hooks/routing"
import { orpc } from "@/lib/orpc/query"
import { useChatStore } from "../../chat/store/chat-store-provider"
import { refreshContactProfileAction } from "../actions/refresh-contact-profile.action"
import type { GetContactResponse } from "../schema/query"
import type { ContactResource } from "../schema/resource"
import { useInvalidateContacts } from "./use-contacts"

export type SetContactData = (
  updater: (prev: GetContactResponse | null) => GetContactResponse | null,
) => void

export type UseAutoRefreshContactProfileProps = {
  workspaceId: string
  conversation: ListConversationItemResource | null | undefined
  setContactData: SetContactData
  /** Refetch after the local patch so an earlier in-flight read cannot leave stale data. */
  onProfileUpdated?: (contactId: string) => void
}

type RefreshTarget = {
  contactId: string
  contactInboxId: string
  /** How long before this contact, still incomplete, is tried again when shown. */
  retryIntervalMs: number
}

const RETRY_INTERVAL_MS = 5 * 60 * 1000
/** The server looks a missing full name up once a day, so asking sooner is wasted. */
const FULL_NAME_RETRY_INTERVAL_MS = FULL_NAME_LOOKUP_CLAIM_SECONDS * 1000

/**
 * Whether `conversation` is eligible for an auto-refresh attempt, and if so with
 * which inbox, by the first reason that applies: a nameless contact with its
 * newest capable inbox; one with no profile details with the newest inbox that
 * shares them, which needs the contact to have written there; one that
 * `hasStoredFullName: false` (known not to have one, absent means unknown) with
 * the newest capable inbox if its channel gives a full name. Pure — does not
 * consult `lastAttemptAt`; the effect still gates on that itself.
 */
const selectRefreshTarget = (
  conversation: ListConversationItemResource | null | undefined,
): RefreshTarget | null => {
  if (!(conversation?.contact && conversation.contactId)) {
    return null
  }
  const { contact, contactId } = conversation
  const target = (
    contactInboxId: string,
    retryIntervalMs: number,
  ): RefreshTarget => ({ contactId, contactInboxId, retryIntervalMs })
  const contactInboxes = newestOnDemandInboxes(conversation.contactInboxes)
  const newest = contactInboxes[0]
  if (hasEmptyProfileName(contact)) {
    return newest ? target(newest.id, RETRY_INTERVAL_MS) : null
  }
  const lateDetailsInbox = contactInboxes.find(
    ({ channel, lastIncomingMessageAt }) =>
      lastIncomingMessageAt &&
      isMissingLateProfileDetails(channel as ChannelType, contact),
  )
  if (lateDetailsInbox) {
    return target(lateDetailsInbox.id, RETRY_INTERVAL_MS)
  }
  // The flag is the client's whole knowledge of the stored full name.
  return contact.hasStoredFullName === false &&
    newest &&
    channelGivesFullName(newest.channel as ChannelType)
    ? target(newest.id, FULL_NAME_RETRY_INTERVAL_MS)
    : null
}

type ApplyUpdatedContactDeps = {
  updateContact: (contactId: string, data: Partial<ContactResource>) => void
  fillContactInboxLanguage: (contactInboxId: string, language: string) => void
  /** The open contact panel's cache; omitted when it is not showing this contact. */
  setContactData?: SetContactData
  onProfileUpdated?: (contactId: string) => void
}

/**
 * Shows a contact the server just returned (a saved edit, a profile refresh).
 * The chat store is patched by contact id; the panel-local patch and
 * `onProfileUpdated` run only when passed, i.e. while the panel still shows
 * this contact.
 */
export const applyUpdatedContact = (
  {
    contactId,
    contact,
    contactInboxId,
    language,
  }: {
    contactId: string
    contact: ContactResource
    contactInboxId?: string
    language?: string
  },
  {
    updateContact,
    fillContactInboxLanguage,
    setContactData,
    onProfileUpdated,
  }: ApplyUpdatedContactDeps,
) => {
  // The screen shows an avatar the server resolved when it loaded the contact
  // (a proxied channel picture); the returned row carries the raw column, which
  // is empty or a "no avatar" marker for that contact. Only a real new one
  // replaces what is shown.
  const { avatar, ...contactWithoutAvatar } = contact
  const shown = hasRealAvatar(avatar) ? contact : contactWithoutAvatar
  updateContact(contactId, shown)
  if (language && contactInboxId) {
    fillContactInboxLanguage(contactInboxId, language)
  }
  if (setContactData) {
    setContactData((prev) => prev && { ...prev, ...shown })
    onProfileUpdated?.(contactId)
  }
}

/**
 * `applyUpdatedContact` for a caller that is not the contact panel (the field
 * editor, the header's sync button): patches existing caches and chat state by
 * contact id, then invalidates the detail and list queries.
 */
export function useApplyUpdatedContact() {
  const workspaceId = useWorkspaceId()
  const queryClient = useQueryClient()
  const invalidateContacts = useInvalidateContacts()
  const updateContact = useChatStore((state) => state.updateContact)
  const fillContactInboxLanguage = useChatStore(
    (state) => state.fillContactInboxLanguage,
  )

  return useCallback(
    (updated: Parameters<typeof applyUpdatedContact>[0]): void => {
      const queryKey = orpc.contactsAPIs.getContactAuthenticatedAPI.queryKey({
        input: { workspaceId, contactId: updated.contactId },
      })
      applyUpdatedContact(updated, {
        updateContact,
        fillContactInboxLanguage,
        setContactData: (updater) =>
          queryClient.setQueryData(
            queryKey,
            (previous) => updater(previous ?? null) ?? undefined,
          ),
      })
      queryClient.invalidateQueries({ queryKey })
      invalidateContacts()
    },
    [
      workspaceId,
      queryClient,
      invalidateContacts,
      updateContact,
      fillContactInboxLanguage,
    ],
  )
}

type ApplyRefreshResultDeps = ApplyUpdatedContactDeps & {
  isMountedRef: RefObject<boolean>
  activeContactIdRef: RefObject<string | null>
}

/** Applies a settled refresh result; the refs are read when it settles, never captured. */
const applyRefreshResult = (
  { contactId, contactInboxId }: RefreshTarget,
  result: Awaited<ReturnType<typeof refreshContactProfileAction>>,
  {
    isMountedRef,
    activeContactIdRef,
    setContactData,
    onProfileUpdated,
    ...storeDeps
  }: ApplyRefreshResultDeps,
) => {
  if (!isMountedRef.current) {
    return
  }
  if (result?.data?.status !== "updated") {
    return
  }
  const { contact, language } = result.data
  const isPanelShowingContact = activeContactIdRef.current === contactId
  applyUpdatedContact(
    { contactId, contact, contactInboxId, language },
    {
      ...storeDeps,
      ...(isPanelShowingContact && { setContactData, onProfileUpdated }),
    },
  )
}

/**
 * Silently refreshes an eligible contact (`selectRefreshTarget`) once per
 * `retryIntervalMs` per mount. Each request keeps its own promise; refs guard
 * unmount and contact switches.
 */
export function useAutoRefreshContactProfile(
  props: UseAutoRefreshContactProfileProps,
): void {
  const { workspaceId, conversation, setContactData, onProfileUpdated } = props
  const lastAttemptAt = useRef<Map<string, number>>(new Map())
  const updateContact = useChatStore((state) => state.updateContact)
  const fillContactInboxLanguage = useChatStore(
    (state) => state.fillContactInboxLanguage,
  )
  const isMountedRef = useRef(true)
  const activeContactIdRef = useRef<string | null>(null)

  // Re-arm on setup: Strict Mode runs setup, cleanup, setup.
  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  // Nameless refresh also hydrates profile fields; avatar-proxy fetching may overlap.
  useEffect(() => {
    // Track which contact the panel is currently showing regardless of
    // eligibility — a later-resolving attempt for a PREVIOUS contact must
    // never patch `setContactData` once the panel has moved on.
    activeContactIdRef.current = conversation?.contactId ?? null

    const target = selectRefreshTarget(conversation)
    if (!target) {
      return
    }
    const { contactId, contactInboxId } = target
    const attemptedAt = lastAttemptAt.current.get(contactId)
    if (
      attemptedAt !== undefined &&
      Date.now() - attemptedAt < target.retryIntervalMs
    ) {
      return
    }
    lastAttemptAt.current.set(contactId, Date.now())

    refreshContactProfileAction(workspaceId, contactId, { contactInboxId })
      .then((result) =>
        applyRefreshResult(target, result, {
          isMountedRef,
          activeContactIdRef,
          updateContact,
          fillContactInboxLanguage,
          setContactData,
          onProfileUpdated,
        }),
      )
      .catch(() => undefined) // transport failure (network/RSC) — silent, no state update, no retry
  }, [
    conversation,
    workspaceId,
    updateContact,
    fillContactInboxLanguage,
    setContactData,
    onProfileUpdated,
  ])
}
