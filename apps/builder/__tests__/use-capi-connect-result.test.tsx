// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  replace: vi.fn(),
  search: { value: "" },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace }),
  useSearchParams: () => new URLSearchParams(mocks.search.value),
}))
vi.mock("sonner", () => ({
  toast: { error: mocks.toastError, success: mocks.toastSuccess },
}))

const { useCapiConnectResult } = await import("@/hooks/use-capi-connect-result")

const onResult = vi.fn()

function Probe() {
  useCapiConnectResult(onResult)
  return null
}

describe("useCapiConnectResult", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.useFakeTimers()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
    window.history.replaceState({}, "", "/space/ws-1/conversions/destinations")
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.useRealTimers()
  })

  function mount(search: string) {
    mocks.search.value = search
    act(() => {
      root.render(<Probe />)
    })
    act(() => {
      vi.runAllTimers()
    })
  }

  test("does nothing on a page that was not reached from a connect", () => {
    mount("other=1")

    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(mocks.replace).not.toHaveBeenCalled()
  })

  test("confirms a successful connect and cleans the URL", () => {
    mount("capiConnect=success&other=1")

    expect(mocks.toastSuccess).toHaveBeenCalledWith("connect.success")
    expect(mocks.replace).toHaveBeenCalledWith(
      "/space/ws-1/conversions/destinations?other=1",
      { scroll: false },
    )
  })

  test.each([
    "cancelled",
    "notFound",
    "pageNotFound",
    "accountNotFound",
    "datasetFailed",
    "sessionExpired",
    "failed",
  ])("explains a %s failure", (reason) => {
    mount(`capiConnect=error&capiReason=${reason}`)

    expect(mocks.toastError).toHaveBeenCalledWith(
      `connectResult.errors.${reason}`,
    )
    expect(mocks.replace).toHaveBeenCalledWith(
      "/space/ws-1/conversions/destinations",
      {
        scroll: false,
      },
    )
  })

  test("degrades an unknown reason to a generic failure", () => {
    mount("capiConnect=error&capiReason=whatever")

    expect(mocks.toastError).toHaveBeenCalledWith("connectResult.errors.failed")
  })

  test("hands the outcome to the page before the params are stripped, so it can reload its state", () => {
    mount("capiConnect=success")

    expect(onResult).toHaveBeenCalledWith({ status: "success" })
    expect(onResult.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.replace.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    )
  })

  test("reports a failure with its reason too, and stays silent on a plain visit", () => {
    mount("capiConnect=error&capiReason=cancelled")
    expect(onResult).toHaveBeenCalledWith({
      status: "error",
      reason: "cancelled",
    })

    onResult.mockClear()
    mount("other=1")
    expect(onResult).not.toHaveBeenCalled()
  })

  test("on the Conversions page a failed return toasts and strips only the connect params, keeping the destination and step", () => {
    window.history.replaceState({}, "", "/space/ws-1/conversions/destinations")
    mount(
      "capiConnect=error&capiReason=failed&destination=meta%3Amessenger%3A11&step=connect",
    )

    expect(mocks.toastError).toHaveBeenCalledWith("connectResult.errors.failed")
    expect(onResult).toHaveBeenCalledWith({ status: "error", reason: "failed" })
    expect(mocks.replace).toHaveBeenCalledWith(
      "/space/ws-1/conversions/destinations?destination=meta%3Amessenger%3A11&step=connect",
      { scroll: false },
    )
  })

  test("on the Conversions page a successful return also drops the wizard step so a reload does not reopen Connect", () => {
    window.history.replaceState({}, "", "/space/ws-1/conversions/destinations")
    mount("capiConnect=success&destination=meta%3Amessenger%3A11&step=connect")

    expect(mocks.replace).toHaveBeenCalledWith(
      "/space/ws-1/conversions/destinations?destination=meta%3Amessenger%3A11",
      { scroll: false },
    )
  })
})
