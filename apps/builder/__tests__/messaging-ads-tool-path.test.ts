import { describe, expect, test } from "vitest"
import {
  buildMessagingAdsDashboardPath,
  buildMessagingAdsToolPath,
} from "@/features/ads-campaign/lib/tool-path"

describe("buildMessagingAdsToolPath", () => {
  test("returns the account list when no channel is given", () => {
    const path = buildMessagingAdsToolPath({ workspaceId: "ws_1" })

    expect(path).toBe("/space/ws_1/ads/click-to-message")
  })

  test("filters the list with the channel query", () => {
    const path = buildMessagingAdsToolPath({
      workspaceId: "ws_1",
      channel: "whatsapp",
    })

    expect(path).toBe("/space/ws_1/ads/click-to-message?channel=whatsapp")
  })

  test("appends an integration query param when channel and integrationId are given", () => {
    const path = buildMessagingAdsToolPath({
      workspaceId: "ws_1",
      channel: "messenger",
      integrationId: "im_1",
    })

    expect(path).toBe(
      "/space/ws_1/ads/click-to-message?channel=messenger&integration=im_1",
    )
  })

  test("URL-encodes an integration id that contains reserved characters", () => {
    const path = buildMessagingAdsToolPath({
      workspaceId: "ws_1",
      channel: "instagram",
      integrationId: "ii 1/2&3",
    })

    expect(path).toBe(
      "/space/ws_1/ads/click-to-message?channel=instagram&integration=ii+1%2F2%263",
    )
  })

  test("ignores integrationId when channel is not given", () => {
    const path = buildMessagingAdsToolPath({
      workspaceId: "ws_1",
      integrationId: "im_1",
    })

    expect(path).toBe("/space/ws_1/ads/click-to-message")
  })
})

describe("buildMessagingAdsDashboardPath", () => {
  test("links to the Ads Overview filtered to the channel and the inbox", () => {
    const path = buildMessagingAdsDashboardPath({
      workspaceId: "ws_1",
      channel: "whatsapp",
      inboxId: "11",
    })

    expect(path).toBe("/space/ws_1/ads/overview?channel=whatsapp&inboxIds=11")
  })
})
