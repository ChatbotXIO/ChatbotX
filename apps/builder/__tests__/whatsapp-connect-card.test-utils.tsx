import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { vi } from "vitest"
import { connectWhatsappAction } from "@/features/integration-whatsapp/actions/connect.action"
import WhatsappCreate from "@/features/integration-whatsapp/components/whatsapp-create"
import type { InitialWhatsappConnectResult } from "@/features/integration-whatsapp/hooks/use-whatsapp-connect-form"

/**
 * Shared fixtures + DOM harness for the `WhatsappCreate` connect-card suite,
 * split across `whatsapp-connect-card.test.tsx` (card shell, manual connect,
 * direct-submit toasts), `whatsapp-connect-card.picker.test.tsx` (the
 * multi-select phone-number picker) and
 * `whatsapp-connect-card.post-connect.test.tsx`. Each file keeps its own
 * `vi.mock` block — mocking is file-scoped in Vitest — and its own
 * `beforeEach`/`afterEach` mount lifecycle.
 */

export const OAUTH_CODE = "AQD-relayed-code"

export type MockedConnectActionResult = {
  data?: Record<string, unknown>
  /** What `handleServerError` returns when the action throws — the action itself never rejects. */
  serverError?: string
}
export type MockedConnectActionInput = Record<string, unknown>

/**
 * jsdom ships neither ResizeObserver (Radix measures the switch thumb through
 * it), PointerEvent (Base UI's Switch/Checkbox/Radio need one to process a
 * click), nor `window.open` (the SDK launch button calls it directly).
 */
export function installDomPolyfills() {
  Object.assign(globalThis, {
    ResizeObserver: class {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    },
  })
  if (typeof globalThis.PointerEvent === "undefined") {
    class PointerEventPolyfill extends MouseEvent {
      constructor(type: string, params: MouseEventInit = {}) {
        super(type, params)
      }
    }
    Object.assign(globalThis, { PointerEvent: PointerEventPolyfill })
  }
  Object.assign(window, { open: vi.fn(() => ({}) as Window) })
}

/**
 * React tracks an input's value through its own internal setter — assigning
 * `.value` directly and dispatching a bubbling "input" event leaves that
 * tracker stale, so React never sees the change. Going through the native
 * prototype setter first is the standard workaround.
 */
export function setNativeInputValue(
  input: HTMLInputElement | null,
  value: string,
) {
  if (!input) {
    return
  }
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value",
  )?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}

export const PHONE_A = {
  id: "phone-a",
  verified_name: "Phone A",
  display_phone_number: "+1 555 0001",
}
export const PHONE_B = {
  id: "phone-b",
  verified_name: "Phone B",
  display_phone_number: "+1 555 0002",
}

type ConnectedExtra = {
  requiresPhoneVerification: boolean
  registrationError: null
  displayPhoneNumber: string
  verifiedName: string
  manual?: {
    integrationId: string
    workspaceId: string
    webhookUrl: string
    verifyToken: string
  }
}

export function connectedResult(params: {
  phoneNumberId: string
  workspaceId?: string
  extra?: Partial<ConnectedExtra>
  coexistEligible?: boolean
  integrationId?: string
}) {
  const workspaceId = params.workspaceId ?? "ws-1"
  return {
    data: {
      type: "connected",
      workspaceId,
      isManual: false,
      redirectUrl: `/space/${workspaceId}`,
      outcome: {
        sourceId: params.phoneNumberId,
        name: params.phoneNumberId,
        status: "connected",
        integrationId:
          params.integrationId ?? `integration-${params.phoneNumberId}`,
        coexistEligible: params.coexistEligible ?? false,
        extra: {
          requiresPhoneVerification: false,
          registrationError: null,
          displayPhoneNumber: "+1 555 0000",
          verifiedName: params.phoneNumberId,
          ...params.extra,
        },
      },
    },
  }
}

export const phoneNumberSelectionResult = (
  extraPhoneNumbers: {
    id: string
    label: string
    displayPhoneNumber: string
    disabled?: boolean
  }[] = [],
) => ({
  data: {
    type: "phoneNumberSelection",
    signupSessionId: "session-1",
    phoneNumbers: [
      {
        id: PHONE_A.id,
        label: PHONE_A.verified_name,
        displayPhoneNumber: PHONE_A.display_phone_number,
      },
      {
        id: PHONE_B.id,
        label: PHONE_B.verified_name,
        displayPhoneNumber: PHONE_B.display_phone_number,
      },
      ...extraPhoneNumbers,
    ],
  },
})

/**
 * Mounts `WhatsappCreate` and exposes the DOM queries every file in the suite
 * uses. The container is owned here so the helpers can close over it instead
 * of every test file re-declaring them.
 */
export function createCardHarness() {
  let container: HTMLDivElement
  let root: Root
  let queryClient: QueryClient
  let renderKey = 0

  const render = (initialConnectResult?: InitialWhatsappConnectResult) => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <WhatsappCreate
          initialConnectResult={initialConnectResult}
          key={renderKey}
          workspaceId="ws-1"
        />
      </QueryClientProvider>,
    )
  }

  const click = (el: Element | null | undefined) => {
    act(() => {
      el?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
  }

  const findButtonByText = (text: string) =>
    Array.from(container.querySelectorAll("button")).find((candidate) =>
      candidate.textContent?.includes(text),
    )

  return {
    mount: (initialConnectResult?: InitialWhatsappConnectResult) => {
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
      container = document.createElement("div")
      document.body.append(container)
      root = createRoot(container)
      queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      renderKey = 0
      act(() => render(initialConnectResult))
    },
    rerender: (initialConnectResult: InitialWhatsappConnectResult) =>
      act(() => render(initialConnectResult)),
    unmount: () => {
      act(() => {
        root.unmount()
      })
      container.remove()
    },
    get container() {
      return container
    },
    // The callback now runs the action on the server. Simulate its returned
    // session payload and a fresh page mount so existing picker tests exercise
    // the same client state machine without a popup or postMessage.
    restoreCallbackResult: () => {
      const connectExisting =
        container
          .querySelector('[role="switch"]')
          ?.getAttribute("aria-checked") === "true"
      return Promise.resolve(
        (
          connectWhatsappAction as unknown as () => Promise<MockedConnectActionResult>
        )(),
      ).then((response) => {
        if (!response.data) {
          return
        }
        renderKey += 1
        act(() =>
          render({
            result: response.data as InitialWhatsappConnectResult["result"],
            connectExisting,
          }),
        )
      })
    },
    flush: async (ms = 10) => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms))
      })
    },
    click,
    switches: () =>
      Array.from(
        container.querySelectorAll<HTMLButtonElement>('[role="switch"]'),
      ),
    /** Index 0 is always the picker's own "select all" header checkbox. */
    checkboxes: () =>
      Array.from(
        container.querySelectorAll<HTMLButtonElement>('[role="checkbox"]'),
      ),
    radios: () =>
      Array.from(
        container.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
      ),
    findButtonByText,
    clickButtonByText: (text: string) => {
      const button = findButtonByText(text)
      if (!button) {
        throw new Error(`No button found with text "${text}"`)
      }
      click(button)
      return button
    },
  }
}
