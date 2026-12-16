// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({ list: vi.fn() }))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    postSnippetsAPIs: {
      privateListPostSnippetsAPI: {
        key: () => ["snippets"],
        queryOptions: ({ input, ...rest }: { input: unknown }) => ({
          ...rest,
          queryFn: () => h.list(input),
          queryKey: ["snippets", input],
        }),
      },
    },
  },
}))
vi.mock(
  "../src/features/social-posts/components/snippet-manager-dialog",
  () => ({
    SnippetManagerDialog: () => null,
  }),
)

const { SnippetPicker } = await import(
  "../src/features/social-posts/components/snippet-picker"
)

const signature = (id: string, isDefault: boolean) => ({
  content: `— ${id}`,
  id,
  isDefault,
  kind: "signature" as const,
  name: `Sign ${id}`,
  position: 0,
})

let container: HTMLDivElement
let root: Root

const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

const renderPicker = async (props: {
  onSignatureChange: (id: string | null) => void
  signatureEnabled: boolean
  signatureId?: string | null
}) => {
  act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <SnippetPicker
            disabled={false}
            onInsert={vi.fn()}
            onSignatureChange={props.onSignatureChange}
            signatureEnabled={props.signatureEnabled}
            signatureId={props.signatureId ?? null}
            workspaceId="w1"
          />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
}

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  h.list.mockResolvedValue({
    items: [signature("1", false), signature("2", true)],
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("SnippetPicker default signature", () => {
  test("a new post starts with the default signature selected", async () => {
    const onSignatureChange = vi.fn()

    await renderPicker({ onSignatureChange, signatureEnabled: true })

    expect(onSignatureChange).toHaveBeenCalledTimes(1)
    expect(onSignatureChange).toHaveBeenCalledWith("2")
  })

  test("a saved post does not get one", async () => {
    const onSignatureChange = vi.fn()

    await renderPicker({ onSignatureChange, signatureEnabled: false })

    expect(onSignatureChange).not.toHaveBeenCalled()
  })

  test("a signature already chosen is kept", async () => {
    const onSignatureChange = vi.fn()

    await renderPicker({
      onSignatureChange,
      signatureEnabled: true,
      signatureId: "1",
    })

    expect(onSignatureChange).not.toHaveBeenCalled()
  })
})
