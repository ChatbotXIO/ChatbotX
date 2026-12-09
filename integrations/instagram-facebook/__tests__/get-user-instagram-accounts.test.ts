import { beforeEach, describe, expect, test, vi } from "vitest"

const mockGet = vi.hoisted(() => vi.fn())

vi.mock("../src/exception", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/exception")>()
  return { ...actual, rescue: (_: string, fn: () => Promise<unknown>) => fn() }
})

vi.mock("../src/lib/http-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/http-client")>()
  return { ...actual, instagramGraphClient: { get: mockGet } }
})

const { getUserInstagramAccounts, selectPagesWithInstagram } = await import(
  "../src/apis/auth"
)
const { InstagramAPIException } = await import("../src/exception")

const VERSION = "v25.0"

type GraphRoute = (searchParams: Record<string, string>) => unknown

function page(id: string, igId?: string, accessToken = `${id}-token`) {
  return {
    id,
    name: `Page ${id}`,
    access_token: accessToken,
    ...(igId ? { instagram_business_account: { id: igId } } : {}),
  }
}

function instagramProfile(igId: string) {
  return { id: igId, name: `IG ${igId}`, username: `user_${igId}` }
}

/** Answers each Graph endpoint from `routes`; a missing route is a Graph error. */
function routeGraph(routes: Record<string, GraphRoute>) {
  mockGet.mockImplementation(
    (endpoint: string, options: { searchParams: Record<string, string> }) => {
      const route = routes[endpoint]
      if (!route) {
        return Promise.reject(new Error(`unexpected ${endpoint}`))
      }
      try {
        return Promise.resolve(route(options.searchParams))
      } catch (error) {
        return Promise.reject(error)
      }
    },
  )
}

const noBusinesses = { [`${VERSION}/me/businesses`]: () => ({ data: [] }) }

describe("getUserInstagramAccounts", () => {
  beforeEach(() => {
    mockGet.mockReset()
  })

  test("finds an Instagram account linked to a Page reached only through a Business portfolio", async () => {
    routeGraph({
      [`${VERSION}/me/accounts`]: () => ({ data: [] }),
      [`${VERSION}/me/businesses`]: () => ({ data: [{ id: "biz-1" }] }),
      [`${VERSION}/biz-1/owned_pages`]: () => ({
        data: [page("page-bm", "ig-bm")],
      }),
      [`${VERSION}/biz-1/client_pages`]: () => ({ data: [] }),
      [`${VERSION}/ig-bm`]: () => instagramProfile("ig-bm"),
    })

    await expect(
      getUserInstagramAccounts("user-token", VERSION),
    ).resolves.toEqual([
      {
        id: "ig-bm",
        name: "IG ig-bm",
        username: "user_ig-bm",
        profile_picture_url: undefined,
        pageId: "page-bm",
        pageAccessToken: "page-bm-token",
      },
    ])
  })

  test("reads every page of /me/accounts, not just the first 25 Pages", async () => {
    routeGraph({
      ...noBusinesses,
      [`${VERSION}/me/accounts`]: (searchParams) =>
        searchParams.after === "cursor-2"
          ? { data: [page("page-2", "ig-2")] }
          : {
              data: [page("page-1")],
              paging: { cursors: { after: "cursor-2" }, next: "https://next" },
            },
      [`${VERSION}/ig-2`]: () => instagramProfile("ig-2"),
    })

    const accounts = await getUserInstagramAccounts("user-token", VERSION)

    expect(accounts.map((account) => account.id)).toEqual(["ig-2"])
  })

  test("keeps the direct Pages when the Business portfolio lookup fails", async () => {
    routeGraph({
      [`${VERSION}/me/accounts`]: () => ({ data: [page("page-1", "ig-1")] }),
      [`${VERSION}/me/businesses`]: () => {
        throw new Error("missing business_management")
      },
      [`${VERSION}/ig-1`]: () => instagramProfile("ig-1"),
    })

    const accounts = await getUserInstagramAccounts("user-token", VERSION)

    expect(accounts.map((account) => account.id)).toEqual(["ig-1"])
  })

  test("keeps the other edge when one Business portfolio edge fails", async () => {
    routeGraph({
      [`${VERSION}/me/accounts`]: () => ({ data: [] }),
      [`${VERSION}/me/businesses`]: () => ({ data: [{ id: "biz-1" }] }),
      [`${VERSION}/biz-1/owned_pages`]: () => {
        throw new Error("no access")
      },
      [`${VERSION}/biz-1/client_pages`]: () => ({
        data: [page("page-client", "ig-client")],
      }),
      [`${VERSION}/ig-client`]: () => instagramProfile("ig-client"),
    })

    const accounts = await getUserInstagramAccounts("user-token", VERSION)

    expect(accounts.map((account) => account.id)).toEqual(["ig-client"])
  })

  test("lists an account once when its Page is reached both directly and through a portfolio", async () => {
    routeGraph({
      [`${VERSION}/me/accounts`]: () => ({ data: [page("page-1", "ig-1")] }),
      [`${VERSION}/me/businesses`]: () => ({ data: [{ id: "biz-1" }] }),
      [`${VERSION}/biz-1/owned_pages`]: () => ({
        data: [page("page-1", "ig-1", "bm-token")],
      }),
      [`${VERSION}/biz-1/client_pages`]: () => ({ data: [] }),
      [`${VERSION}/ig-1`]: () => instagramProfile("ig-1"),
    })

    const accounts = await getUserInstagramAccounts("user-token", VERSION)

    expect(accounts).toHaveLength(1)
    expect(accounts[0]?.pageAccessToken).toBe("page-1-token")
  })

  test("skips an account whose profile cannot be read and keeps the rest", async () => {
    routeGraph({
      ...noBusinesses,
      [`${VERSION}/me/accounts`]: () => ({
        data: [page("page-1", "ig-1"), page("page-2", "ig-2")],
      }),
      [`${VERSION}/ig-1`]: () => {
        throw new Error("permission")
      },
      [`${VERSION}/ig-2`]: () => instagramProfile("ig-2"),
    })

    const accounts = await getUserInstagramAccounts("user-token", VERSION)

    expect(accounts.map((account) => account.id)).toEqual(["ig-2"])
  })

  test.each([
    ["an app rate limit", 400, 4],
    ["an Instagram Business Use Case limit", 400, 80_002],
    ["a Meta server error", 500, 2],
  ])("keeps an account whose profile lookup hit %s, named after its Page", async (_name, status, code) => {
    routeGraph({
      ...noBusinesses,
      [`${VERSION}/me/accounts`]: () => ({
        data: [page("page-1", "ig-1"), page("page-2", "ig-2")],
      }),
      [`${VERSION}/ig-1`]: () => {
        throw new InstagramAPIException("limited", status, code)
      },
      [`${VERSION}/ig-2`]: () => instagramProfile("ig-2"),
    })

    const accounts = await getUserInstagramAccounts("user-token", VERSION)

    expect(accounts).toEqual([
      {
        id: "ig-1",
        name: "Page page-1",
        pageId: "page-1",
        pageAccessToken: "page-1-token",
      },
      {
        id: "ig-2",
        name: "IG ig-2",
        username: "user_ig-2",
        profile_picture_url: undefined,
        pageId: "page-2",
        pageAccessToken: "page-2-token",
      },
    ])
  })

  test("still skips an account whose profile lookup is refused for permission", async () => {
    routeGraph({
      ...noBusinesses,
      [`${VERSION}/me/accounts`]: () => ({
        data: [page("page-1", "ig-1")],
      }),
      [`${VERSION}/ig-1`]: () => {
        throw new InstagramAPIException("(#10) Permission denied", 400, 10)
      },
    })

    await expect(
      getUserInstagramAccounts("user-token", VERSION),
    ).resolves.toEqual([])
  })

  test("still fails when /me/accounts itself fails", async () => {
    routeGraph({
      ...noBusinesses,
      [`${VERSION}/me/accounts`]: () => {
        throw new Error("token expired")
      },
    })

    await expect(
      getUserInstagramAccounts("user-token", VERSION),
    ).rejects.toThrow("token expired")
  })
})

describe("selectPagesWithInstagram", () => {
  test("drops Pages with no linked Instagram account or no Page token", () => {
    const selected = selectPagesWithInstagram([
      page("no-ig"),
      page("no-token", "ig-x", ""),
      page("ok", "ig-ok"),
    ])

    expect(selected.map((entry) => entry.id)).toEqual(["ok"])
  })
})
