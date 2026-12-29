import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  changeFake,
  recordFieldsInInventory,
  resetAdsChangeFake,
} from "./helpers/ads-change-fake"
import {
  account,
  adRow,
  mocks,
  resetAdsReportMocks,
  sourcesOf,
} from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// ads.deleteEntity / ads.previewDeleteEntity / ads.duplicateEntity for Meta
// (Stage 3 PR 18 and PR 16) through the whole write pipeline (claim, intent
// row, one send under the object's slot, history, recovery), against the shared
// report fakes. The Meta body of a copy (always PAUSED) is checked in
// integrations/facebook-ads/__tests__/object-structure.test.ts.
// ---------------------------------------------------------------------------

const meta = vi.hoisted(() => ({
  remove: vi.fn(),
  copy: vi.fn(),
  audit: vi.fn(),
  children: vi.fn(),
}))

// The approval policy is read by every delete: none is set here.
vi.mock("@chatbotx.io/database/repositories/ads-settings", () => ({
  adsSettingsRepository: { findSettings: vi.fn(() => Promise.resolve(null)) },
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("../src/ads-analytics/tiktok-network-adapter", () => ({
  tiktokReportingAdapter: {
    network: "tiktok",
    capabilities: { columns: {}, actions: {} },
    readLevel: vi.fn(),
  },
}))
vi.mock("../src/ads-analytics/google-network-adapter", () => ({
  googleReportingAdapter: {
    network: "google",
    capabilities: { columns: {}, actions: {} },
    readLevel: vi.fn(),
  },
}))
vi.mock(
  "@chatbotx.io/database/repositories/ads-change",
  async () => (await import("./helpers/ads-change-fake")).adsChangeModule,
)
vi.mock("../src/ads-entity-management/inventory-record", async () => {
  const fake = await import("./helpers/ads-change-fake")
  return {
    recordStatusInInventory: fake.recordInInventory,
    recordFieldsInInventory: fake.recordFieldsInInventory,
  }
})
vi.mock(
  "../src/ads-sync/service",
  async () => (await import("./helpers/ads-change-fake")).adsSyncServiceModule,
)
vi.mock("../src/audit/service", () => ({
  auditService: { record: meta.audit },
}))
vi.mock("@chatbotx.io/redis", async () => ({
  ...(await import("./helpers/ads-report-harness")).redisModule,
}))
vi.mock("../src/swr-cache", async () => ({
  ...(await import("./helpers/ads-report-harness")).swrModule,
}))
vi.mock("@chatbotx.io/utils/crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/utils/crypto")>()),
  ...(await import("./helpers/ads-report-harness")).sha256Module,
}))
vi.mock("../src/ads-conversion", async () => ({
  ...(await import("./helpers/ads-report-harness")).conversationCountsModule,
}))
vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => {
  const { mocks: fakes } = await import("./helpers/ads-report-harness")
  const original =
    await importOriginal<typeof import("@chatbotx.io/database/repositories")>()
  return {
    ...original,
    conversionEventRepository: { findIntegrationsByInboxIds: fakes.inboxes },
    workspaceRepository: { listTimezones: fakes.workspaceTimezones },
    advertisingTreeRepository: {
      ...original.advertisingTreeRepository,
      countChildrenOfObject: meta.children,
    },
  }
})
vi.mock("../src/ads-analytics/reporting-sources", async () => ({
  ...(await import("./helpers/ads-report-harness")).reportingSourcesModule,
}))
vi.mock("@chatbotx.io/integration-facebook-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-facebook-ads")
  >()),
  ...(await import("./helpers/ads-report-harness")).metaReaders,
  deleteObject: meta.remove,
  copyObject: meta.copy,
}))

import { FacebookAdsException } from "@chatbotx.io/integration-facebook-ads"
import {
  deleteAdsEntity,
  duplicateAdsEntity,
  previewDeleteAdsEntity,
  recoverAdsChangeRequests,
} from "../src/ads-entity-management"

const WORKSPACE = "1"
const ACTOR = { via: "token", credentialId: "api-token:1" } as const
const OTHER_ACTOR = { via: "token", credentialId: "api-token:2" } as const

type Raw = { name: string }
const campaigns = new Map<string, Raw>()
const adSets = new Map<string, Raw>()

const listOf = (objects: Map<string, Raw>) => ({
  data: [...objects].map(([id, raw]) => ({
    id,
    name: raw.name,
    configuredStatus: "ACTIVE",
    effectiveStatus: "ACTIVE",
    issues: [],
    budget: null,
    campaignId: "100",
  })),
  truncated: false,
})

const CAMPAIGN = { level: "campaign", id: "100" } as const
const AD_SET = { level: "adSet", id: "200" } as const
type Target = { level: "campaign" | "adSet" | "ad"; id: string }

const lostAnswer = () =>
  new FacebookAdsException(
    "timeout",
    400,
    "facebookAdsError",
    undefined,
    "network",
  )

const preview = (
  target: Target,
  actor: typeof ACTOR | typeof OTHER_ACTOR = ACTOR,
) =>
  previewDeleteAdsEntity(
    { workspaceId: WORKSPACE, network: "meta", ...target },
    actor,
  )
const remove = (
  target: Target,
  previewToken: string | undefined,
  options: Parameters<typeof deleteAdsEntity>[2] = {},
  actor: typeof ACTOR | typeof OTHER_ACTOR = ACTOR,
) =>
  deleteAdsEntity(
    { workspaceId: WORKSPACE, network: "meta", ...target, previewToken },
    actor,
    options,
  )
const previewAndRemove = async (
  target: Target,
  options: Parameters<typeof deleteAdsEntity>[2] = {},
) => {
  const seen = await preview(target)
  return {
    seen,
    ...(await remove(target, seen.previewToken ?? undefined, options)),
  }
}
const duplicate = (
  target: Target,
  extra: { deepCopy?: boolean } = {},
  options: Parameters<typeof duplicateAdsEntity>[2] = {},
) =>
  duplicateAdsEntity(
    { workspaceId: WORKSPACE, network: "meta", ...target, ...extra },
    ACTOR,
    options,
  )

beforeEach(() => {
  resetAdsReportMocks()
  resetAdsChangeFake()
  recordFieldsInInventory.mockClear()
  meta.audit.mockReset().mockResolvedValue(true)
  mocks.sources.current = sourcesOf({ accounts: [account("act_1")] })
  campaigns.clear()
  adSets.clear()
  campaigns.set("100", { name: "Spring sale" })
  adSets.set("200", { name: "Hanoi" })
  mocks.campaigns.mockImplementation(() => Promise.resolve(listOf(campaigns)))
  mocks.adSets.mockImplementation(() => Promise.resolve(listOf(adSets)))
  mocks.inventory.mockResolvedValue({ data: [], truncated: false })
  meta.children.mockReset().mockResolvedValue({ adSets: 2, ads: 3 })
  // Meta deletes the object and answers success.
  meta.remove.mockReset().mockImplementation((input: { objectId: string }) => {
    campaigns.delete(input.objectId)
    adSets.delete(input.objectId)
    return Promise.resolve({ isSuccess: true })
  })
  meta.copy.mockReset().mockResolvedValue({ copiedId: "900" })
})

describe("preview of a delete", () => {
  test("reads the object live: its name, what goes with it and a token", async () => {
    const seen = await preview(CAMPAIGN)

    expect(seen).toMatchObject({
      id: "100",
      name: "Spring sale",
      adAccountId: "act_1",
      childCounts: { adSets: 2, ads: 3 },
      refused: null,
      expiresInSeconds: 600,
    })
    expect(seen.previewToken).toEqual(expect.any(String))
    expect(meta.remove).not.toHaveBeenCalled()
    expect(meta.children).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "campaign",
        key: "100",
        accountKey: "act_1",
      }),
    )
  })

  test("an object that is not ours is refused and gets no token; another network is not supported", async () => {
    const foreign = await preview({ level: "adSet", id: "999" })
    const google = await previewDeleteAdsEntity(
      { workspaceId: WORKSPACE, network: "google", ...AD_SET },
      ACTOR,
    )

    expect(foreign).toMatchObject({ refused: "notFound", previewToken: null })
    expect(google).toMatchObject({
      refused: "notSupported",
      previewToken: null,
    })
  })
})

describe("an ad Meta still answers for after it was deleted", () => {
  const AD = { level: "ad", id: "300" } as const
  const adRead = (status: string) => {
    // The account's ad list holds it (that is how an id is resolved to its account) and the by-id read shows its switch.
    mocks.inventory.mockResolvedValue({
      data: [adRow("300", { status })],
      truncated: false,
    })
    mocks.lookup.mockResolvedValue([
      { id: "300", name: "Ad", status, effective_status: status },
    ])
  }

  test("is not offered for a delete again: preview and delete say not found", async () => {
    adRead("DELETED")

    const seen = await preview(AD)

    expect(seen).toMatchObject({ refused: "notFound", previewToken: null })
  })

  test("after a lost answer a DELETED read-back means it is gone: unverified, the row applied, nothing sent twice", async () => {
    adRead("ACTIVE")
    meta.remove.mockImplementationOnce(() => {
      adRead("DELETED")
      return Promise.reject(lostAnswer())
    })

    const { result } = await previewAndRemove(AD)

    expect(result).toMatchObject({ outcome: "unverified" })
    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "applied",
      code: "unattributed",
    })
    expect(meta.remove).toHaveBeenCalledTimes(1)
  })
})

describe("delete", () => {
  test("preview then delete: one DELETE, the row is deleted only from Meta's confirmation, history, audit and inventory", async () => {
    const { seen, result } = await previewAndRemove(CAMPAIGN)

    expect(seen.refused).toBeNull()
    expect(result).toMatchObject({
      id: "100",
      outcome: "deleted",
      adAccountId: "act_1",
    })
    expect(result.code).toBeUndefined()
    expect(meta.remove).toHaveBeenCalledTimes(1)
    expect(meta.remove.mock.calls[0]?.[0]).toMatchObject({ objectId: "100" })
    const [request] = changeFake.requests
    expect(request?.state).toBe("done")
    expect(request?.rows.get(0)).toMatchObject({
      field: "delete",
      target: "deleted",
      observed: "deleted",
      state: "applied",
    })
    expect(meta.audit).toHaveBeenCalledTimes(1)
    expect(recordFieldsInInventory).toHaveBeenCalledTimes(1)
    expect(recordFieldsInInventory.mock.calls[0]?.[0]).toMatchObject({
      level: "campaign",
      objects: [
        {
          objectKey: "100",
          fields: expect.objectContaining({ status: "deleted" }),
        },
      ],
    })
  })

  test("without a preview token nothing is claimed or sent", async () => {
    const { result } = await remove(CAMPAIGN, undefined)

    expect(result).toMatchObject({
      outcome: "rejected",
      code: "previewRequired",
    })
    expect(meta.remove).not.toHaveBeenCalled()
    expect(changeFake.requests).toHaveLength(0)
  })

  test("a token works once", async () => {
    const seen = await preview(AD_SET)
    const first = await remove(AD_SET, seen.previewToken ?? "")
    adSets.set("200", { name: "Hanoi" })
    const second = await remove(AD_SET, seen.previewToken ?? "")

    expect(first.result.outcome).toBe("deleted")
    expect(second.result).toMatchObject({ code: "previewRequired" })
    expect(meta.remove).toHaveBeenCalledTimes(1)
  })

  test("a token that is unknown or expired is refused", async () => {
    const { result } = await remove(
      AD_SET,
      "00000000-0000-4000-8000-000000000000",
    )

    expect(result).toMatchObject({ code: "previewRequired" })
    expect(meta.remove).not.toHaveBeenCalled()
  })

  test("a token of another object does not work and is spent", async () => {
    const seen = await preview(AD_SET)

    const other = await remove(CAMPAIGN, seen.previewToken ?? "")
    const again = await remove(AD_SET, seen.previewToken ?? "")

    expect(other.result).toMatchObject({ code: "previewRequired" })
    expect(again.result).toMatchObject({ code: "previewRequired" })
    expect(meta.remove).not.toHaveBeenCalled()
  })

  test("a token of another caller does not work", async () => {
    const seen = await preview(AD_SET, OTHER_ACTOR)

    const { result } = await remove(AD_SET, seen.previewToken ?? "")

    expect(result).toMatchObject({ code: "previewRequired" })
    expect(meta.remove).not.toHaveBeenCalled()
  })

  test("a retry with the same key answers from the ledger: nothing is deleted twice", async () => {
    const options = { idempotencyKey: "key-1" }
    const first = await previewAndRemove(AD_SET, options)
    const retry = await remove(AD_SET, first.seen.previewToken ?? "", options)

    expect(retry.result).toEqual(first.result)
    expect(meta.remove).toHaveBeenCalledTimes(1)
  })

  test("another network and an object that is not ours are refused without a send", async () => {
    const seen = await preview(AD_SET)
    const google = await deleteAdsEntity(
      {
        workspaceId: WORKSPACE,
        network: "google",
        ...AD_SET,
        previewToken: seen.previewToken ?? undefined,
      },
      ACTOR,
    )
    const foreign = await previewAndRemove({ level: "adSet", id: "999" })

    expect(google.result).toMatchObject({ code: "notSupported" })
    expect(foreign.result).toMatchObject({
      outcome: "rejected",
      code: "previewRequired",
    })
    expect(meta.remove).not.toHaveBeenCalled()
  })

  test("Meta refusing the delete keeps the row as it was", async () => {
    meta.remove.mockRejectedValueOnce(
      new FacebookAdsException("bad request", 400, 100),
    )

    const { result } = await previewAndRemove(AD_SET)

    expect(result).toMatchObject({
      outcome: "rejected",
      code: "providerRejected",
    })
    expect(recordFieldsInInventory).not.toHaveBeenCalled()
    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "rejected",
      code: "providerRejected",
    })
  })

  test("an answer that is not Meta's success is unknown, read back and never sent again", async () => {
    meta.remove.mockResolvedValueOnce({ isSuccess: false })

    const { result } = await previewAndRemove(AD_SET)

    expect(result).toMatchObject({
      outcome: "unverified",
      code: "writeUnconfirmed",
    })
    expect(meta.remove).toHaveBeenCalledTimes(1)
    expect(recordFieldsInInventory).not.toHaveBeenCalled()
  })
})

describe("lost answers", () => {
  test("a timeout with the object still there is unverified, the row stays unknown and recovery reads without sending", async () => {
    meta.remove.mockRejectedValueOnce(lostAnswer())

    const { result } = await previewAndRemove(AD_SET)

    expect(result).toMatchObject({
      outcome: "unverified",
      code: "writeUnconfirmed",
    })
    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "unknown",
      code: "writeUnconfirmed",
    })
    expect(recordFieldsInInventory).not.toHaveBeenCalled()

    await recoverAdsChangeRequests()

    expect(meta.remove).toHaveBeenCalledTimes(1)
  })

  test("a timeout after which the object is gone is unverified (we cannot say our send did it) but the row is applied", async () => {
    meta.remove.mockImplementationOnce((input: { objectId: string }) => {
      adSets.delete(input.objectId)
      return Promise.reject(lostAnswer())
    })

    const { result } = await previewAndRemove(AD_SET)

    expect(result).toMatchObject({ outcome: "unverified" })
    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "applied",
      code: "unattributed",
      observed: "deleted",
    })
    expect(meta.remove).toHaveBeenCalledTimes(1)
  })

  test("a call that died after the send is closed by reading back: gone means recovered, never a second DELETE", async () => {
    const { adsChangeFake } = await import("./helpers/ads-change-fake")
    const store = adsChangeFake.settleChanges.getMockImplementation()
    let stored = 0
    adsChangeFake.settleChanges.mockImplementation((input) => {
      stored += 1
      if (stored === 2) {
        throw new Error("down")
      }
      return (store as (input: unknown) => Promise<boolean>)(input)
    })
    adsChangeFake.finishRequestFromRows.mockImplementationOnce(() =>
      Promise.resolve(null),
    )

    await previewAndRemove(AD_SET)
    expect(changeFake.requests[0]?.state).toBe("sending")
    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "unknown",
      code: "sendAttempted",
    })

    await recoverAdsChangeRequests()

    expect(meta.remove).toHaveBeenCalledTimes(1)
    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "applied",
      code: "recovered",
      observed: "deleted",
    })
    expect(changeFake.requests[0]?.result).toMatchObject({
      result: { outcome: "unverified" },
    })
    adsChangeFake.settleChanges.mockImplementation(store as never)
  })

  test("recovery looks in the account the delete was sent to: one the workspace no longer reaches is never 'gone'", async () => {
    const { adsChangeFake } = await import("./helpers/ads-change-fake")
    const store = adsChangeFake.settleChanges.getMockImplementation()
    let stored = 0
    adsChangeFake.settleChanges.mockImplementation((input) => {
      stored += 1
      if (stored === 2) {
        throw new Error("down")
      }
      return (store as (input: unknown) => Promise<boolean>)(input)
    })
    adsChangeFake.finishRequestFromRows.mockImplementationOnce(() =>
      Promise.resolve(null),
    )
    await previewAndRemove(AD_SET)
    // act_1 was deselected meanwhile; another account is still read, and does not hold the object.
    mocks.sources.current = sourcesOf({ accounts: [account("act_2")] })
    adSets.clear()

    await recoverAdsChangeRequests()

    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "unknown",
      code: "sendAttempted",
    })
    expect(meta.remove).toHaveBeenCalledTimes(1)
    adsChangeFake.settleChanges.mockImplementation(store as never)
  })

  test("recovery that still finds the object is unknown, not a failure", async () => {
    const { adsChangeFake } = await import("./helpers/ads-change-fake")
    const store = adsChangeFake.settleChanges.getMockImplementation()
    let stored = 0
    adsChangeFake.settleChanges.mockImplementation((input) => {
      stored += 1
      if (stored === 2) {
        throw new Error("down")
      }
      return (store as (input: unknown) => Promise<boolean>)(input)
    })
    adsChangeFake.finishRequestFromRows.mockImplementationOnce(() =>
      Promise.resolve(null),
    )
    // The send answered but Meta still lists the object when recovery looks.
    await previewAndRemove(AD_SET)
    adSets.set("200", { name: "Hanoi" })
    await recoverAdsChangeRequests()

    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "unknown",
      code: "writeUnconfirmed",
      observed: "present",
    })
    expect(meta.remove).toHaveBeenCalledTimes(1)
    adsChangeFake.settleChanges.mockImplementation(store as never)
  })
})

describe("duplicate", () => {
  test("a campaign copy is sent once, returns the copy's id and records history and audit", async () => {
    const { result } = await duplicate(CAMPAIGN)

    expect(result).toEqual({
      id: "100",
      outcome: "created",
      adAccountId: "act_1",
      copyId: "900",
    })
    expect(meta.copy).toHaveBeenCalledTimes(1)
    expect(meta.copy.mock.calls[0]?.[0]).toMatchObject({
      objectId: "100",
      level: "campaign",
      deepCopy: false,
    })
    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      field: "duplicate",
      target: "100",
      observed: "900",
      state: "applied",
    })
    expect(meta.audit).toHaveBeenCalledTimes(1)
  })

  test("a deep copy of up to three ads is sent with deepCopy", async () => {
    meta.children.mockResolvedValue({ adSets: 1, ads: 3 })

    const { result } = await duplicate(CAMPAIGN, { deepCopy: true })

    expect(result.outcome).toBe("created")
    expect(meta.copy.mock.calls[0]?.[0]).toMatchObject({ deepCopy: true })
  })

  test("a deep copy of more than three ads is refused before anything is claimed or sent", async () => {
    meta.children.mockResolvedValue({ adSets: 2, ads: 4 })

    const { result } = await duplicate(CAMPAIGN, { deepCopy: true })

    expect(result).toMatchObject({
      outcome: "rejected",
      code: "deepCopyTooLarge",
    })
    expect(meta.copy).not.toHaveBeenCalled()
    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "rejected",
      code: "deepCopyTooLarge",
    })
  })

  test("an ad has no children: deepCopy is refused by the input", async () => {
    await expect(
      duplicate({ level: "ad", id: "300" }, { deepCopy: true }),
    ).rejects.toThrow()
    expect(meta.copy).not.toHaveBeenCalled()
  })

  test("a lost answer is unverified with the row unknown; it is never sent again, not even by recovery", async () => {
    meta.copy.mockRejectedValueOnce(lostAnswer())

    const { result } = await duplicate(AD_SET)

    expect(result).toMatchObject({
      outcome: "unverified",
      copyId: null,
      code: "writeUnconfirmed",
    })
    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "unknown",
      code: "writeUnconfirmed",
    })

    await recoverAdsChangeRequests()

    expect(meta.copy).toHaveBeenCalledTimes(1)
  })

  test("an answer without the copy's id is unknown, not a copy", async () => {
    meta.copy.mockResolvedValueOnce({ copiedId: null })

    const { result } = await duplicate(AD_SET)

    expect(result).toMatchObject({ outcome: "unverified", copyId: null })
    expect(meta.copy).toHaveBeenCalledTimes(1)
  })

  test("a call that died after the send is closed by recovery without reading or sending", async () => {
    const { adsChangeFake } = await import("./helpers/ads-change-fake")
    const store = adsChangeFake.settleChanges.getMockImplementation()
    let stored = 0
    adsChangeFake.settleChanges.mockImplementation((input) => {
      stored += 1
      if (stored === 2) {
        throw new Error("down")
      }
      return (store as (input: unknown) => Promise<boolean>)(input)
    })
    adsChangeFake.finishRequestFromRows.mockImplementationOnce(() =>
      Promise.resolve(null),
    )

    await duplicate(AD_SET)
    await recoverAdsChangeRequests()

    expect(meta.copy).toHaveBeenCalledTimes(1)
    expect(changeFake.requests[0]?.result).toMatchObject({
      result: { outcome: "unverified", copyId: null },
    })
    adsChangeFake.settleChanges.mockImplementation(store as never)
  })

  test("a retry with the same key answers from the ledger: no second copy", async () => {
    const options = { idempotencyKey: "key-copy" }
    const first = await duplicate(AD_SET, {}, options)
    const retry = await duplicate(AD_SET, {}, options)

    expect(retry.result).toEqual(first.result)
    expect(meta.copy).toHaveBeenCalledTimes(1)
  })

  test("a second copy of the same object within Meta's 30 seconds is refused as tooSoon, nothing is sent", async () => {
    await duplicate(AD_SET)

    const { result } = await duplicate(AD_SET)

    expect(result).toMatchObject({ outcome: "rejected", code: "tooSoon" })
    expect(meta.copy).toHaveBeenCalledTimes(1)
  })

  test("another network and an object that is not ours are refused without a send", async () => {
    const google = await duplicateAdsEntity(
      { workspaceId: WORKSPACE, network: "google", ...AD_SET },
      ACTOR,
    )
    const foreign = await duplicate({ level: "adSet", id: "999" })

    expect(google.result).toMatchObject({ code: "notSupported" })
    expect(foreign.result).toMatchObject({ code: "notFound" })
    expect(meta.copy).not.toHaveBeenCalled()
  })
})
