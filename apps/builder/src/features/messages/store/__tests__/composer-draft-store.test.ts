// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from "vitest"
import { createComposerDraft, setDraftText } from "../../lib/composer-draft"
import { getComposerDraftStorage } from "../../lib/composer-draft-storage"
import {
  COMPOSER_DRAFTS_CLEAR_CHANNEL,
  discardAllComposerDrafts,
  endComposerSession,
  isComposerSessionEnded,
  onComposerSessionEnded,
  restartComposerSession,
  useComposerDraftStore,
} from "../composer-draft-store"

const reload = vi.fn<() => void>()

beforeEach(() => {
  reload.mockReset()
  restartComposerSession(reload)
  useComposerDraftStore
    .getState()
    .setDraft("c1", setDraftText(createComposerDraft(), "typed"))
})

/** What another tab does after it committed a clear. */
const otherTabClears = (): void => {
  const otherTab = new BroadcastChannel(COMPOSER_DRAFTS_CLEAR_CHANNEL)
  otherTab.postMessage(null)
  otherTab.close()
}

describe("a clear is a session boundary", () => {
  test("a clear from another tab ends this tab's session: drafts gone, runner told, page reloaded", async () => {
    const ended = vi.fn()
    const stop = onComposerSessionEnded(ended)

    otherTabClears()

    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    expect(ended).toHaveBeenCalledTimes(1)
    expect(isComposerSessionEnded()).toBe(true)
    expect(useComposerDraftStore.getState().drafts).toEqual({})
    stop()
  })

  test("a clear announced twice reloads once", async () => {
    otherTabClears()
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))

    otherTabClears()
    otherTabClears()
    getComposerDraftStorage().invalidate()
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(reload).toHaveBeenCalledTimes(1)
  })

  test("a clear this tab missed, found by a refused save or delete, ends the session the same way", () => {
    const ended = vi.fn()
    const stop = onComposerSessionEnded(ended)

    // The storage reports the refusal by invalidating itself.
    getComposerDraftStorage().invalidate()

    expect(reload).toHaveBeenCalledTimes(1)
    expect(ended).toHaveBeenCalledTimes(1)
    expect(useComposerDraftStore.getState().drafts).toEqual({})
    stop()
  })

  test("the tab that signs out ends its own session without reloading, and other tabs' clears do not reload it", async () => {
    const ended = vi.fn()
    const stop = onComposerSessionEnded(ended)

    await discardAllComposerDrafts()
    expect(ended).toHaveBeenCalledTimes(1)
    expect(isComposerSessionEnded()).toBe(true)
    expect(useComposerDraftStore.getState().drafts).toEqual({})

    otherTabClears()
    getComposerDraftStorage().invalidate()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(reload).not.toHaveBeenCalled()
    stop()
  })

  test("endComposerSession stops this tab at once and touches neither the storage nor the other tabs", async () => {
    const otherTab = new BroadcastChannel(COMPOSER_DRAFTS_CLEAR_CHANNEL)
    const heard = vi.fn()
    otherTab.addEventListener("message", heard)
    const clearAll = vi.spyOn(getComposerDraftStorage(), "clearAll")
    const ended = vi.fn()
    const stop = onComposerSessionEnded(ended)

    endComposerSession()
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(isComposerSessionEnded()).toBe(true)
    expect(ended).toHaveBeenCalledTimes(1)
    expect(useComposerDraftStore.getState().drafts).toEqual({})
    expect(clearAll).not.toHaveBeenCalled()
    expect(heard).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()

    // The commit and the broadcast are the later step, after the sign-out.
    await discardAllComposerDrafts()
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1))
    expect(ended).toHaveBeenCalledTimes(1)
    stop()
    otherTab.close()
  })

  test("a session that ended stays ended: a draft added later is not saved by this tab's storage", async () => {
    otherTabClears()
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))

    const record = {
      text: "late",
      attachments: [],
      batch: null,
      recovery: null,
    }
    const result = await getComposerDraftStorage().save(
      { userId: "u", workspaceId: "w", conversationId: "c1" },
      record,
    )

    expect(result).toBe("discarded")
  })

  test("sign-out here posts the broadcast only after the clear committed", async () => {
    const otherTab = new BroadcastChannel(COMPOSER_DRAFTS_CLEAR_CHANNEL)
    const heard = vi.fn()
    otherTab.addEventListener("message", heard)
    let commit: (epoch: number) => void = () => undefined
    vi.spyOn(getComposerDraftStorage(), "clearAll").mockReturnValueOnce(
      new Promise<number>((resolve) => {
        commit = resolve
      }),
    )

    const discarding = discardAllComposerDrafts()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(heard).not.toHaveBeenCalled()

    commit(7)
    await discarding
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1))
    otherTab.close()
  })

  test("sign-out still reaches the other tabs when the storage could not clear", async () => {
    const otherTab = new BroadcastChannel(COMPOSER_DRAFTS_CLEAR_CHANNEL)
    const heard = vi.fn()
    otherTab.addEventListener("message", heard)
    vi.spyOn(getComposerDraftStorage(), "clearAll").mockRejectedValueOnce(
      new Error("blocked"),
    )

    await discardAllComposerDrafts()

    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1))
    otherTab.close()
  })
})
