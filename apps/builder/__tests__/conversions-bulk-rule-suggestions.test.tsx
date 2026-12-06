// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  answer: {} as unknown,
  inputs: [] as unknown[],
}))

vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    conversionsAPI: {
      suggestRulesForDestinations: {
        queryOptions: ({
          input,
          enabled,
        }: {
          input: { destinationKeys: string[] }
          enabled: boolean
        }) => ({
          queryKey: ["suggest", input.destinationKeys],
          queryFn: () => {
            mocks.inputs.push(input)
            return Promise.resolve(mocks.answer)
          },
          enabled,
          retry: false,
        }),
      },
    },
  },
}))

const { useBulkRuleSuggestions } = await import(
  "@/features/conversions/hooks/use-conversions"
)

const rule = (eventType: string, origin: string) => ({
  eventType,
  trigger: { type: "contactReplied" },
  valueSource: "none",
  value: null,
  currency: null,
  frequency: "oncePerContact",
  origin,
})

describe("useBulkRuleSuggestions", () => {
  let container: HTMLDivElement
  let root: Root
  let seen: { eventType: string }[] = []

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  test("reads every destination in one request and is the deduplicated union of the rules each lacks, ignoring starters and a key that names no destination", async () => {
    mocks.inputs = []
    mocks.answer = {
      data: [
        {
          destinationKey: "a",
          suggestions: [rule("lead", "workspace"), rule("purchase", "starter")],
        },
        {
          destinationKey: "b",
          suggestions: [
            rule("lead", "workspace"),
            rule("orderShipped", "workspace"),
          ],
        },
        { destinationKey: "c", suggestions: null },
      ],
    }
    const Harness = () => {
      seen = useBulkRuleSuggestions(["a", "b", "c"]).rules
      return null
    }
    const client = new QueryClient()
    act(() => {
      root.render(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      )
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    expect(mocks.inputs).toHaveLength(1)
    expect(seen.map(({ eventType }) => eventType).sort()).toEqual([
      "lead",
      "orderShipped",
    ])
  })
})
