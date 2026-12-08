// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

type Query = {
  data?: unknown
  error?: unknown
  isError: boolean
  isFetching: boolean
  isPending: boolean
  refetch: () => void
}

const idle = (overrides: Partial<Query> = {}): Query => ({
  isError: false,
  isFetching: false,
  isPending: false,
  refetch: vi.fn(),
  ...overrides,
})

const mocks = vi.hoisted(() => ({
  contact: { value: null as unknown },
  destination: { value: null as unknown },
}))

vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useContactDestination: () => mocks.contact.value,
  useConversionDestination: () => mocks.destination.value,
}))

const { useSendDestination } = await import(
  "@/features/conversions/hooks/use-send-destination"
)
const { emptyDraft } = await import("@/features/conversions/lib/send-event")

type Api = ReturnType<typeof useSendDestination>

const chatDraft = { ...emptyDraft(null), contact: { id: "9", name: "Lan" } }
const connected = {
  data: {
    name: "Shop A",
    setup: {
      platform: "meta",
      steps: [
        { key: "connect", status: "done", reasonCode: null, fixAction: null },
      ],
    },
  },
}

describe("useSendDestination", () => {
  let container: HTMLDivElement
  let root: Root
  let api: Api

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    mocks.contact.value = idle()
    mocks.destination.value = idle()
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const mount = (lockedDestinationKey: string | null = null) => {
    const Harness = () => {
      api = useSendDestination(chatDraft, lockedDestinationKey)
      return null
    }
    act(() => {
      root.render(<Harness />)
    })
  }

  test("a customer on a channel Conversions API does not cover is told so instead of a silent dead end", () => {
    mocks.contact.value = idle({
      data: {
        destinationKey: "meta:telegram:5",
        conversationId: "1",
        blocker: "channelUnsupported",
      },
    })
    // No destination exists for the channel: the read of it fails.
    mocks.destination.value = idle({ isError: true })

    mount()

    expect(api.block).toBe("channelUnsupported")
  })

  test("an unsupported channel is reported even when the dialog is locked to a destination, and no destination is read", () => {
    mocks.contact.value = idle({
      data: {
        destinationKey: null,
        conversationId: "1",
        blocker: "channelUnsupported",
      },
    })

    mount("meta:messenger:1")

    expect(api.block).toBe("channelUnsupported")
    expect(api.key).toBeNull()
  })

  test("a customer whose latest conversation is on another destination than the locked one is told so", () => {
    mocks.contact.value = idle({
      data: {
        destinationKey: "meta:whatsapp:2",
        conversationId: "1",
        blocker: null,
      },
    })

    mount("meta:messenger:1")

    expect(api.block).toBe("otherDestination")
  })

  test("a destination that could not be read can be read again, and is not reported as connected or missing", () => {
    const refetchDestination = vi.fn()
    mocks.contact.value = idle({
      data: {
        destinationKey: "meta:messenger:1",
        conversationId: "1",
        blocker: null,
      },
    })
    mocks.destination.value = idle({
      isError: true,
      refetch: refetchDestination,
    })

    mount()
    expect(api.block).toBe("loadFailed")
    api.retry()

    expect(refetchDestination).toHaveBeenCalledTimes(1)
  })

  test("a failed conversation read is read again through the conversation", () => {
    const refetchContact = vi.fn()
    mocks.contact.value = idle({
      isError: true,
      error: new Error("boom"),
      refetch: refetchContact,
    })

    mount()
    expect(api.block).toBe("loadFailed")
    api.retry()

    expect(refetchContact).toHaveBeenCalledTimes(1)
  })

  test("a click-to-ad customer without a click is blocked only once the destination is known to be connected", () => {
    mocks.contact.value = idle({
      data: {
        destinationKey: "meta:whatsapp:1",
        conversationId: "1",
        blocker: "noClickId",
      },
    })
    mocks.destination.value = idle(connected)

    mount()

    expect(api.block).toBe("noClickId")
  })

  test("nothing stands in the way of a connected destination with no blocker", () => {
    mocks.contact.value = idle({
      data: {
        destinationKey: "meta:messenger:1",
        conversationId: "1",
        blocker: null,
      },
    })
    mocks.destination.value = idle(connected)

    mount()

    expect(api.block).toBeNull()
  })
})
