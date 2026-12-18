// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import type { ReactNode } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { MessagingAdOperationResource } from "@/features/ads-campaign/schema/resource"

const mocks = vi.hoisted(() => ({
  retryMessagingAd: vi.fn(),
  toastError: vi.fn(),
  onReconnectPartnership: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string) => key,
}))
vi.mock("sonner", () => ({
  toast: { error: mocks.toastError, success: vi.fn() },
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: { adsCampaignAPI: { retryMessagingAd: mocks.retryMessagingAd } },
}))
vi.mock("@/features/ads-campaign/components/publish-confirm-dialog", () => ({
  PublishConfirmDialog: () => null,
}))

const passthrough = ({ children }: { children: ReactNode }) => children
vi.mock("@chatbotx.io/ui/components/ui/dropdown-menu", () => ({
  DropdownMenu: passthrough,
  DropdownMenuContent: passthrough,
  DropdownMenuTrigger: () => null,
  DropdownMenuItem: ({
    children,
    onClick,
  }: {
    children: ReactNode
    onClick?: () => void
  }) => (
    <button onClick={onClick} type="button">
      {children}
    </button>
  ),
}))
vi.mock("@chatbotx.io/ui/components/ui/alert-dialog", () => ({
  AlertDialog: () => null,
  AlertDialogAction: passthrough,
  AlertDialogCancel: passthrough,
  AlertDialogContent: passthrough,
  AlertDialogDescription: passthrough,
  AlertDialogFooter: passthrough,
  AlertDialogHeader: passthrough,
  AlertDialogTitle: passthrough,
}))

const { CampaignListTable } = await import(
  "@/features/ads-campaign/components/campaign-list-table"
)

const row = (
  kind: MessagingAdOperationResource["kind"],
): MessagingAdOperationResource => ({
  id: "op-1",
  workspaceId: "ws-1",
  channel: "instagram",
  kind,
  adAccountId: "act_1",
  name: "Creator ad",
  createState: "failed",
  publishState: "draft",
  metaCampaignId: null,
  metaAdSetId: null,
  metaAdCreativeId: null,
  metaAdId: null,
  lastError: null,
  cleanupError: null,
  effectiveStatus: null,
  createdAt: new Date("2026-01-01"),
})

let container: HTMLDivElement
let root: Root

const retryFailingWithReconnect = async (
  kind: MessagingAdOperationResource["kind"],
  code = "adsReconnectRequired",
) => {
  mocks.retryMessagingAd.mockRejectedValue(new ORPCError(code, { status: 409 }))
  act(() => {
    root.render(
      <CampaignListTable
        insightsByAdId={undefined}
        insightsLoading={false}
        onChanged={vi.fn()}
        onReconnectPartnership={mocks.onReconnectPartnership}
        rows={[row(kind)]}
        workspaceId="ws-1"
      />,
    )
  })
  const retry = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.includes("actions.retry"),
  )
  await act(async () => {
    retry?.click()
    await Promise.resolve()
  })
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.clearAllMocks()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("a failed row action that needs one more permission", () => {
  test("a partnership ad offers the partnership reconnect", async () => {
    await retryFailingWithReconnect("partnership")

    const [message, options] = mocks.toastError.mock.calls[0] ?? []
    expect(message).toBe("ads.errors.reconnectRequired")
    options.action.onClick()
    expect(mocks.onReconnectPartnership).toHaveBeenCalledTimes(1)
  })

  test("a partnership ad with a dead connection offers the same reconnect", async () => {
    await retryFailingWithReconnect(
      "partnership",
      "messagingAdsReconnectRequired",
    )

    const [message, options] = mocks.toastError.mock.calls[0] ?? []
    expect(message).toBe("ads.errors.reconnectRequired")
    options.action.onClick()
    expect(mocks.onReconnectPartnership).toHaveBeenCalledTimes(1)
  })

  test("a Click to Message ad only shows the message", async () => {
    await retryFailingWithReconnect("messaging")

    expect(mocks.toastError).toHaveBeenCalledWith(
      "ads.errors.reconnectRequired",
    )
  })
})
