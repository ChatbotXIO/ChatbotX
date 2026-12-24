import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import { WebhookDeliveryHistory } from "@/features/webhooks/webhook-delivery-history"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ dateTime: () => "date" }),
}))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("@/components/filter-select", () => ({ FilterSelect: () => null }))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    webhooksAPI: {
      key: () => ["webhooks"],
      listWebhookDeliveriesAuthenticatedAPI: { infiniteOptions: () => ({}) },
      getWebhookDeliveryAuthenticatedAPI: { queryOptions: () => ({}) },
    },
  },
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: vi.fn(), isPending: false }),
}))
vi.mock("@/features/webhooks/actions/resend-webhook-delivery-action", () => ({
  resendWebhookDeliveryAction: { bind: () => ({}) },
}))

const query = vi.hoisted(() => ({ history: {} as Record<string, unknown> }))
vi.mock("@tanstack/react-query", () => ({
  useInfiniteQuery: () => query.history,
  useQuery: () => ({ isPending: true }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}))

let root: Root | null = null
let container: HTMLDivElement | null = null

const render = (history: Record<string, unknown>, canInspect = true) => {
  query.history = { refetch: vi.fn(), ...history }
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() =>
    root?.render(
      <WebhookDeliveryHistory
        canInspect={canInspect}
        webhookId="w"
        workspaceId="ws"
      />,
    ),
  )
  return container
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
})

const delivery = (id: string, status: string) => ({
  id,
  event: "message_received",
  eventId: `e-${id}`,
  status,
  attemptCount: 1,
  nextAttemptAt: new Date(),
  lastResponseStatus: null as number | null,
  lastError: null as string | null,
  deliveredAt: null,
  createdAt: new Date(),
})
const page = (...items: ReturnType<typeof delivery>[]) => ({
  isPending: false,
  isError: false,
  isSuccess: true,
  data: { pages: [{ items, nextCursor: null }] },
})

describe("WebhookDeliveryHistory", () => {
  test("loading shows only skeletons, never the empty text", () => {
    const el = render({ isPending: true, isError: false, isSuccess: false })
    expect(el.querySelector("[aria-busy=true]")).not.toBeNull()
    expect(el.textContent).not.toContain("webhooks.history.empty")
  })

  test("an error offers a retry and no empty text", () => {
    const el = render({ isPending: false, isError: true, isSuccess: false })
    expect(el.textContent).toContain("webhooks.history.error")
    expect(el.textContent).toContain("actions.retry")
    expect(el.textContent).not.toContain("webhooks.history.empty")
  })

  test("no deliveries shows the empty state", () => {
    const el = render(page())
    expect(el.textContent).toContain("webhooks.history.empty")
  })

  test("lists each delivery with its status label", () => {
    const el = render(page(delivery("1", "failed"), delivery("2", "pending")))
    expect(el.querySelectorAll("li").length).toBe(2)
    expect(el.textContent).toContain("webhooks.history.status.failed")
    expect(el.textContent).toContain("webhooks.history.status.pending")
  })

  test("a workspace admin can expand a delivery to read its payload and resend it", () => {
    const el = render(page(delivery("1", "failed")))
    expect(el.querySelectorAll("li button").length).toBe(1)
    expect(el.textContent).not.toContain("webhooks.history.adminOnlyHint")
  })

  test("another member sees the rows without payload or resend, and is told why", () => {
    const el = render(page(delivery("1", "failed")), false)
    expect(el.querySelectorAll("li").length).toBe(1)
    expect(el.querySelector("li button")).toBeNull()
    expect(el.textContent).toContain("webhooks.history.status.failed")
    expect(el.textContent).toContain("webhooks.history.adminOnlyHint")
  })

  test("another member still sees why a delivery failed", () => {
    const el = render(
      page({
        ...delivery("1", "failed"),
        lastError: "The endpoint answered 503",
        lastResponseStatus: 503,
      }),
      false,
    )
    expect(el.textContent).toContain("The endpoint answered 503")
    expect(el.textContent).toContain("webhooks.history.responseStatus")
    expect(el.querySelector("li button")).toBeNull()
  })
})
