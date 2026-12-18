"use client"

import { useSyncExternalStore } from "react"
import { create } from "zustand"
import { type ComposerDraft, createComposerDraft } from "../lib/composer-draft"
import {
  getComposerDraftStorage,
  resetComposerDraftStorage,
} from "../lib/composer-draft-storage"

/**
 * Each conversation's composer draft with attachments, by conversation id.
 * Client-only state of what the agent is composing, never server data. The
 * transitions are the pure functions of `lib/composer-draft.ts`; this store
 * only holds the result. Saving to the browser is the caller's job
 * (`lib/composer-draft-storage.ts`).
 */
type ComposerDraftState = {
  drafts: Record<string, ComposerDraft>
  /** Applies a transition to one conversation's draft (a new one if none). */
  updateDraft: (
    conversationId: string,
    transition: (draft: ComposerDraft) => ComposerDraft,
  ) => void
  /** Puts a draft restored from the browser in place of the current one. */
  setDraft: (conversationId: string, draft: ComposerDraft) => void
  reset: () => void
}

export const useComposerDraftStore = create<ComposerDraftState>((set) => ({
  drafts: {},
  updateDraft: (conversationId, transition) =>
    set((state) => {
      const current = state.drafts[conversationId] ?? createComposerDraft()
      const next = transition(current)
      return next === current
        ? state
        : { drafts: { ...state.drafts, [conversationId]: next } }
    }),
  setDraft: (conversationId, draft) =>
    set((state) => ({ drafts: { ...state.drafts, [conversationId]: draft } })),
  reset: () => set({ drafts: {} }),
}))

/** One conversation's draft: a new one when it has none yet. */
export const getComposerDraft = (conversationId: string): ComposerDraft =>
  useComposerDraftStore.getState().drafts[conversationId] ??
  createComposerDraft()

/**
 * Every tab of this browser listens here. A message (with no content: hearing
 * it is the whole news) is posted once the clear has committed.
 */
export const COMPOSER_DRAFTS_CLEAR_CHANNEL = "chatbotx-composer-drafts-clear"

/**
 * A clear only happens on sign-out or account deletion in this browser, so it
 * ends the session of every tab: drafts, uploads and queued parts belong to the
 * account that left. A tab that learns of one (the broadcast, or a save or
 * delete the database refused for its epoch) ends its session once and reloads,
 * which lands a signed-out tab on sign-in. The tab that signs out ends its own
 * session too, but leaves by its own sign-out flow and never reloads.
 */
let isSessionEnded = false
const reloadWindow = (): void => window.location.reload()
let reloadPage = reloadWindow
const sessionEndedListeners = new Set<() => void>()

/** Whether this tab's composer session was ended by a clear (see above). */
export const isComposerSessionEnded = (): boolean => isSessionEnded

/**
 * Runs `listener` when the session ends (the upload runner aborts its uploads
 * and stops its queued parts). Returns the way to stop.
 */
export const onComposerSessionEnded = (listener: () => void): (() => void) => {
  sessionEndedListeners.add(listener)
  return () => sessionEndedListeners.delete(listener)
}

/** Re-renders with whether the session ended (see {@link isComposerSessionEnded}). */
export const useIsComposerSessionEnded = (): boolean =>
  useSyncExternalStore(
    onComposerSessionEnded,
    isComposerSessionEnded,
    () => false,
  )

const endSession = (options: { shouldReload: boolean }): void => {
  if (isSessionEnded) {
    return
  }
  isSessionEnded = true
  useComposerDraftStore.getState().reset()
  for (const listener of sessionEndedListeners) {
    listener()
  }
  if (options.shouldReload) {
    reloadPage()
  }
}

/** Another tab's clear is learned by the storage, which ends the session once. */
const bindStorage = (): void => {
  getComposerDraftStorage().onInvalidated(() =>
    endSession({ shouldReload: true }),
  )
}
bindStorage()

/**
 * Starts a new session: what a page load does in a browser. `reload` is what an
 * ended session calls; tests pass their own.
 */
export const restartComposerSession = (reload = reloadWindow): void => {
  isSessionEnded = false
  reloadPage = reload
  resetComposerDraftStorage()
  bindStorage()
  useComposerDraftStore.getState().reset()
}

/** `null` where the browser has no BroadcastChannel (or on the server). */
const openClearChannel = (): BroadcastChannel | null => {
  if (
    typeof window === "undefined" ||
    typeof BroadcastChannel === "undefined"
  ) {
    return null
  }
  const channel = new BroadcastChannel(COMPOSER_DRAFTS_CLEAR_CHANNEL)
  channel.addEventListener("message", () =>
    getComposerDraftStorage().invalidate(),
  )
  return channel
}

// Open from the first import: a tab must hear a clear before it ever sends one.
const clearChannel = openClearChannel()

/**
 * The first step of sign-out and account deletion, taken before anything is
 * signed out: this tab's composer session ends at once (work stops, nothing is
 * written, no reload), so nothing of the account is saved while the sign-out
 * runs. Nothing is cleared or announced yet: another tab told now would reload
 * into a session that is still valid and start saving the account's drafts
 * again. Idempotent.
 */
export const endComposerSession = (): void =>
  endSession({ shouldReload: false })

/**
 * The second step, once the sign-out (or the account deletion's) has settled:
 * forget every draft in the browser's storage so nothing of the account stays
 * on this computer, then tell the other tabs after the clear has committed
 * (told before, a tab that re-reads the epoch in between would keep the old
 * one); they end their session and reload, which lands a
 * signed-out tab on sign-in. Ends this tab's session too when the caller did
 * not already. Never throws: leaving must not depend on it.
 */
export const discardAllComposerDrafts = async (): Promise<void> => {
  endComposerSession()
  try {
    await getComposerDraftStorage().clearAll()
  } catch {
    // Storage that cannot be cleared holds nothing we could still reach.
  }
  try {
    clearChannel?.postMessage(null)
  } catch {
    // A closed channel: the other tabs still hold what they hold, nothing more to do.
  }
}
