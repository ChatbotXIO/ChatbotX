import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { AiCreditBalance } from "@/features/ai-credit-usage/components/balance"
import messages from "../messages/en.json"

const getBalance = vi.hoisted(() => vi.fn())
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    aiCreditUsageAPI: {
      getBalance: {
        queryOptions: () => ({
          queryKey: ["ai-credit-balance"],
          queryFn: getBalance,
        }),
      },
    },
  },
}))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
})

const render = async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  await act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <AiCreditBalance />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    ),
  )
  await vi.waitFor(() =>
    act(() => {
      expect(container.querySelector("[aria-busy]")).toBeNull()
    }),
  )
}

/** The value shown next to a label, or `undefined` when the label is absent. */
const partOf = (label: string) =>
  Array.from(container.querySelectorAll("dt")).find(
    (term) => term.textContent === label,
  )?.nextElementSibling

test("shows the monthly part and the lifetime part separately from the total", async () => {
  getBalance.mockResolvedValue({
    limit: "6000.123457",
    used: "1249.500000",
    remaining: "4750.623457",
    monthly: {
      limit: "1000.123456",
      used: "999.000000",
      remaining: "1.123456",
    },
    lifetime: {
      limit: "5000.000001",
      used: "250.500000",
      remaining: "4749.500001",
    },
  })
  await render()

  const monthly = partOf("Monthly credits")
  const lifetime = partOf("Lifetime credits")
  expect(monthly?.textContent).toBe("1.123 of 1,000.123 left")
  expect(lifetime?.textContent).toBe("4,749.5 of 5,000 left")
  expect(container.querySelector("p.text-2xl")?.textContent).toBe("4,750.623")
  // The tooltips keep the exact amounts that the text rounds.
  expect(monthly?.getAttribute("title")).toBe("1.123456 / 1,000.123456")
  expect(lifetime?.getAttribute("title")).toBe("4,749.500001 / 5,000.000001")
})

test("marks only the overspent lifetime part", async () => {
  getBalance.mockResolvedValue({
    limit: "10.000000",
    used: "12.000000",
    remaining: "-2.000000",
    monthly: { limit: "10.000000", used: "9.000000", remaining: "1.000000" },
    lifetime: { limit: "0.000000", used: "3.000000", remaining: "-3.000000" },
  })
  await render()

  const lifetime = partOf("Lifetime credits")
  expect(lifetime?.textContent).toBe("-3 of 0 left")
  expect(lifetime?.className).toContain("text-destructive")
  expect(partOf("Monthly credits")?.className).not.toContain("text-destructive")
})

test("shows no parts when the account has no quota row", async () => {
  getBalance.mockResolvedValue(null)
  await render()

  expect(container.textContent).toContain("No credit allowance")
  expect(container.querySelector("dl")).toBeNull()
})
