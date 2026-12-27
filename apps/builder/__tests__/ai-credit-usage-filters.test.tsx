import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, test, vi } from "vitest"
import { AiCreditFilters } from "@/features/ai-credit-usage/components/filters"
import { aiCreditFeatureOptions } from "@/features/ai-credit-usage/lib/features"
import messages from "../messages/en.json"

const workspaceOptions = vi.hoisted(() => vi.fn())
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    aiCreditUsageAPI: {
      listWorkspaces: {
        infiniteOptions: (options: {
          input: (cursor: string | undefined) => {
            search?: string
            cursor?: string
          }
          initialPageParam: undefined
          getNextPageParam: (page: {
            nextCursor: string | null
          }) => string | undefined
        }) => ({
          queryKey: [
            "credit-workspace-options",
            options.input(undefined).search,
          ],
          queryFn: ({ pageParam }: { pageParam: string | undefined }) =>
            workspaceOptions(options.input(pageParam)),
          initialPageParam: options.initialPageParam,
          getNextPageParam: options.getNextPageParam,
        }),
      },
    },
  },
}))

test("feature options retain media types and unfamiliar selected values after filtering", () => {
  const options = aiCreditFeatureOptions(
    ["chat", "futureFeature"],
    "oldWorkerJob",
  )
  expect(options).toEqual(
    expect.arrayContaining([
      "chat",
      "embedding",
      "aiGenerateImage",
      "aiEditImage",
      "aiSpeechToText",
      "aiTextToSpeech",
      "futureFeature",
      "oldWorkerJob",
    ]),
  )
  expect(options.filter((value) => value === "chat")).toHaveLength(1)
  expect(aiCreditFeatureOptions(["aiGenerateImage"])).toContain(
    "aiSpeechToText",
  )
})

test("media filters submit recorded keys; billing mode is absent and fee status is advanced", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const apply = vi.fn()
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  workspaceOptions.mockResolvedValue({ rows: [], nextCursor: null })
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={cache}>
          <NextIntlClientProvider
            locale="en"
            messages={messages}
            timeZone="UTC"
          >
            <AiCreditFilters
              onApply={apply}
              query={{ from: "2026-12-01", to: "2026-12-27" }}
            />
          </NextIntlClientProvider>
        </QueryClientProvider>,
      ),
    )
    expect(container.textContent).not.toContain("Billing mode")
    expect(container.textContent).not.toContain("Charge status")
    const feature =
      container.querySelectorAll<HTMLButtonElement>('[role="combobox"]')[1]
    await act(async () => feature?.click())
    const options = Array.from(
      document.querySelectorAll<HTMLElement>('[role="option"]'),
    )
    expect(options.map((option) => option.textContent)).toEqual(
      expect.arrayContaining([
        "Image generation",
        "Image editing",
        "Speech to text",
        "Text to speech",
      ]),
    )
    const imageOption = options.find(
      (option) => option.textContent === "Image generation",
    )
    await act(() => {
      const click = new MouseEvent("click", { bubbles: true })
      Object.defineProperty(click, "pointerType", { value: "" })
      imageOption?.dispatchEvent(click)
    })
    await act(() => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        )
    })
    expect(apply).toHaveBeenLastCalledWith({
      from: "2026-12-01",
      to: "2026-12-27",
      feature: "aiGenerateImage",
    })
    const advanced = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent === "Advanced filters")
    await act(async () => advanced?.click())
    expect(container.textContent).toContain("Charge status")
    expect(container.textContent).toContain(
      "This is the fee status, not the task result.",
    )
  } finally {
    await act(async () => root.unmount())
    cache.clear()
    container.remove()
    vi.unstubAllGlobals()
  }
})

test("workspace choices remain available after applying a report filter and support paging", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {
        /* Layout is not measured by jsdom. */
      }
      unobserve() {
        /* Layout is not measured by jsdom. */
      }
      disconnect() {
        /* No observer registered in jsdom. */
      }
    },
  )
  const scrollDescriptor = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView",
  )
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  })
  workspaceOptions.mockImplementation(({ cursor }) =>
    Promise.resolve(
      cursor
        ? {
            rows: [{ workspaceId: "22", workspaceName: "Workspace B" }],
            nextCursor: null,
          }
        : {
            rows: [{ workspaceId: "21", workspaceName: "Workspace A" }],
            nextCursor: "21",
          },
    ),
  )
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const apply = vi.fn()
  const input = { from: "2026-12-01", to: "2026-12-27" }
  const render = (filterWorkspaceId?: string) =>
    root.render(
      <QueryClientProvider client={cache}>
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <AiCreditFilters
            onApply={apply}
            overview={{
              total: {
                creditsCharged: "1",
                calls: 1,
                settled: 1,
                pending: 0,
                failed: 0,
                freeCalls: 0,
              },
              days: [],
              features: [],
              allocations: [
                {
                  workspaceId: "21",
                  workspaceName: "Workspace A",
                  creditsCharged: "1",
                  calls: 1,
                },
              ],
              coverage: {
                retentionDays: 400,
                earliestDate: "2025-11-23",
                completeSince: null,
                timezone: "UTC",
              },
            }}
            query={{ ...input, filterWorkspaceId }}
          />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  const clickButton = async (text: string) => {
    const button = Array.from(
      document.querySelectorAll<HTMLButtonElement>("button"),
    ).find((node) => node.textContent === text)
    expect(button).toBeDefined()
    await act(async () => button?.click())
  }
  const open = async () => {
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[role="combobox"]')?.click(),
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
  }
  try {
    await act(async () => render())
    await open()
    await clickButton("Load more")
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(workspaceOptions).toHaveBeenCalledWith({
      search: undefined,
      cursor: "21",
    })
    const select = async (text: string) => {
      const option = Array.from(
        document.querySelectorAll<HTMLElement>('[role="option"]'),
      ).find((node) => node.textContent === text)
      expect(option).toBeDefined()
      await act(async () => option?.click())
    }
    await select("Workspace A")
    await clickButton("Apply")
    expect(apply).toHaveBeenLastCalledWith({
      ...input,
      filterWorkspaceId: "21",
    })
    await act(async () => render("21"))
    await open()
    expect(document.body.textContent).toContain("Workspace B")
    await select("Workspace B")
    await clickButton("Apply")
    expect(apply).toHaveBeenLastCalledWith({
      ...input,
      filterWorkspaceId: "22",
    })
    for (const [request] of workspaceOptions.mock.calls) {
      expect(request).not.toHaveProperty("filterWorkspaceId")
      expect(request).not.toHaveProperty("feature")
    }
  } finally {
    await act(async () => root.unmount())
    container.remove()
    cache.clear()
    if (scrollDescriptor) {
      Object.defineProperty(
        HTMLElement.prototype,
        "scrollIntoView",
        scrollDescriptor,
      )
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView")
    }
    vi.unstubAllGlobals()
  }
})
