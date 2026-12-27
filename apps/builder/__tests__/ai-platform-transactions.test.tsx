import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, test, vi } from "vitest"
import { Transactions } from "@/features/ai-platform/components/usage/transactions"
import {
  formatCredits,
  formatMicroUsd,
} from "@/features/ai-platform/lib/transaction-format"
import messages from "../messages/en.json"

const actions = vi.hoisted(() => ({
  listAiPlatformTransactionsAction: vi.fn(),
  summarizeAiPlatformTransactionsAction: vi.fn(),
  findAiPlatformTransactionAction: vi.fn(),
}))

vi.mock("@/features/ai-platform/actions/transactions.action", () => actions)

test("exact credit and micro-USD strings survive locale formatting", () => {
  expect(formatCredits("vi", "0.059")).toBe("0,059")
  expect(formatCredits("en", "8796093022208.001")).toBe("8,796,093,022,208.001")
  expect(formatCredits("en", "8796093022208.002")).toBe("8,796,093,022,208.002")
  expect(formatCredits("en", "17592186044416.003")).toBe(
    "17,592,186,044,416.003",
  )
  expect(formatCredits("en", "100000000000000000.000")).toBe(
    "100,000,000,000,000,000",
  )
  expect(formatMicroUsd("en", "9007199254740993")).toBe("9,007,199,254.740993")
  expect(formatMicroUsd("vi", "1")).toBe("0,000001")
  expect(formatCredits("en", null)).toBe("—")
  expect(formatCredits("en", "0.000")).toBe("0")
  expect(formatCredits("en", "1.200")).toBe("1.2")
  expect(formatMicroUsd("en", null)).toBe("—")
})

test("pagination reads only list data, summary is explicit and transaction outcome differs from delivery", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const input = { from: "2026-12-22", to: "2026-12-22" }
  const first = {
    callId: "one",
    createdAt: "2026-12-22T01:00:00.999Z",
    feature: "assistant",
    workspaceId: "5",
    model: "chat",
    provider: "openai",
    status: "settled",
    creditsCharged: "8796093022208.001",
    free: false,
  }
  const cursor = { createdAt: first.createdAt, callId: first.callId }
  actions.listAiPlatformTransactionsAction
    .mockResolvedValueOnce({ data: { rows: [first], nextCursor: cursor } })
    .mockResolvedValueOnce({
      data: {
        rows: [
          {
            ...first,
            callId: "two",
            status: "failed",
            creditsCharged: "0.000",
            free: true,
          },
          {
            ...first,
            callId: "three",
            status: "pending",
            creditsCharged: null,
          },
        ],
      },
    })
  actions.summarizeAiPlatformTransactionsAction.mockResolvedValue({
    data: {
      calls: 1,
      costMicroUsd: "9007199254740993",
      creditsCharged: first.creditsCharged,
      unknownCostCalls: 2,
    },
  })
  actions.findAiPlatformTransactionAction.mockResolvedValue({
    data: {
      ...first,
      providerModelId: "chat-v1",
      ownerId: "10",
      keyOwnerId: null,
      usage: { inputTokens: 5, outputTokens: 7 },
      markupBps: 3000,
      pricing: {
        type: "token",
        inputMicroUsdPer1M: 50_000,
        outputMicroUsdPer1M: 85_000,
      },
      costMicroUsd: "1",
      providerOutcome: "completed",
      businessOutcome: "sendFailed",
      runId: "run",
      attempt: 1,
      stepIndex: 0,
    },
  })
  const click = async (label: string) => {
    const button = Array.from(container.querySelectorAll("button")).find(
      (item) => item.textContent === label,
    )
    expect(button).toBeDefined()
    await act(() => {
      button?.click()
    })
  }
  try {
    await act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <Transactions input={input} scopeKind="reseller" />
        </NextIntlClientProvider>,
      )
    })
    expect(actions.listAiPlatformTransactionsAction).toHaveBeenCalledWith(
      "reseller",
      input,
    )
    expect(container.querySelectorAll("th")).toHaveLength(6)
    expect(container.textContent).toContain("8,796,093,022,208.001")
    await click("Load more")
    expect(actions.listAiPlatformTransactionsAction).toHaveBeenLastCalledWith(
      "reseller",
      { ...input, cursor },
    )
    expect(container.querySelectorAll("tbody tr")).toHaveLength(3)
    expect(container.textContent).toContain("Free")
    expect(
      container.querySelectorAll("tbody tr")[1]?.querySelectorAll("td")[4]
        ?.lastChild?.textContent,
    ).toBe("0")
    expect(container.textContent).toContain("—")
    expect(actions.summarizeAiPlatformTransactionsAction).not.toHaveBeenCalled()
    await click("View summary")
    expect(actions.summarizeAiPlatformTransactionsAction).toHaveBeenCalledWith(
      "reseller",
      input,
    )
    expect(container.textContent).toContain("9,007,199,254.740993")
    expect(container.textContent).toContain("Calls with unknown cost: 2")
    const button = container.querySelector("tbody button")
    await act(() => {
      if (button instanceof HTMLButtonElement) {
        button.click()
      }
    })
    expect(actions.findAiPlatformTransactionAction).toHaveBeenCalledWith(
      "reseller",
      { callId: "one" },
    )
    const sheet = document.querySelector('[data-slot="sheet-content"]')
    expect(sheet?.textContent).toContain("Settled")
    expect(sheet?.textContent).toContain("Delivery failed")
    expect(sheet?.textContent).toContain("sendFailed")
    expect(sheet?.textContent).toContain("8,796,093,022,208.001")
  } finally {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})
