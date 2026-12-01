import { describe, expect, test } from "vitest"
import {
  buildCommentThreads,
  type CommentThreadItem,
} from "@/features/channel-posts/lib/comment-thread"

const c = (
  id: string,
  parentCommentId: string | null = null,
): CommentThreadItem => ({
  id,
  parentCommentId,
})

const shape = (items: CommentThreadItem[]) =>
  buildCommentThreads(items).map((thread) => [
    thread.comment.id,
    thread.replies.map((reply) => reply.id),
  ])

describe("buildCommentThreads", () => {
  test("puts a reply under its parent and keeps display order", () => {
    expect(shape([c("a"), c("b"), c("r1", "a"), c("r2", "a")])).toEqual([
      ["a", ["r1", "r2"]],
      ["b", []],
    ])
  })

  test("a reply of a reply goes under the topmost loaded ancestor", () => {
    expect(shape([c("a"), c("r1", "a"), c("r2", "r1"), c("r3", "r2")])).toEqual(
      [["a", ["r1", "r2", "r3"]]],
    )
  })

  test("a reply whose parent is not loaded is a root, and re-parents once the parent loads", () => {
    expect(shape([c("r1", "a"), c("b")])).toEqual([
      ["r1", []],
      ["b", []],
    ])
    expect(shape([c("a"), c("r1", "a"), c("b")])).toEqual([
      ["a", ["r1"]],
      ["b", []],
    ])
  })

  test("a chain whose middle is missing hangs under the topmost loaded ancestor", () => {
    expect(shape([c("r2", "r1"), c("r3", "r2")])).toEqual([["r2", ["r3"]]])
  })

  test("a self-parent comment is a root", () => {
    expect(shape([c("a", "a")])).toEqual([["a", []]])
  })

  test("a two-node cycle makes both roots in display order", () => {
    expect(shape([c("a", "b"), c("b", "a")])).toEqual([
      ["a", []],
      ["b", []],
    ])
  })

  test("a longer cycle makes every member a root, and a reply into it hangs under the member it reaches", () => {
    expect(shape([c("a", "c"), c("b", "a"), c("c", "b"), c("x", "b")])).toEqual(
      [
        ["a", []],
        ["b", ["x"]],
        ["c", []],
      ],
    )
  })

  test("a duplicate across pages keeps the first occurrence", () => {
    const first = { id: "a", parentCommentId: null, text: "first" }
    const second = { id: "a", parentCommentId: null, text: "second" }
    const threads = buildCommentThreads([first, second, c("r", "a")])
    expect(threads).toHaveLength(1)
    expect(threads[0]?.comment).toBe(first)
    expect(threads[0]?.replies.map((reply) => reply.id)).toEqual(["r"])
  })

  test("a merged view of several posts threads by id only", () => {
    expect(
      shape([c("p1a"), c("p2a"), c("p2r", "p2a"), c("p1r", "p1a")]),
    ).toEqual([
      ["p1a", ["p1r"]],
      ["p2a", ["p2r"]],
    ])
  })

  test("a reply whose parent was filtered out stays a root", () => {
    expect(shape([c("r", "filtered"), c("b")])).toEqual([
      ["r", []],
      ["b", []],
    ])
  })

  test("a reply to a deleted parent stays a root", () => {
    expect(shape([c("r", "deleted")])).toEqual([["r", []]])
  })

  test("an empty list gives no threads", () => {
    expect(buildCommentThreads([])).toEqual([])
  })
})
