import { describe, expect, test, vi } from "vitest"

const MAX_PER_PAGE = 50
const listProducts = vi.hoisted(() => vi.fn())

vi.mock("../src/webshop/service", () => ({
  webshopService: { getProduct: vi.fn(), listProducts },
}))

const { findStudioProductFacts } = await import(
  "../src/social-post-ai/studio-product"
)

/** The shop read as the repository does it: a page never holds more than the cap, whatever `perPage` asks. */
const shopOf = (visible: Set<string>) =>
  listProducts.mockImplementation(
    async (input: { perPage: number; productIds: string[] }) => ({
      data: input.productIds
        .filter((id) => visible.has(id))
        .slice(0, Math.min(MAX_PER_PAGE, input.perPage))
        .map((id) => ({
          currency: "VND",
          id,
          name: `Product ${id}`,
          price: 10,
        })),
    }),
  )

describe("findStudioProductFacts", () => {
  test("reads more products than one page holds, so none is reported gone", async () => {
    const ids = Array.from({ length: 120 }, (_, index) => String(index + 1))
    shopOf(new Set(ids))

    const facts = await findStudioProductFacts("w1", ids)

    expect(facts.size).toBe(120)
    expect(facts.get("120")?.name).toBe("Product 120")
    for (const [input] of listProducts.mock.calls) {
      expect(input.productIds.length).toBeLessThanOrEqual(MAX_PER_PAGE)
      expect(input.workspaceId).toBe("w1")
    }
    expect(listProducts).toHaveBeenCalledTimes(3)
  })

  test("a product the shop does not show is absent, repeated ids are read once, and no ids read nothing", async () => {
    listProducts.mockClear()
    shopOf(new Set(["1"]))

    const facts = await findStudioProductFacts("w1", ["1", "1", "2"])

    expect([...facts.keys()]).toEqual(["1"])
    expect(listProducts.mock.calls[0]?.[0].productIds).toEqual(["1", "2"])

    listProducts.mockClear()
    expect((await findStudioProductFacts("w1", [])).size).toBe(0)
    expect(listProducts).not.toHaveBeenCalled()
  })
})
