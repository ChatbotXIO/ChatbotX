import { describe, expect, test } from "vitest"
import {
  matchTurnsToReplies,
  TURN_BEFORE_REPLY_MS,
  TURN_MATCH_MARGIN_MS,
} from "@/features/meta-business-agent/lib/match-test-turns"

const reply = (
  replyId: number,
  sentAtMs: number,
  receivedAtMs: number,
  repliedAtMs: number | null = null,
) => ({
  replyId,
  sentAtMs,
  receivedAtMs,
  repliedAtMs,
})
const turn = (turnId: string, startedAtMs: number | null) => ({
  turnId,
  startedAtMs,
})

describe("matchTurnsToReplies", () => {
  test("matches a reply to the single turn that started between send and reply", () => {
    const result = matchTurnsToReplies(
      [reply(1, 100_000, 106_000)],
      [turn("a", 101_000)],
    )

    expect(result.get(1)).toBe("a")
  })

  test("allows clock skew around the send and the reply", () => {
    const result = matchTurnsToReplies(
      [reply(1, 100_000, 106_000), reply(2, 200_000, 206_000)],
      [
        turn("early", 100_000 - TURN_MATCH_MARGIN_MS),
        turn("late", 206_000 + TURN_MATCH_MARGIN_MS),
      ],
    )

    expect([result.get(1), result.get(2)]).toEqual(["early", "late"])
  })

  test("does not match a turn outside the window", () => {
    const result = matchTurnsToReplies(
      [reply(1, 100_000, 106_000)],
      [
        turn("before", 100_000 - TURN_MATCH_MARGIN_MS - 1),
        turn("after", 106_000 + TURN_MATCH_MARGIN_MS + 1),
      ],
    )

    expect(result.get(1)).toBeNull()
  })

  test("gives each of two replies its own turn", () => {
    const result = matchTurnsToReplies(
      [reply(1, 100_000, 106_000), reply(2, 160_000, 166_000)],
      [turn("a", 101_000), turn("b", 161_000)],
    )

    expect([result.get(1), result.get(2)]).toEqual(["a", "b"])
  })

  test("ignores turns without a start time", () => {
    const result = matchTurnsToReplies(
      [reply(1, 100_000, 106_000)],
      [turn("a", null)],
    )

    expect(result.get(1)).toBeNull()
  })

  test("returns null when more than one turn qualifies and sets them aside", () => {
    const result = matchTurnsToReplies(
      [reply(1, 100_000, 106_000), reply(2, 160_000, 166_000)],
      [turn("a", 101_000), turn("b", 102_000), turn("c", 161_000)],
    )

    expect([result.get(1), result.get(2)]).toEqual([null, "c"])
  })

  test("uses a turn only once, whatever order the replies are given in", () => {
    const result = matchTurnsToReplies(
      [reply(2, 160_000, 166_000), reply(1, 100_000, 106_000)],
      [turn("a", 101_000), turn("b", 161_000)],
    )

    expect([result.get(1), result.get(2)]).toEqual(["a", "b"])
  })

  test("with Meta's reply time a turn qualifies only when it started at most 60 s before it", () => {
    const result = matchTurnsToReplies(
      [reply(1, 100_000, 106_000, 150_000)],
      [
        turn("tooOld", 150_000 - TURN_BEFORE_REPLY_MS - 1),
        turn("inside", 150_000 - TURN_BEFORE_REPLY_MS),
        turn("afterReply", 150_001),
      ],
    )

    expect(result.get(1)).toBe("inside")
  })

  test("with Meta's reply time the browser window no longer decides", () => {
    const result = matchTurnsToReplies(
      [reply(1, 100_000, 106_000, 180_000)],
      [turn("inBrowserWindowOnly", 101_000)],
    )

    expect(result.get(1)).toBeNull()
  })

  test("does not change its inputs", () => {
    const replies = [reply(2, 160_000, 166_000), reply(1, 100_000, 106_000)]

    matchTurnsToReplies(replies, [])

    expect(replies.map((entry) => entry.replyId)).toEqual([2, 1])
  })
})
