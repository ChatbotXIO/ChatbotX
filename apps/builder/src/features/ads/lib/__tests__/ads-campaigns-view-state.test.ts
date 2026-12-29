import { campaignTreeColumns } from "@chatbotx.io/business/ads-campaign-tree/schema"
import { describe, expect, test } from "vitest"
import { paramsOfView, viewOfParams } from "../ads-campaigns-view-state"

type Params = Parameters<typeof viewOfParams>[0]

const baseParams: Params = {
  level: "campaign",
  network: null,
  adAccountId: null,
  status: null,
  q: null,
  sort: "name",
  dir: "asc",
  cols: null,
  page: 3,
  perPage: 25,
}

describe("applying a saved view", () => {
  test("what the view leaves out is cleared, not kept from the screen before", () => {
    const params = paramsOfView({
      level: "ad",
      sort: "status",
      direction: "desc",
    })

    expect(params).toEqual({
      level: "ad",
      network: null,
      adAccountId: null,
      status: null,
      q: null,
      sort: "status",
      dir: "desc",
      cols: null,
      page: 1,
    })
  })

  test("every part of a view lands in its URL parameter, and the page starts again at 1", () => {
    const params = paramsOfView({
      level: "adSet",
      network: "meta",
      adAccountId: "act_1",
      status: "unlisted",
      q: "summer",
      sort: "dailyBudget",
      direction: "desc",
      columns: ["budget", "bid"],
    })

    expect(params).toEqual({
      level: "adSet",
      network: "meta",
      adAccountId: "act_1",
      status: "unlisted",
      q: "summer",
      sort: "dailyBudget",
      dir: "desc",
      cols: ["budget", "bid"],
      page: 1,
    })
  })
})

describe("saving the current state", () => {
  test("every column shown is saved as none stored, whatever the URL said", () => {
    expect(
      viewOfParams(baseParams, campaignTreeColumns.options).columns,
    ).toBeUndefined()
    expect(
      viewOfParams({ ...baseParams, cols: [...campaignTreeColumns.options] }, [
        ...campaignTreeColumns.options,
      ]).columns,
    ).toBeUndefined()
  })

  test("a column choice is saved in table order, with the filters and sort of the screen", () => {
    const view = viewOfParams(
      { ...baseParams, network: "google", q: "x", dir: "desc", cols: ["bid"] },
      ["budget", "bid"],
    )

    expect(view).toEqual({
      level: "campaign",
      network: "google",
      adAccountId: undefined,
      status: undefined,
      q: "x",
      sort: "name",
      direction: "desc",
      columns: ["budget", "bid"],
    })
  })

  test("saving and applying again gives the same screen", () => {
    const screen: Params = {
      ...baseParams,
      status: "paused",
      cols: ["review"],
    }
    const view = viewOfParams(screen, ["review"])

    expect(paramsOfView(view)).toEqual({
      level: "campaign",
      network: null,
      adAccountId: null,
      status: "paused",
      q: null,
      sort: "name",
      dir: "asc",
      cols: ["review"],
      page: 1,
    })
  })
})
