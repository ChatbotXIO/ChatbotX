// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  choices: vi.fn(),
  status: vi.fn(),
}))

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("@/lib/orpc/query", () => {
  const procedure = (name: string, queryFn: () => unknown) => ({
    key: () => [name],
    queryOptions: (options: object) => ({
      ...options,
      queryFn,
      queryKey: [name],
    }),
  })
  return {
    orpc: {
      socialPostsAiAPIs: {
        privateGetAiChoicesAPI: procedure("choices", state.choices),
        privateGetStatusAPI: procedure("status", state.status),
      },
    },
  }
})

const { useAiChoices } = await import(
  "../src/features/social-posts-ai/hooks/use-ai-choices"
)
const { useAiStatus } = await import(
  "../src/features/social-posts-ai/hooks/use-ai-status"
)

const Screen = () => {
  const status = useAiStatus("1")
  const choices = useAiChoices("1")
  return (
    <p>
      {String(status.data?.ai.canWrite)}{" "}
      {String(Boolean(choices.data?.write.current))}
    </p>
  )
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
})

describe("the AI setup on the Posts screens", () => {
  test("an AI connected on another page is seen on the way back, within the cache time too", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 30_000 } },
    })
    const open = async () => {
      root = createRoot(container)
      await act(() =>
        root.render(
          <QueryClientProvider client={client}>
            <Screen />
          </QueryClientProvider>,
        ),
      )
    }
    state.status.mockResolvedValue({ ai: { canWrite: false } })
    state.choices.mockResolvedValue({ write: { current: null } })
    await open()
    await vi.waitFor(() => expect(container.textContent).toBe("false false"))
    await act(() => root.unmount())

    state.status.mockResolvedValue({ ai: { canWrite: true } })
    state.choices.mockResolvedValue({ write: { current: { provider: "x" } } })
    await open()

    await vi.waitFor(() => expect(container.textContent).toBe("true true"))
  })
})
