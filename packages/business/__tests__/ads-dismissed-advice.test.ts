import { beforeEach, describe, expect, test, vi } from "vitest"

// ads.dismissAdvice / ads.restoreAdvice / ads.listDismissedAdvice: our own hide
// of a network's advice. The table is covered on a real database in
// packages/database/__tests__/integration/ads-dismissed-advice-repository.test.ts.
const repository = vi.hoisted(() => ({
  dismiss: vi.fn(),
  restore: vi.fn(),
  list: vi.fn(),
}))
const network = vi.hoisted(() => ({ call: vi.fn() }))

vi.mock("@chatbotx.io/database/repositories/ads-dismissed-advice", () => ({
  adsDismissedAdviceRepository: repository,
}))
// Hiding advice never reaches a network: any call to Meta fails the test.
vi.mock("@chatbotx.io/integration-facebook-ads", () => ({
  listAccountCampaigns: network.call,
  updateObjectFields: network.call,
  deleteObject: network.call,
  copyObject: network.call,
}))

import {
  dismissAdsAdvice,
  listDismissedAdvice,
  restoreAdsAdvice,
} from "../src/ads-entity-management/dismissed-advice"

const advice = {
  network: "meta",
  level: "campaign",
  id: "120001",
  adviceKey: "CAMPAIGN_BUDGET",
} as const

beforeEach(() => {
  repository.dismiss.mockReset().mockResolvedValue(true)
  repository.restore.mockReset().mockResolvedValue(undefined)
  repository.list.mockReset().mockResolvedValue([])
  network.call.mockReset()
})

describe("dismissing advice", () => {
  test("stores the workspace's hide for the object and advice, with who hid it, and calls no network", async () => {
    const answer = await dismissAdsAdvice(
      { ...advice, workspaceId: "7" },
      { userId: "u1" },
    )

    expect(answer).toEqual({ dismissed: true })
    expect(repository.dismiss).toHaveBeenCalledWith({
      workspaceId: "7",
      network: "meta",
      level: "campaign",
      objectKey: "120001",
      adviceKey: "CAMPAIGN_BUDGET",
      dismissedByUserId: "u1",
    })
    expect(network.call).not.toHaveBeenCalled()
  })

  test("a workspace being deleted takes no new hide: dismissed is false", async () => {
    repository.dismiss.mockResolvedValue(false)

    const answer = await dismissAdsAdvice(
      { ...advice, workspaceId: "7" },
      { userId: null },
    )

    expect(answer).toEqual({ dismissed: false })
  })

  test("an empty advice name or an unknown level is refused before anything is stored", async () => {
    await expect(
      dismissAdsAdvice(
        { ...advice, adviceKey: " ", workspaceId: "7" },
        { userId: null },
      ),
    ).rejects.toThrow()
    await expect(
      dismissAdsAdvice(
        { ...advice, level: "account" as never, workspaceId: "7" },
        { userId: null },
      ),
    ).rejects.toThrow()
    expect(repository.dismiss).not.toHaveBeenCalled()
  })
})

describe("restoring and listing", () => {
  test("restoring shows the advice again for the workspace's own object only", async () => {
    const answer = await restoreAdsAdvice({ ...advice, workspaceId: "7" })

    expect(answer).toEqual({ restored: true })
    expect(repository.restore).toHaveBeenCalledWith({
      workspaceId: "7",
      network: "meta",
      level: "campaign",
      objectKey: "120001",
      adviceKey: "CAMPAIGN_BUDGET",
    })
    expect(network.call).not.toHaveBeenCalled()
  })

  test("the list names each hidden item by the network's own object id and advice type", async () => {
    repository.list.mockResolvedValue([
      {
        network: "meta",
        level: "adSet",
        objectKey: "120002",
        adviceKey: "KEYWORD",
        createdAt: new Date("2026-12-27T01:00:00Z"),
      },
    ])

    const answer = await listDismissedAdvice("7")

    expect(repository.list).toHaveBeenCalledWith({ workspaceId: "7" })
    expect(answer).toEqual({
      dismissed: [
        {
          network: "meta",
          level: "adSet",
          id: "120002",
          adviceKey: "KEYWORD",
          dismissedAt: "2026-12-27T01:00:00.000Z",
        },
      ],
    })
  })
})
