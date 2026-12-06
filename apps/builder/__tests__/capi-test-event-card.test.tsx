// @vitest-environment jsdom

import type { ReactElement, ReactNode } from "react"
import { act, createContext } from "react"
import { createRoot, type Root } from "react-dom/client"
import { toast } from "sonner"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { CapiTestEventCard } from "@/features/meta-conversions/components/capi-test-event-card"

/** Echoes the key back so assertions never depend on translated copy. */
vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => (key: string) =>
    namespace ? `${namespace}.${key}` : key,
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}))

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}))

// Server actions pull in server-only env at import time; the card only ever
// `.bind()`s them before handing them to `useAction` (mocked below).
vi.mock(
  "@/features/meta-conversions/actions/save-capi-test-event-code.action",
  () => ({ saveCapiTestEventCodeAction: { bind: () => vi.fn() } }),
)
vi.mock(
  "@/features/meta-conversions/actions/send-capi-test-event.action",
  () => ({
    sendCapiTestEventAction: { bind: () => vi.fn() },
  }),
)

// The card calls `useAction` twice, in order: save code then send. Each call
// gets its own `execute` spy so a test can assert which action ran.
const executes: ReturnType<typeof vi.fn>[] = []
type ActionOptions = {
  onSuccess?: (result: { data?: unknown }) => void
  onError?: (result: { error: { serverError?: string } }) => void
}
const actionOptions: ActionOptions[] = []
vi.mock("next-safe-action/hooks", () => ({
  useAction: (_action: unknown, options: ActionOptions) => {
    actionOptions.push(options)
    const execute = vi.fn()
    executes.push(execute)
    return { execute, isPending: false }
  },
}))

// Minimal controlled dialog stand-in: content stays mounted but hidden while
// closed, mirroring Base UI keeping the portal mounted through transitions.
type DialogCtxValue = { open: boolean; setOpen: (next: boolean) => void }
const DialogCtx = createContext<DialogCtxValue>({
  open: false,
  setOpen: () => undefined,
})

vi.mock("@chatbotx.io/ui/components/ui/dialog", async () => {
  const react = await import("react")
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>
  return {
    Dialog: ({
      children,
      open,
      onOpenChange,
    }: {
      children: ReactNode
      open: boolean
      onOpenChange: (next: boolean) => void
    }) => (
      <DialogCtx.Provider value={{ open, setOpen: onOpenChange }}>
        {children}
      </DialogCtx.Provider>
    ),
    DialogClose: ({
      render,
    }: {
      render: ReactElement<{ onClick?: () => void }>
    }) => {
      const { setOpen } = react.useContext(DialogCtx)
      return react.cloneElement(render, { onClick: () => setOpen(false) })
    },
    DialogContent: ({ children }: { children: ReactNode }) => {
      const { open } = react.useContext(DialogCtx)
      return (
        <div data-testid="dialog-content" hidden={!open}>
          {children}
        </div>
      )
    },
    DialogHeader: Pass,
    DialogTitle: Pass,
    DialogDescription: Pass,
    DialogFooter: Pass,
  }
})

const SEND_LABEL = "metaConversions.testEvents.send"
const CONFIRM_LABEL = "metaConversions.testEvents.confirmSend"

describe("CapiTestEventCard", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    executes.length = 0
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  function render(props: {
    channel: "messenger" | "instagram" | "whatsapp"
    testEventCode: string | null
    disabled?: boolean
    onChanged?: () => void
  }) {
    act(() => {
      root.render(
        <CapiTestEventCard
          channel={props.channel}
          datasetId="ds-1"
          disabled={props.disabled}
          integrationId="int-1"
          onChanged={props.onChanged}
          testEventCode={props.testEventCode}
          workspaceId="ws-1"
        />,
      )
    })
  }

  function buttonByText(text: string): HTMLButtonElement {
    const found = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === text,
    )
    if (!found) {
      throw new Error(`button "${text}" not rendered`)
    }
    return found
  }

  function dialogContent(): HTMLElement {
    const found = container.querySelector<HTMLElement>(
      '[data-testid="dialog-content"]',
    )
    if (!found) {
      throw new Error("dialog not rendered")
    }
    return found
  }

  function typeMessagingId(value: string) {
    const input = dialogContent().querySelector("input")
    if (!input) {
      throw new Error("messaging id input not rendered")
    }
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set
    act(() => {
      setter?.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }

  test("disabled blocks the code field and every button, whatever is saved", () => {
    render({ channel: "messenger", testEventCode: "TEST1", disabled: true })

    expect(container.querySelector("input")?.disabled).toBe(true)
    expect(buttonByText(SEND_LABEL).disabled).toBe(true)
    expect(buttonByText("metaConversions.testEvents.clear").disabled).toBe(true)
    expect(buttonByText("metaConversions.testEvents.save").disabled).toBe(true)
  })

  test("saving the code and sending a test event both report a change, so a screen can reload", () => {
    const onChanged = vi.fn()
    render({ channel: "messenger", testEventCode: "TEST1", onChanged })
    // useAction was called twice for this card: save code, then send.
    const [save, send] = actionOptions.slice(-2)

    act(() => save?.onSuccess?.({ data: { testEventCode: "TEST1" } }))
    act(() => send?.onSuccess?.({ data: { success: true } }))
    act(() => send?.onError?.({ error: {} }))

    expect(onChanged).toHaveBeenCalledTimes(3)
  })

  test("a send refused by the shared limit says so in the member's language and reports no change", () => {
    const onChanged = vi.fn()
    render({ channel: "messenger", testEventCode: "TEST1", onChanged })
    const [, send] = actionOptions.slice(-2)

    act(() =>
      send?.onSuccess?.({ data: { success: false, refusal: "rateLimited" } }),
    )

    expect(toast.error).toHaveBeenCalledWith(
      "conversions.send.refusals.rateLimited",
    )
    expect(toast.success).not.toHaveBeenCalled()
    expect(onChanged).not.toHaveBeenCalled()
  })

  // Every render calls useAction again (save, then send), so the save calls are spread over every even entry.
  const savedCodes = () =>
    executes
      .filter((_, index) => index % 2 === 0)
      .flatMap((fn) => fn.mock.calls)

  function typeCode(value: string) {
    const input = container.querySelector("input")
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set
    act(() => {
      setter?.call(input, value)
      input?.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }

  function confirmDialog(): HTMLElement | undefined {
    return container.querySelectorAll<HTMLElement>(
      '[data-testid="dialog-content"]',
    )[1]
  }

  test("turning test mode on asks first; nothing is saved until confirmed", () => {
    render({ channel: "messenger", testEventCode: null })
    typeCode("TEST9")

    act(() => {
      buttonByText("metaConversions.testEvents.save").click()
    })
    expect(savedCodes()).toEqual([])
    expect(confirmDialog()?.hidden).toBe(false)
    expect(confirmDialog()?.textContent).toContain(
      "metaConversions.testEvents.confirmOnDescription",
    )

    act(() => {
      const confirm = Array.from(
        confirmDialog()?.querySelectorAll("button") ?? [],
      ).find((b) => b.textContent === "metaConversions.testEvents.save")
      confirm?.click()
    })
    expect(savedCodes()).toEqual([
      [{ channel: "messenger", testEventCode: "TEST9" }],
    ])
  })

  test("changing an existing code and clearing it need no confirmation", () => {
    render({ channel: "messenger", testEventCode: "TEST1" })
    typeCode("TEST2")
    act(() => {
      buttonByText("metaConversions.testEvents.save").click()
    })
    expect(savedCodes()).toEqual([
      [{ channel: "messenger", testEventCode: "TEST2" }],
    ])

    act(() => {
      buttonByText("metaConversions.testEvents.clear").click()
    })
    expect(savedCodes().at(-1)).toEqual([
      { channel: "messenger", testEventCode: "" },
    ])
    expect(confirmDialog()?.hidden).toBe(true)
  })

  test("the Events Manager link opens safely in a new tab", () => {
    render({ channel: "messenger", testEventCode: "TEST1" })
    const link = container.querySelector("a")
    expect(link?.getAttribute("target")).toBe("_blank")
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer")
  })

  test("send stays disabled until a test event code is saved", () => {
    render({ channel: "messenger", testEventCode: null })

    expect(buttonByText(SEND_LABEL).disabled).toBe(true)
  })

  test("send opens a dialog asking for the channel's messaging id", () => {
    render({ channel: "whatsapp", testEventCode: "TEST1" })

    expect(dialogContent().hidden).toBe(true)
    act(() => {
      buttonByText(SEND_LABEL).click()
    })

    expect(dialogContent().hidden).toBe(false)
    expect(dialogContent().textContent).toContain(
      "metaConversions.testEvents.messagingIdLabel.whatsapp",
    )
  })

  test("confirm stays disabled while the messaging id is blank", () => {
    render({ channel: "messenger", testEventCode: "TEST1" })
    act(() => {
      buttonByText(SEND_LABEL).click()
    })

    expect(buttonByText(CONFIRM_LABEL).disabled).toBe(true)
    typeMessagingId("   ")
    expect(buttonByText(CONFIRM_LABEL).disabled).toBe(true)
  })

  test("confirm stays disabled for characters Meta never issues in a sample id", () => {
    render({ channel: "messenger", testEventCode: "TEST1" })
    act(() => {
      buttonByText(SEND_LABEL).click()
    })

    typeMessagingId("psid 1;")
    expect(buttonByText(CONFIRM_LABEL).disabled).toBe(true)
  })

  test("reopening the dialog starts from an empty messaging id", () => {
    render({ channel: "messenger", testEventCode: "TEST1" })
    act(() => {
      buttonByText(SEND_LABEL).click()
    })
    typeMessagingId("psid-1")
    act(() => {
      buttonByText("metaConversions.testEvents.cancel").click()
    })

    act(() => {
      buttonByText(SEND_LABEL).click()
    })

    expect(dialogContent().querySelector("input")?.value).toBe("")
    expect(buttonByText(CONFIRM_LABEL).disabled).toBe(true)
  })

  test("confirm sends the typed messaging id for the card's channel", () => {
    render({ channel: "instagram", testEventCode: "TEST1" })
    act(() => {
      buttonByText(SEND_LABEL).click()
    })
    typeMessagingId(" igsid-1 ")

    act(() => {
      buttonByText(CONFIRM_LABEL).click()
    })

    const sendExecute = executes.at(-1)
    expect(sendExecute).toHaveBeenCalledWith({
      channel: "instagram",
      messagingId: "igsid-1",
    })
  })
})
