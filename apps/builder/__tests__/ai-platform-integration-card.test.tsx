import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, test, vi } from "vitest"
import { AiPlatformIntegrationCard } from "@/features/ai-platform/components/ai-platform-integration-card"
import messages from "../messages/en.json"

const mocks = vi.hoisted(() => ({
  action: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}))

vi.mock("next/navigation", () => ({ useRouter: () => mocks }))
vi.mock("@/features/ai-platform/actions/update-ai-platform.action", () => ({
  updateAiPlatformAction: mocks.action,
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    aiPlatformAPI: {
      getStatus: {
        queryKey: ({ input }: { input: { workspaceId: string } }) => [
          "status",
          input.workspaceId,
        ],
      },
    },
  },
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (
    action: (input: unknown) => unknown,
    options: { onSuccess: (result: { data: unknown }) => Promise<void> },
  ) => ({
    isPending: false,
    result: {},
    execute: (input: unknown) => options.onSuccess({ data: action(input) }),
  }),
}))

test("workspace switches invalidate only their own status and can disconnect during an outage", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("PointerEvent", MouseEvent)
  const client = new QueryClient()
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const render = (enabled: boolean, available: boolean, autoReply: boolean) =>
    act(async () =>
      root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <QueryClientProvider client={client}>
            <AiPlatformIntegrationCard
              autoReply={autoReply}
              available={available}
              enabled={enabled}
              workspaceId="123"
            />
          </QueryClientProvider>
        </NextIntlClientProvider>,
      ),
    )
  const switches = () =>
    container.querySelectorAll<HTMLElement>('[role="switch"]')
  try {
    client.setQueryData(["status", "456"], { autoReply: false })
    await render(false, true, false)
    expect(switches()).toHaveLength(1)
    await render(true, true, false)
    expect(switches()).toHaveLength(2)
    const next = { enabled: true, available: true, autoReply: true }
    mocks.action.mockReturnValueOnce(next)
    await act(async () => switches()[1]?.click())
    expect(mocks.action).toHaveBeenCalledWith("123", { autoReply: true })
    expect(client.getQueryData(["status", "123"])).toEqual(next)
    expect(client.getQueryState(["status", "123"])?.isInvalidated).toBe(true)
    expect(client.getQueryState(["status", "456"])?.isInvalidated).toBe(false)
    expect(mocks.refresh).toHaveBeenCalledOnce()
    await render(true, false, false)
    await act(async () => switches()[1]?.click())
    expect(mocks.action).toHaveBeenCalledOnce()
    mocks.action.mockReturnValueOnce({
      enabled: false,
      available: false,
      autoReply: false,
    })
    await act(async () => switches()[0]?.click())
    expect(mocks.action).toHaveBeenLastCalledWith("123", { enabled: false })
    expect(mocks.replace).toHaveBeenCalledWith(
      "/space/123/settings/integrations",
    )
  } finally {
    await act(async () => root.unmount())
    client.clear()
    container.remove()
    vi.unstubAllGlobals()
  }
})
