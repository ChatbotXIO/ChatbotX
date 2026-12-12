import { describe, expect, test } from "vitest"
import { bucketByAge } from "../src/sharding/message/repository/age-buckets"
import { earliestContactGroups } from "../src/sharding/message/repository/timeline-reader/window-queries"

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date("2026-12-12T00:00:00.000Z")
const ago = (days: number): Date => new Date(NOW.getTime() - days * DAY_MS)

describe("bucketByAge", () => {
  test("groups by age, newest first, each bucket bounded by its own oldest instant", () => {
    const items = [
      { id: "a", at: ago(1) },
      { id: "b", at: ago(20) },
      { id: "c", at: ago(60) },
      { id: "d", at: ago(400) },
      { id: "e", at: ago(2000) },
      { id: "f", at: ago(3000) },
    ]

    const buckets = bucketByAge(items, (item) => item.at, NOW)

    expect(
      buckets.map((bucket) => bucket.items.map((item) => item.id)),
    ).toEqual([["a", "b"], ["c"], ["d"], ["e", "f"]])
    expect(buckets.map((bucket) => bucket.lowerBound)).toEqual([
      ago(20),
      ago(60),
      ago(400),
      ago(3000),
    ])
  })

  test("returns no bucket for no item", () => {
    expect(bucketByAge([], () => NOW, NOW)).toEqual([])
  })
})

describe("earliestContactGroups", () => {
  const client = {} as never
  const shard = { id: "local" }
  const unverified = (workspaceId: string, conversationIds: string[]) => ({
    floors: null,
    scan: { client, shard, conversationIds, lowerLimit: null } as never,
    workspaceId,
  })
  const verified = (workspaceId: string, floors: [string, Date][]) => ({
    floors: new Map(floors),
    scan: {
      client,
      shard,
      conversationIds: floors.map(([id]) => id),
      lowerLimit: floors.reduce(
        (oldest, [, floor]) => (floor < oldest ? floor : oldest),
        floors[0]?.[1] as Date,
      ),
    } as never,
    workspaceId,
  })

  test("reads the unverified scans of every workspace in one unbounded statement", () => {
    expect(
      earliestContactGroups([
        unverified("a", ["1", "2"]),
        unverified("b", ["1"]),
      ]),
    ).toEqual([
      {
        conversationIds: ["1", "2", "1"],
        floors: null,
        lowerLimit: null,
        workspaceIds: ["a", "a", "b"],
      },
    ])
  })

  test("pools verified scans of several workspaces by floor age, each conversation with its own floor", () => {
    const groups = earliestContactGroups(
      [
        verified("a", [
          ["1", ago(2)],
          ["3", ago(900)],
        ]),
        verified("b", [["1", ago(3)]]),
      ],
      NOW,
    )

    expect(groups).toEqual([
      {
        conversationIds: ["1", "1"],
        floors: [ago(2), ago(3)],
        lowerLimit: ago(3),
        workspaceIds: ["a", "b"],
      },
      {
        conversationIds: ["3"],
        floors: [ago(900)],
        lowerLimit: ago(900),
        workspaceIds: ["a"],
      },
    ])
  })

  test("an unverified scan never widens a verified bucket and keeps its own statement", () => {
    const groups = earliestContactGroups(
      [verified("a", [["1", ago(2)]]), unverified("b", ["9"])],
      NOW,
    )

    expect(groups).toEqual([
      {
        conversationIds: ["1"],
        floors: [ago(2)],
        lowerLimit: ago(2),
        workspaceIds: ["a"],
      },
      {
        conversationIds: ["9"],
        floors: null,
        lowerLimit: null,
        workspaceIds: ["b"],
      },
    ])
  })
})
