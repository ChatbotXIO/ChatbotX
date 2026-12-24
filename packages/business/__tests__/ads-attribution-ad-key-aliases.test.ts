import { describe, expect, test } from "vitest"
import {
  adKeyAliasesOf,
  withAliasedAdKeys,
} from "../src/ads-attribution/attributed-ads-rows"

type Network = Parameters<typeof adKeyAliasesOf>[0]

const ref = (id: string, clickedIds: string[]) => ({
  id,
  clickedIds,
  campaignId: "c1",
  adSetId: "g1",
})
const networkOf = (tiktokAdRefs: ReturnType<typeof ref>[]) =>
  ({ tiktokAdRefs }) as unknown as Network

describe("adKeyAliasesOf", () => {
  test("a clicked id two ads list is mapped once, to the first ad: the SQL join and the TS map agree", () => {
    const aliases = adKeyAliasesOf(
      networkOf([ref("v2-1", ["v2-1", "cr1"]), ref("v2-2", ["v2-2", "cr1"])]),
    )

    expect(aliases).toEqual([
      { network: "tiktok", adKey: "cr1", canonical: "v2-1" },
    ])
    expect(
      withAliasedAdKeys(
        [{ network: "tiktok", adKey: "cr1" }] as never[],
        aliases,
      ),
    ).toEqual([{ network: "tiktok", adKey: "v2-1" }])
  })
})
