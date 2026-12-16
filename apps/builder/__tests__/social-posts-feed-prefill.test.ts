import { describe, expect, test } from "vitest"
import {
  buildContent,
  preselectSingleDestination,
} from "@/features/social-posts/lib/composer-state"
import { withFeedPrefill } from "@/features/social-posts/lib/feed-prefill"
import type { PublishDestinationGroup } from "@/features/social-posts/lib/publish-destination-options"

const page = (id: string, state: string) => ({
  avatar: null,
  id,
  isActive: true,
  name: id,
  provider: "facebook",
  state,
})
const groups = [
  {
    destinations: [page("d1", "ready"), page("d2", "ready")],
    provider: "facebook",
  },
  { destinations: [page("gone", "inboxDisconnected")], provider: "facebook" },
] as unknown as PublishDestinationGroup[]
const prefill = {
  imageUrl: "https://example.com/a.jpg",
  linkUrl: "https://example.com/a",
  signatureId: "s1",
  targets: [
    { destinationId: "d1", text: null },
    { destinationId: "d2", text: "Own text" },
    { destinationId: "gone", text: null },
  ],
  text: "Shared",
  title: "A",
}

describe("a post made from a feed item", () => {
  test("starts with the feed's pages that can publish, their own texts and the signature", () => {
    const state = withFeedPrefill(
      preselectSingleDestination(groups),
      prefill,
      groups,
    )

    expect(state.signatureId).toBe("s1")
    expect(buildContent(state)).toMatchObject({
      linkUrl: "https://example.com/a",
      targets: [
        { destinationId: "d1" },
        { destinationId: "d2", text: "Own text" },
      ],
      text: "Shared",
    })
  })

  test("keeps the composer's own start when none of the feed's pages can publish", () => {
    const start = preselectSingleDestination(groups)

    expect(
      withFeedPrefill(
        start,
        { ...prefill, targets: [{ destinationId: "gone", text: null }] },
        groups,
      ).targets,
    ).toEqual(start.targets)
  })
})
