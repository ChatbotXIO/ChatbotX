import { describe, expect, test } from "vitest"
import {
  profileSnapshotChannels,
  profileSnapshotFilterChannelOf,
  profileSnapshotFilterChannels,
  supportsLiveProfileSnapshot,
  supportsProfileSnapshot,
} from "../src/partials/contact"

describe("supportsProfileSnapshot", () => {
  test("accepts every channel in the capability list", () => {
    for (const channel of profileSnapshotChannels) {
      expect(supportsProfileSnapshot(channel)).toBe(true)
    }
  })

  test.each([
    "messenger",
    "whatsapp",
    "telegram",
    "webchat",
    "",
  ])("rejects %s", (channel) => {
    expect(supportsProfileSnapshot(channel)).toBe(false)
  })
})

describe("supportsLiveProfileSnapshot", () => {
  test("only Instagram is read live on contact reads", () => {
    expect(
      profileSnapshotChannels.filter((channel) =>
        supportsLiveProfileSnapshot(channel),
      ),
    ).toEqual(["instagram"])
  })

  test.each([
    "line",
    "tiktok",
    "messenger",
    "",
  ])("rejects %s, which has no snapshot handler", (channel) => {
    expect(supportsLiveProfileSnapshot(channel)).toBe(false)
  })
})

describe("profileSnapshotFilterChannels", () => {
  test("every filter on the snapshot columns names a channel that can capture one", () => {
    for (const channel of Object.values(profileSnapshotFilterChannels)) {
      expect(supportsProfileSnapshot(channel)).toBe(true)
    }
  })

  test("looks a filter up by name, nothing for any other field", () => {
    expect(profileSnapshotFilterChannelOf("followerCountOnInstagram")).toBe(
      "instagram",
    )
    expect(profileSnapshotFilterChannelOf("tags")).toBeUndefined()
  })
})
