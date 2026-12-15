import { describe, expect, test } from "vitest"
import { recognizeChannelOrder } from "../src/lib/channel-order"

const shareWith = (description: string, extra: { link?: string } = {}) => ({
  shares: { data: [{ name: "sp1 description", description, ...extra }] },
})

describe("recognizeChannelOrder", () => {
  // Real Business Suite sample 1 (en_US): has a name.
  test("real sample: $124.00 order, with a name", () => {
    expect(recognizeChannelOrder(shareWith("$124.00 order"))).toEqual({
      title: "sp1 description",
      amountText: "$124.00",
    })
  })

  // Real Business Suite sample 2 (en_US, VND): has no name.
  test("real sample: ₫111 order, without a name, has no title", () => {
    expect(
      recognizeChannelOrder({
        shares: { data: [{ description: "₫111 order", id: "mid-1" }] },
      }),
    ).toEqual({ amountText: "₫111" })
  })

  // Real sample 3 (en_US): an old, large order without a name.
  test("real sample: ₫72,312,313 order, a large amount", () => {
    expect(
      recognizeChannelOrder({
        shares: { data: [{ description: "₫72,312,313 order" }] },
      }),
    ).toEqual({ amountText: "₫72,312,313" })
  })

  // Constructed, not observed: other currency formats the rule should allow.
  test.each([
    ["124.000 ₫ order", "124.000 ₫"],
    ["VND 124,000 order", "VND 124,000"],
    ["₫124,000 order", "₫124,000"],
    ["A$12.50 order", "A$12.50"],
    ["CHF 12.00 order", "CHF 12.00"],
    ["  $124.00 Order  ", "$124.00"],
    ["12 order", "12"],
    ["#12 order", "#12"],
  ])("accepts the constructed amount %j", (description, amountText) => {
    expect(recognizeChannelOrder(shareWith(description))?.amountText).toBe(
      amountText,
    )
  })

  test.each([
    "Reorder 2 items",
    "order #12 shipped",
    "Summer order",
    "2 items order",
    "$ order",
    "$124.00",
    "$124.00 order shipped",
    "",
  ])("rejects the text %j", (description) => {
    expect(recognizeChannelOrder(shareWith(description))).toBeNull()
  })

  test("rejects a share that has a link, even with an order-like description", () => {
    expect(
      recognizeChannelOrder(
        shareWith("$124.00 order", { link: "https://example.com/x" }),
      ),
    ).toBeNull()
  })

  test("uses the first recognizable share among several", () => {
    expect(
      recognizeChannelOrder({
        shares: {
          data: [
            { name: "A link", description: "x", link: "https://x.y" },
            { name: "Order", description: "$9.00 order" },
          ],
        },
      })?.amountText,
    ).toBe("$9.00")
  })
})
