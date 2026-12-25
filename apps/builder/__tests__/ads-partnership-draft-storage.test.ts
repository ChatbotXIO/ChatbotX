// @vitest-environment jsdom

import { beforeEach, describe, expect, test } from "vitest"
import {
  clearPartnershipDraft,
  loadPartnershipDraft,
  newPartnershipDraft,
  savePartnershipDraft,
} from "@/features/ads-campaign/lib/partnership-draft-storage"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const identity = { workspaceId: "ws_1", integrationId: "ig_1" }
const draft = {
  idempotencyKey: "a3b1c9d2-key",
  adAccountId: "act_9",
  name: "Creator ad",
  contentId: "m_1",
  dailyBudgetAmount: 20,
  countries: ["US", "VN"],
}

beforeEach(() => {
  window.sessionStorage.clear()
})

describe("partnership draft storage", () => {
  test("keeps what was typed so a reconnect does not lose it", () => {
    savePartnershipDraft(identity, draft)

    expect(loadPartnershipDraft(identity)).toEqual(draft)
  })

  test("is kept per workspace and Instagram channel", () => {
    savePartnershipDraft(identity, draft)

    expect(
      loadPartnershipDraft({ workspaceId: "ws_2", integrationId: "ig_1" }),
    ).toMatchObject({ name: "", contentId: "" })
    expect(
      loadPartnershipDraft({ workspaceId: "ws_1", integrationId: "ig_2" }),
    ).toMatchObject({ name: "", contentId: "" })
  })

  test("forgets the draft once cleared", () => {
    savePartnershipDraft(identity, draft)
    clearPartnershipDraft(identity)

    expect(loadPartnershipDraft(identity)).toMatchObject({ name: "" })
    expect(loadPartnershipDraft(identity).idempotencyKey).not.toBe(
      draft.idempotencyKey,
    )
  })

  test("ignores stored text that is not a draft", () => {
    window.sessionStorage.setItem(
      "partnershipAdDraft:ws_1:ig_1",
      '{"adAccountId":5}',
    )
    expect(loadPartnershipDraft(identity)).toMatchObject({ name: "" })

    window.sessionStorage.setItem("partnershipAdDraft:ws_1:ig_1", "not json")
    expect(loadPartnershipDraft(identity)).toMatchObject({ name: "" })
  })

  test("a new draft gets its own UUID idempotency key", () => {
    const first = newPartnershipDraft().idempotencyKey
    const second = newPartnershipDraft().idempotencyKey

    expect(first).toMatch(UUID)
    expect(second).not.toBe(first)
  })
})

describe("a draft saved before the budget became an amount", () => {
  test("is kept whole, with its budget held as minor units until the currency is known", () => {
    const { dailyBudgetAmount: _amount, ...rest } = draft
    window.sessionStorage.setItem(
      "partnershipAdDraft:ws_1:ig_1",
      JSON.stringify({ ...rest, dailyBudgetMinorUnits: 2000 }),
    )

    expect(
      loadPartnershipDraft({ workspaceId: "ws_1", integrationId: "ig_1" }),
    ).toEqual({ ...rest, legacyBudgetMinorUnits: 2000 })
  })
})
