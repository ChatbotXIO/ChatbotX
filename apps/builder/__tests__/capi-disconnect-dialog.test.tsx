// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  bind: vi.fn(),
  onSuccess: { value: undefined as undefined | (() => void) },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${values.feature}` : key,
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (_action: unknown, options: { onSuccess?: () => void }) => {
    mocks.onSuccess.value = options.onSuccess
    return { execute: mocks.execute, isPending: false }
  },
}))

const { CapiDisconnectDialog } = await import(
  "@/features/meta-conversions/components/capi-disconnect-dialog"
)

describe("CapiDisconnectDialog", () => {
  let container: HTMLDivElement
  let root: Root
  const onDisconnected = vi.fn()

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
    mocks.bind.mockReturnValue("bound")
    act(() => {
      root.render(
        <CapiDisconnectDialog
          disconnectAction={
            { bind: mocks.bind } as unknown as Parameters<
              typeof CapiDisconnectDialog
            >[0]["disconnectAction"]
          }
          featureLabel="Messenger Page · Shop A"
          integrationId="int-1"
          onDisconnected={onDisconnected}
          workspaceId="ws-1"
        />,
      )
    })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const button = (label: string) =>
    Array.from(document.querySelectorAll("button")).find((candidate) =>
      candidate.textContent?.includes(label),
    ) as HTMLButtonElement

  test("clicking Disconnect asks first, says what is kept, and sends nothing yet", () => {
    act(() => button("metaConversions.disconnect").click())

    expect(document.body.textContent).toContain(
      "conversions.disconnect.description",
    )
    expect(document.body.textContent).toContain(
      "messages.disconnectFeature:Messenger Page · Shop A",
    )
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  test("only the confirm button disconnects, then the caller reloads its state", () => {
    act(() => button("metaConversions.disconnect").click())
    act(() => button("actions.disconnect").click())
    expect(mocks.execute).toHaveBeenCalledOnce()

    act(() => mocks.onSuccess.value?.())
    expect(onDisconnected).toHaveBeenCalledOnce()
  })

  test("Cancel closes without disconnecting", () => {
    act(() => button("metaConversions.disconnect").click())
    act(() => button("actions.cancel").click())
    expect(mocks.execute).not.toHaveBeenCalled()
  })
})
