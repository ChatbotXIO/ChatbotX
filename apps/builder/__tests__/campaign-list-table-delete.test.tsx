// @vitest-environment jsdom

import type { ReactNode } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type {
  MessagingAdInsightResource,
  MessagingAdOperationResource,
} from "@/features/ads-campaign/schema/resource"

const mocks = vi.hoisted(() => ({
  deleteMessagingAd: vi.fn(async () => undefined),
  onChanged: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values?.name ? `${key}:${values.name}` : key,
}))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock("@/lib/orpc/orpc", () => ({
  client: { adsCampaignAPI: { deleteMessagingAd: mocks.deleteMessagingAd } },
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
  AlertDialog: ({ children, open }: { children: ReactNode; open: boolean }) =>
    open ? <div data-alert-dialog>{children}</div> : null,
  AlertDialogAction: ({
    children,
    onClick,
  }: {
    children: ReactNode
    onClick?: () => void
  }) => (
    <button data-confirm onClick={onClick} type="button">
      {children}
    </button>
  ),
  AlertDialogCancel: ({ children }: { children: ReactNode }) => (
    <button data-cancel type="button">
      {children}
    </button>
  ),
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
  overrides: Partial<MessagingAdOperationResource> = {},
): MessagingAdOperationResource => ({
  id: "op-1",
  workspaceId: "ws-1",
  channel: "messenger",
  kind: "messaging",
  adAccountId: "act_1",
  name: "Spring sale",
  createState: "adCreated",
  publishState: "created",
  metaCampaignId: null,
  metaAdSetId: null,
  metaAdCreativeId: null,
  metaAdId: null,
  lastError: null,
  cleanupError: null,
  effectiveStatus: null,
  createdAt: new Date("2026-01-01"),
  ...overrides,
})

let container: HTMLDivElement
let root: Root
const render = (
  rows: MessagingAdOperationResource[],
  insightsByAdId?: Map<string, MessagingAdInsightResource>,
) =>
  act(() => {
    root.render(
      <CampaignListTable
        insightsByAdId={insightsByAdId}
        insightsLoading={false}
        onChanged={mocks.onChanged}
        rows={rows}
        workspaceId="ws-1"
      />,
    )
  })
const buttonByText = (text: string) =>
  Array.from(container.querySelectorAll("button")).find((button) =>
    button.textContent?.includes(text),
  )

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

describe("Click to Message Ads delete", () => {
  test("choosing Delete asks for confirmation first and deletes nothing yet", () => {
    render([row()])

    act(() => buttonByText("actions.delete")?.click())

    expect(
      container.querySelector("[data-alert-dialog]")?.textContent,
    ).toContain("adsCampaign.deleteConfirm.title:Spring sale")
    expect(mocks.deleteMessagingAd).not.toHaveBeenCalled()
  })

  test("cancelling keeps the ad", () => {
    render([row()])
    act(() => buttonByText("actions.delete")?.click())

    act(() =>
      container.querySelector<HTMLButtonElement>("[data-cancel]")?.click(),
    )

    expect(mocks.deleteMessagingAd).not.toHaveBeenCalled()
  })

  test("confirming deletes that operation and refreshes the list", async () => {
    render([row(), row({ id: "op-2", name: "Other" })])
    act(() => buttonByText("actions.delete")?.click())

    await act(async () => {
      container.querySelector<HTMLButtonElement>("[data-confirm]")?.click()
      await Promise.resolve()
    })

    expect(mocks.deleteMessagingAd).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      operationId: "op-1",
    })
    expect(mocks.onChanged).toHaveBeenCalledTimes(1)
  })

  test("an ad whose delete Meta has not fully accepted shows Deleting with the reason", () => {
    render([
      row({
        publishState: "deleting",
        cleanupError: "Meta refused to delete the ad set",
      }),
    ])

    expect(container.textContent).toContain("adsCampaign.list.deleting")
    expect(container.textContent).toContain("Meta refused to delete the ad set")
  })
})

describe("Click to Message Ads performance", () => {
  test("spend has no currency symbol when Meta omits the ad account's currency", () => {
    render(
      [row({ metaAdId: "ad-1" })],
      new Map([
        [
          "ad-1",
          {
            adId: "ad-1",
            currency: null,
            impressions: 10,
            reach: 8,
            spend: 1234.5,
            clicks: 2,
            conversations: 0,
            costPerConversation: null,
          },
        ],
      ]),
    )

    expect(container.textContent).toContain("1,234.5")
    expect(container.textContent).not.toContain("$")
  })
})
