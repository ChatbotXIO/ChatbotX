import { act } from "react"
import { createRoot } from "react-dom/client"
import { vi } from "vitest"
import { state } from "./meta-business-agent-panel.mocks"

// Wraps the shared mock factories with `useInfiniteQuery` / `infiniteOptions`,
// which the test steps use and the shared mocks do not cover.

type InfiniteOptions = {
  __name: string
  input: (cursor: string | undefined) => unknown
}

export const infinite = {
  calls: vi.fn(),
  inputs: [] as unknown[],
  fetchNextPage: vi.fn(),
}

export const reactQueryWithInfinite = async () => {
  const base = (
    await import("./meta-business-agent-panel.mocks")
  ).reactQueryMock()
  return {
    ...base,
    useInfiniteQuery: (options: InfiniteOptions) => {
      infinite.calls(options.__name)
      infinite.inputs.push(options.input(undefined))
      return {
        data: undefined,
        isPending: false,
        isError: false,
        isFetching: false,
        isFetchingNextPage: false,
        hasNextPage: false,
        fetchNextPage: infinite.fetchNextPage,
        refetch: state.refetch,
        ...state.queries[options.__name],
      }
    },
  }
}

export const orpcWithInfinite = async () => {
  const base = (
    await import("./meta-business-agent-panel.mocks")
  ).orpcQueryMock()
  return {
    orpc: {
      ...base.orpc,
      metaBusinessAgentAPIs: new Proxy(
        {},
        {
          get: (_target, procedure: string) => ({
            ...(base.orpc.metaBusinessAgentAPIs as Record<string, object>)[
              procedure
            ],
            infiniteOptions: (options: object) => ({
              ...options,
              __name: `mba.${procedure}`,
            }),
          }),
        },
      ),
    },
  }
}

export const resetInfinite = () => {
  infinite.calls.mockClear()
  infinite.fetchNextPage.mockClear()
  infinite.inputs = []
}

export const chatHarness = () => {
  const container = document.createElement("div")
  const root = createRoot(container)
  const text = () => container.textContent ?? ""
  const buttonByText = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes(label),
    ) as HTMLButtonElement | undefined
  const click = (element: Element | undefined) =>
    act(() => {
      element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
  return { container, root, text, buttonByText, click }
}

export const baseReply = {
  messageId: "m-1",
  reply: "Hello",
  conversationId: "conv-1",
  quickReplies: [],
  handoverReason: null,
  noReplyReason: null,
  productVariantIds: [],
  uiComponents: [],
  simulated: true,
}
