// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { MoneyInput } from "@/features/orders/components/inbox/create-order/money-input"
import {
  clampQuantity,
  type DraftLine,
  quoteLineFor,
} from "@/features/orders/components/inbox/create-order/use-order-draft"
import { changedDetails } from "@/features/orders/components/inbox/edit-order-details-dialog"
import type { OrderQuoteResponse } from "@/features/orders/schema/public"

vi.mock("@/lib/orpc/query", () => ({ orpc: {} }))
vi.mock("@/features/orders/actions/inbox-order.action", () => ({
  updateOrderDetailsAction: vi.fn(),
}))

const draftLine = (overrides: Partial<DraftLine> = {}): DraftLine => ({
  key: "k",
  productId: "p1",
  name: "Shirt",
  variantId: null,
  variants: [],
  quantity: 1,
  agreedPrice: null,
  ...overrides,
})

const quotedLine = (
  overrides: Partial<OrderQuoteResponse["lines"][number]> = {},
) => ({
  productId: "p1",
  variantId: null,
  name: "Shirt",
  variantLabel: null,
  unitPrice: 10,
  quantity: 1,
  discountTotal: 0,
  taxTotal: 0,
  lineTotal: 10,
  ...overrides,
})

describe("quoteLineFor", () => {
  test("matches product and variant, and the agreed price once one is typed", () => {
    const quote = {
      lines: [
        quotedLine({ unitPrice: 10 }),
        quotedLine({ unitPrice: 7, lineTotal: 7 }),
        quotedLine({ variantId: "v1", unitPrice: 12 }),
      ],
    } as OrderQuoteResponse
    expect(quoteLineFor(quote, draftLine())?.unitPrice).toBe(10)
    expect(quoteLineFor(quote, draftLine({ agreedPrice: 7 }))?.unitPrice).toBe(
      7,
    )
    expect(quoteLineFor(quote, draftLine({ variantId: "v1" }))?.unitPrice).toBe(
      12,
    )
    expect(quoteLineFor(undefined, draftLine())).toBeUndefined()
  })

  test("clamps a typed quantity to 1–10000", () => {
    expect(clampQuantity(0)).toBe(1)
    expect(clampQuantity(Number.NaN)).toBe(1)
    expect(clampQuantity(3.7)).toBe(3)
    expect(clampQuantity(99_999)).toBe(10_000)
  })
})

describe("changedDetails", () => {
  const order = {
    customerName: "An",
    customerPhone: null,
    shippingAddress: {
      line1: "1 Main",
      city: "Hanoi",
      state: null,
      zip: "100000",
      country: "VN",
    },
  }

  test("sends only what changed, so a hidden phone is never cleared", () => {
    expect(
      changedDetails(order, {
        name: "An Nguyen",
        phone: "",
        street: "1 Main",
        city: "Hanoi",
        state: "",
      }),
    ).toEqual({ customerName: "An Nguyen" })
  })

  test("a changed address keeps its zip and country", () => {
    expect(
      changedDetails(order, {
        name: "An",
        phone: "",
        street: "2 Main",
        city: "Hanoi",
        state: "",
      }),
    ).toEqual({
      shippingAddress: {
        line1: "2 Main",
        city: "Hanoi",
        state: null,
        zip: "100000",
        country: "VN",
      },
    })
  })
})

describe("MoneyInput", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const type = (input: HTMLInputElement, text: string) => {
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set
    act(() => {
      input.focus()
      setValue?.call(input, text)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }

  test("reads decimals in a currency that has them, and shows the amount in its precision", () => {
    const onValueChange = vi.fn()
    act(() =>
      root.render(
        <MoneyInput
          aria-label="price"
          currency="USD"
          onValueChange={onValueChange}
          value={1.5}
        />,
      ),
    )
    const input = container.querySelector("input") as HTMLInputElement
    expect(input.value).toBe("1.50")
    expect(input.inputMode).toBe("decimal")
    type(input, "1.99")
    expect(onValueChange).toHaveBeenLastCalledWith(1.99)
  })

  test("drops grouping in a currency without decimals", () => {
    const onValueChange = vi.fn()
    act(() =>
      root.render(
        <MoneyInput
          aria-label="price"
          currency="VND"
          onValueChange={onValueChange}
          value={null}
        />,
      ),
    )
    const input = container.querySelector("input") as HTMLInputElement
    expect(input.value).toBe("")
    type(input, "2.400.000")
    expect(onValueChange).toHaveBeenLastCalledWith(2_400_000)
    type(input, "")
    expect(onValueChange).toHaveBeenLastCalledWith(null)
  })
})
