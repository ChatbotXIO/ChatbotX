import { act } from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  connectedResult,
  createCardHarness,
  installDomPolyfills,
  type MockedConnectActionInput,
  type MockedConnectActionResult,
  PHONE_A,
  phoneNumberSelectionResult,
  setNativeInputValue,
} from "./whatsapp-connect-card.test-utils"

const {
  pushMock,
  connectActionMock,
  setCoexistWhatsappAPI,
  listWhatsappPhoneNumbersInternalAPI,
  toastErrorMock,
  navigateMock,
  replaceMock,
  toastSuccessMock,
} = vi.hoisted(() => ({
  pushMock: vi.fn(),
  connectActionMock: vi.fn<
    (input?: MockedConnectActionInput) => Promise<MockedConnectActionResult>
  >(async () => ({ data: undefined })),
  setCoexistWhatsappAPI: vi.fn(),
  listWhatsappPhoneNumbersInternalAPI: vi.fn(),
  toastErrorMock: vi.fn(),
  navigateMock: vi.fn(),
  replaceMock: vi.fn(),
  toastSuccessMock: vi.fn(),
}))

/** Echoes the key back so assertions never depend on the English copy. */
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, replace: replaceMock, refresh: vi.fn() }),
}))

vi.mock("@/features/integration-whatsapp/libs/navigate-connect", () => ({
  navigateWhatsappConnect: navigateMock,
}))

vi.mock("sonner", () => ({
  toast: { error: toastErrorMock, success: toastSuccessMock },
}))

vi.mock("@/features/integration-whatsapp/actions/connect.action", () => ({
  connectWhatsappAction: connectActionMock,
}))

// The picker fans out over the oRPC route now (a server action cannot run in
// parallel), while the top-level form keeps the action. Both funnel into the
// same mock here — the transport returns the result directly, where the
// action wraps it in next-safe-action's `{ data }` envelope.
vi.mock("@/features/channel-connect/lib/connect-client", () => ({
  connectViaApi: async ({ body }: { body: Record<string, unknown> }) =>
    (await connectActionMock(body))?.data,
}))

vi.mock("@/features/integration-whatsapp/verification/actions", () => ({
  requestWhatsappVerificationCodeAction: vi.fn(async () => ({
    data: undefined,
  })),
  verifyWhatsappPhoneCodeAction: vi.fn(async () => ({ data: undefined })),
}))

vi.mock("@/features/inboxes/components/inbox-icon", () => ({
  InboxIcon: () => null,
}))

vi.mock("@/features/shared/coexist-popup", () => ({
  CoexistPopup: () => <div>coexist-popup</div>,
}))

// Coexist and the manual phone-number listing both go through the typed oRPC
// client now: `/api` serves only `publicRouter`, so those session-authenticated
// procedures 404 there.
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    inboxesAPI: { listAllInboxesAuthenticatedAPI: {} },
    integrationWhatsappAPIs: {
      setCoexistWhatsappAPI,
      listWhatsappPhoneNumbersInternalAPI,
    },
  },
}))

installDomPolyfills()

describe("WhatsappCreate connect card", () => {
  const harness = createCardHarness()
  const {
    click,
    clickButtonByText,
    flush,
    radios,
    restoreCallbackResult,
    switches,
  } = harness
  const container = () => harness.container

  beforeEach(() => {
    pushMock.mockClear()
    connectActionMock.mockReset()
    connectActionMock.mockImplementation(async () => ({ data: undefined }))
    setCoexistWhatsappAPI.mockReset()
    listWhatsappPhoneNumbersInternalAPI.mockReset()
    toastErrorMock.mockClear()
    harness.mount()
  })

  afterEach(() => {
    harness.unmount()
  })

  test("offers the connect options unfrozen before Meta returns a code", () => {
    expect(switches().length).toBeGreaterThan(0)
    expect(container().querySelector("fieldset")?.disabled).toBe(false)
  })

  test("restored connected result is applied once and removes the session URL", async () => {
    harness.unmount()
    window.history.replaceState(
      {},
      "",
      "/channels/create?channel=whatsapp&workspaceId=ws-1&connectSession=123",
    )
    const initial = {
      result: connectedResult({ phoneNumberId: "single" }).data,
      connectExisting: false,
    } as Parameters<typeof harness.mount>[0]
    toastSuccessMock.mockClear()
    replaceMock.mockClear()
    harness.mount(initial)
    await flush()
    if (initial) {
      harness.rerender(initial)
    }
    await flush()
    expect(toastSuccessMock).toHaveBeenCalledTimes(1)
    expect(replaceMock.mock.invocationCallOrder[0]).toBeLessThan(
      pushMock.mock.invocationCallOrder[0],
    )
    expect(replaceMock).toHaveBeenCalledWith(
      "/channels/create?channel=whatsapp&workspaceId=ws-1",
    )
  })

  test("a restored connected result freezes Continue while the page moves on", async () => {
    harness.unmount()
    harness.mount({
      result: connectedResult({ phoneNumberId: "single" }).data,
      connectExisting: false,
    } as Parameters<typeof harness.mount>[0])
    await flush()
    expect(container().querySelector("fieldset")?.disabled).toBe(true)
    const button = Array.from(container().querySelectorAll("button")).find(
      (el) => el.textContent?.includes("whatsapp.autoConnect.inProgress"),
    )
    expect(button?.disabled).toBe(true)
  })

  test("restored coexist-eligible connection opens its popup", async () => {
    harness.unmount()
    harness.mount({
      result: connectedResult({
        phoneNumberId: "single",
        coexistEligible: true,
      }).data,
      connectExisting: true,
    } as Parameters<typeof harness.mount>[0])
    await flush()
    expect(container().textContent).toContain("coexist-popup")
  })

  test("cancelled callback stays silent and removes the session URL", async () => {
    harness.unmount()
    toastErrorMock.mockClear()
    replaceMock.mockClear()
    harness.mount({ result: null, connectExisting: false })
    await flush()
    expect(toastErrorMock).not.toHaveBeenCalled()
    expect(replaceMock).toHaveBeenCalledTimes(1)
  })

  test("restored selection opens the picker with its numbers", async () => {
    harness.unmount()
    harness.mount({
      result: phoneNumberSelectionResult().data,
      connectExisting: true,
    } as Parameters<typeof harness.mount>[0])
    await flush()
    expect(container().textContent).toContain("Phone A")
    expect(container().textContent).toContain("Phone B")
  })

  test("pre-core failure shows the existing generic error", async () => {
    harness.unmount()
    harness.mount({
      result: null,
      error: "connectFailed",
      connectExisting: false,
    })
    await flush()
    expect(toastErrorMock).toHaveBeenCalledWith(
      'messages.connectFailed:{"feature":"Whatsapp"}',
    )
  })

  describe("pre-connect options", () => {
    // The server start route now owns the Meta dialog; Continue navigates this tab.
    test.each([
      false,
      true,
    ])("continues in the same tab with existing=%s", (existing) => {
      if (existing) {
        click(switches()[0])
      }
      const openSpy = vi.spyOn(window, "open")
      clickButtonByText("actions.continue")
      expect(navigateMock).toHaveBeenCalledWith("ws-1", existing)
      expect(openSpy).not.toHaveBeenCalled()
      openSpy.mockRestore()
    })

    test("Continue stays disabled while leaving for Meta and frees again on Back", () => {
      navigateMock.mockClear()
      clickButtonByText("actions.continue")
      expect(container().querySelector("fieldset")?.disabled).toBe(true)
      clickButtonByText("actions.continue")
      expect(navigateMock).toHaveBeenCalledTimes(1)
      act(() => {
        window.dispatchEvent(
          new PageTransitionEvent("pageshow", { persisted: true }),
        )
      })
      expect(container().querySelector("fieldset")?.disabled).toBe(false)
    })

    test("manual connect is offered only while connect-existing is on, and no transfer option exists", async () => {
      expect(switches()).toHaveLength(1)

      click(switches()[0])
      await flush()
      expect(switches()).toHaveLength(2)

      // Manual on: the card shows only the manual section, whose own switch
      // is now the first one.
      click(switches()[1])
      await flush()
      expect(container().querySelector('input[name="wabaId"]')).not.toBeNull()

      click(switches()[0])
      await flush()
      expect(container().querySelector('input[name="wabaId"]')).toBeNull()

      click(switches()[0])
      await flush()
      expect(switches()).toHaveLength(1)
    })
  })

  describe("manual connect", () => {
    test("the manual radio still binds to a single scalar id and submits", async () => {
      listWhatsappPhoneNumbersInternalAPI.mockResolvedValue({
        data: [PHONE_A],
      })
      connectActionMock.mockImplementationOnce(
        async (input: MockedConnectActionInput = {}) =>
          connectedResult({
            phoneNumberId:
              (input.manualPhoneNumberId as string | undefined) ?? "",
          }),
      )

      // switches()[0] = connectExisting; clicking it reveals the manual
      // switch (switches()[1]).
      click(switches()[0])
      await flush()
      click(switches()[1])
      await flush()

      const wabaInput = container().querySelector<HTMLInputElement>(
        'input[name="wabaId"]',
      )
      const tokenInput = container().querySelector<HTMLInputElement>(
        'input[name="accessToken"]',
      )
      act(() => {
        setNativeInputValue(wabaInput, "waba-1")
        setNativeInputValue(tokenInput, "token-1")
      })

      clickButtonByText("actions.continue")
      await flush()

      // `workspaceId` is load-bearing: the procedure hands it to
      // `resolvePlatformOwnerId`, so dropping it resolves the platform-global
      // WhatsApp credential instead of the reseller's for a sub-account.
      expect(listWhatsappPhoneNumbersInternalAPI).toHaveBeenCalledWith({
        wabaId: "waba-1",
        accessToken: "token-1",
        workspaceId: "ws-1",
      })
      expect(radios()).toHaveLength(1)

      click(radios()[0])
      await flush()

      clickButtonByText("whatsapp.continueManualConnect")
      await flush()

      expect(connectActionMock).toHaveBeenCalledWith(
        expect.objectContaining({
          manualConnect: true,
          manualPhoneNumberId: PHONE_A.id,
        }),
      )
      const lastCall =
        connectActionMock.mock.calls.at(-1)?.[0] ??
        ({} as Record<string, unknown>)
      expect(Array.isArray(lastCall.manualPhoneNumberId)).toBe(false)
    })
  })
  describe("direct-submit failure toasts (top-level form's own auto-submit, not the picker)", () => {
    test("a limitReached outcome toasts its own reason key, not the generic notSelectable copy", async () => {
      connectActionMock.mockImplementationOnce(async () => ({
        data: {
          kind: "outcome",
          outcome: {
            sourceId: "phone-single",
            name: "phone-single",
            status: "limitReached",
            reason: "channelLimit",
            coexistEligible: false,
          },
        },
      }))

      await restoreCallbackResult()
      await flush()

      expect(toastErrorMock).toHaveBeenCalledWith(
        "channels.connectMany.reason.channelLimit",
      )
    })

    test("a providerRejected failure outcome toasts its own reason key, not the generic notSelectable copy", async () => {
      connectActionMock.mockImplementationOnce(async () => ({
        data: {
          kind: "outcome",
          outcome: {
            sourceId: "phone-single",
            name: "phone-single",
            status: "failed",
            reason: "providerRejected",
            coexistEligible: false,
          },
        },
      }))

      await restoreCallbackResult()
      await flush()

      expect(toastErrorMock).toHaveBeenCalledWith(
        "channels.connectMany.reason.providerRejected",
      )
    })

    test("a duplicated outcome still toasts the channel's duplicated key", async () => {
      connectActionMock.mockImplementationOnce(async () => ({
        data: {
          kind: "outcome",
          outcome: {
            sourceId: "phone-single",
            name: "phone-single",
            status: "duplicated",
            reason: "alreadyConnected",
            coexistEligible: false,
          },
        },
      }))

      await restoreCallbackResult()
      await flush()

      expect(toastErrorMock).toHaveBeenCalledWith(
        "channels.duplicated.whatsapp",
      )
    })
  })
})
