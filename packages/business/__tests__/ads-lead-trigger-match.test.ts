// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const findAdAccountId = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/database/repositories/ads-ad-ownership", () => ({
  adsAdOwnershipRepository: { findAdAccountId },
}))

import { leadMatchesTriggerCondition } from "../src/ads-lead/trigger-match"

const event = {
  network: "meta",
  adNetwork: "meta",
  formId: "f-1",
  adId: "ad-1",
}
const match = (value: unknown, override: Partial<typeof event> = {}) =>
  leadMatchesTriggerCondition({
    workspaceId: "ws-1",
    value,
    event: { ...event, ...override },
  })

describe("leadMatchesTriggerCondition", () => {
  beforeEach(() => {
    findAdAccountId.mockReset()
  })

  test("an empty condition matches any lead", async () => {
    await expect(match(null)).resolves.toBe(true)
    await expect(match({})).resolves.toBe(true)
  })

  test("a pinned network and form must both match", async () => {
    await expect(match({ network: "meta", formId: "f-1" })).resolves.toBe(true)
    await expect(match({ network: "none" })).resolves.toBe(false)
    await expect(match({ formId: "f-2" })).resolves.toBe(false)
    await expect(match({ formId: "f-1" }, { formId: undefined })).resolves.toBe(
      false,
    )
  })

  test("a pinned ad account matches through the ad's recorded owner", async () => {
    findAdAccountId.mockResolvedValue("act-1")

    await expect(match({ adAccountId: "act-1" })).resolves.toBe(true)
    await expect(match({ adAccountId: "act-2" })).resolves.toBe(false)
    expect(findAdAccountId).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      network: "meta",
      adKey: "ad-1",
    })
  })

  test("a pinned ad account never matches a lead whose ad or owner is unknown", async () => {
    findAdAccountId.mockResolvedValue(null)

    await expect(match({ adAccountId: "act-1" })).resolves.toBe(false)
    await expect(
      match({ adAccountId: "act-1" }, { adId: undefined }),
    ).resolves.toBe(false)
    await expect(
      match({ adAccountId: "act-1" }, { adNetwork: undefined }),
    ).resolves.toBe(false)
  })

  test("a condition value that cannot be read matches nothing", async () => {
    await expect(match({ network: 5 })).resolves.toBe(false)
  })
})
