import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  createInboxMembershipRefresher,
  MEMBERSHIP_COALESCE_MS,
  MEMBERSHIP_INTERVAL_MAX_ROWS,
  MEMBERSHIP_MIN_REQUEST_SPACING_MS,
  MEMBERSHIP_RETRY_DELAY_MS,
  type MembershipRow,
} from "../src/features/conversations/lib/inbox-membership-refresher"

const row = (id: string): MembershipRow => ({
  id,
  lastActivityAt: null,
  contactRepliedAt: null,
})

const setup = (
  overrides: Partial<Parameters<typeof createInboxMembershipRefresher>[0]> = {},
) => {
  let identity: unknown = "filters-1"
  const loaded = new Set(["1", "2", "3"])
  const fetchMembership = vi.fn(async (ids: string[]) => ids.map(row))
  const apply = vi.fn()
  let clock = 0
  const endCheck = vi.fn()
  const refresher = createInboxMembershipRefresher({
    apply,
    beginCheck: () => {
      clock += 1
      return clock
    },
    endCheck,
    fetchMembership,
    isLoaded: (id) => loaded.has(id),
    isActive: () => true,
    isRetryable: () => true,
    listIdentity: () => identity,
    loadedIds: () => [...loaded],
    ...overrides,
  })
  return {
    apply,
    endCheck,
    fetchMembership,
    loaded,
    refresher,
    changeList: () => {
      identity = {}
    },
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("inbox membership refresher", () => {
  test("a burst of events is one request for the loaded ids only", async () => {
    const { apply, fetchMembership, refresher } = setup()
    refresher.notify(["1"])
    refresher.notify(["2", "2", "404"])
    refresher.notify(["1"])
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_COALESCE_MS)
    expect(fetchMembership).toHaveBeenCalledTimes(1)
    expect(fetchMembership).toHaveBeenCalledWith(["1", "2"])
    expect(apply).toHaveBeenCalledWith(["1", "2"], [row("1"), row("2")], 1)
  })

  test("an answer that arrives after the filters changed is ignored", async () => {
    let release: (rows: MembershipRow[]) => void = () => undefined
    const { apply, changeList, refresher } = setup({
      fetchMembership: () => new Promise((resolve) => (release = resolve)),
    })
    refresher.notify(["1"])
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_COALESCE_MS)
    changeList()
    release([])
    await vi.advanceTimersByTimeAsync(0)
    expect(apply).not.toHaveBeenCalled()
  })

  test("asks in batches of at most 50 ids", async () => {
    const ids = Array.from({ length: 120 }, (_, index) => String(index))
    const { fetchMembership, refresher } = setup({
      isLoaded: () => true,
      loadedIds: () => ids,
    })
    refresher.notify(ids)
    await vi.advanceTimersByTimeAsync(
      MEMBERSHIP_COALESCE_MS + 2 * MEMBERSHIP_MIN_REQUEST_SPACING_MS,
    )
    expect(fetchMembership.mock.calls.map(([batch]) => batch.length)).toEqual([
      50, 50, 20,
    ])
  })

  test("two requests are never closer than the minimum spacing, however steady the events are", async () => {
    const { fetchMembership, refresher } = setup()
    refresher.notify(["1"])
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_COALESCE_MS)
    expect(fetchMembership).toHaveBeenCalledTimes(1)

    refresher.notify(["2"])
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_MIN_REQUEST_SPACING_MS - 1000)
    expect(fetchMembership).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchMembership).toHaveBeenCalledTimes(2)
  })

  test("rechecks the loaded rows for lists no event follows", async () => {
    const { fetchMembership, refresher } = setup()
    refresher.recheckLoaded()
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_COALESCE_MS)
    expect(fetchMembership).toHaveBeenCalledWith(["1", "2", "3"])
  })

  test("each interval pass starts after the last one, so rows past the cap are reached", async () => {
    const ids = Array.from(
      { length: MEMBERSHIP_INTERVAL_MAX_ROWS + 10 },
      (_, index) => String(index),
    )
    const { fetchMembership, refresher } = setup({
      isLoaded: () => true,
      loadedIds: () => ids,
    })
    const asked = async () => {
      fetchMembership.mockClear()
      refresher.recheckLoaded()
      await vi.advanceTimersByTimeAsync(MEMBERSHIP_MIN_REQUEST_SPACING_MS * 5)
      return fetchMembership.mock.calls.flatMap(([batch]) => batch)
    }
    expect(await asked()).toEqual(ids.slice(0, MEMBERSHIP_INTERVAL_MAX_ROWS))
    expect(await asked()).toEqual(ids.slice(MEMBERSHIP_INTERVAL_MAX_ROWS))
    expect(await asked()).toEqual(ids.slice(0, MEMBERSHIP_INTERVAL_MAX_ROWS))
  })

  test("a row that moves to the top between passes is still reached in the same cycle", async () => {
    let ids = Array.from(
      { length: MEMBERSHIP_INTERVAL_MAX_ROWS + 10 },
      (_, index) => String(index),
    )
    const { fetchMembership, refresher } = setup({
      isLoaded: () => true,
      loadedIds: () => ids,
    })
    const asked = async () => {
      fetchMembership.mockClear()
      refresher.recheckLoaded()
      await vi.advanceTimersByTimeAsync(MEMBERSHIP_MIN_REQUEST_SPACING_MS * 5)
      return fetchMembership.mock.calls.flatMap(([batch]) => batch)
    }
    await asked()
    const moved = ids.at(-1) as string
    ids = [moved, ...ids.slice(0, -1)]
    expect(await asked()).toContain(moved)
  })

  test("a new list starts a new cycle, so rows checked for the old list are checked again", async () => {
    const ids = Array.from(
      { length: MEMBERSHIP_INTERVAL_MAX_ROWS + 10 },
      (_, index) => String(index),
    )
    const { changeList, fetchMembership, refresher } = setup({
      isLoaded: () => true,
      loadedIds: () => ids,
    })
    refresher.recheckLoaded()
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_MIN_REQUEST_SPACING_MS * 5)
    changeList()
    fetchMembership.mockClear()
    refresher.recheckLoaded()
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_MIN_REQUEST_SPACING_MS * 5)
    expect(fetchMembership.mock.calls.flatMap(([batch]) => batch)).toEqual(
      ids.slice(0, MEMBERSHIP_INTERVAL_MAX_ROWS),
    )
  })

  test("a failed batch is retried later and given up after three tries", async () => {
    const onGiveUp = vi.fn()
    const fetchMembership = vi.fn().mockRejectedValue(new Error("down"))
    const { refresher } = setup({ fetchMembership, onGiveUp })
    refresher.notify(["1"])
    await vi.advanceTimersByTimeAsync(
      MEMBERSHIP_COALESCE_MS + 2 * (MEMBERSHIP_RETRY_DELAY_MS + 1000),
    )
    expect(fetchMembership).toHaveBeenCalledTimes(3)
    expect(onGiveUp).toHaveBeenCalledWith(["1"], expect.any(Error))
  })

  test("ids that wait while the filters are cleared are forgotten, not sent", async () => {
    let isActive = true
    const { refresher, fetchMembership } = setup({ isActive: () => isActive })
    refresher.notify(["1", "2"])
    isActive = false
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_COALESCE_MS)
    isActive = true
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_MIN_REQUEST_SPACING_MS * 2)
    expect(fetchMembership).not.toHaveBeenCalled()
  })

  test("a batch the server rejected is dropped at once, not asked again", async () => {
    const onGiveUp = vi.fn()
    const fetchMembership = vi.fn().mockRejectedValue(new Error("422"))
    const { refresher } = setup({
      fetchMembership,
      isRetryable: () => false,
      onGiveUp,
    })
    refresher.notify(["1"])
    await vi.advanceTimersByTimeAsync(
      MEMBERSHIP_COALESCE_MS + 3 * MEMBERSHIP_RETRY_DELAY_MS,
    )
    expect(fetchMembership).toHaveBeenCalledTimes(1)
    expect(onGiveUp).toHaveBeenCalledWith(["1"], expect.any(Error))
  })

  test("an event during a request is answered by the next one, and the stale answer cannot remove the row", async () => {
    let release: (rows: MembershipRow[]) => void = () => undefined
    const fetchMembership = vi
      .fn<(ids: string[]) => Promise<MembershipRow[]>>()
      .mockImplementationOnce(
        () => new Promise((resolve) => (release = resolve)),
      )
      .mockImplementation(async (ids) => ids.map(row))
    const { apply, refresher } = setup({ fetchMembership })
    refresher.notify(["1", "2"])
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_COALESCE_MS)

    // "1" changes while the answer is on its way; the answer says it is gone.
    refresher.notify(["1"])
    release([row("2")])
    await vi.advanceTimersByTimeAsync(0)

    expect(apply).toHaveBeenCalledWith(["2"], [row("2")], 1)

    await vi.advanceTimersByTimeAsync(MEMBERSHIP_MIN_REQUEST_SPACING_MS)
    expect(fetchMembership).toHaveBeenLastCalledWith(["1"])
    expect(apply).toHaveBeenLastCalledWith(["1"], [row("1")], 2)
  })

  test("the stamp is taken when the request is sent, and every request is ended, answered or not", async () => {
    let release: (rows: MembershipRow[]) => void = () => undefined
    const fetchMembership = vi
      .fn<(ids: string[]) => Promise<MembershipRow[]>>()
      .mockImplementationOnce(
        () => new Promise((resolve) => (release = resolve)),
      )
      .mockRejectedValueOnce(new Error("offline"))
    const { apply, changeList, endCheck, refresher } = setup({
      fetchMembership,
      isRetryable: () => false,
    })
    refresher.notify(["1"])
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_COALESCE_MS)
    expect(endCheck).not.toHaveBeenCalled()

    // The answer arrives for another list: dropped, yet the request is over.
    changeList()
    release([])
    await vi.advanceTimersByTimeAsync(0)
    expect(apply).not.toHaveBeenCalled()
    expect(endCheck).toHaveBeenLastCalledWith(1)

    refresher.notify(["2"])
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_MIN_REQUEST_SPACING_MS)
    expect(endCheck).toHaveBeenLastCalledWith(2)
  })

  test("dispose clears every timer and drops what is pending", async () => {
    const { fetchMembership, refresher } = setup()
    refresher.notify(["1"])
    refresher.dispose()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(MEMBERSHIP_COALESCE_MS * 5)
    expect(fetchMembership).not.toHaveBeenCalled()
  })
})
