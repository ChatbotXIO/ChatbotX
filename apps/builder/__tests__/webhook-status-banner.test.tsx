import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import { WebhookStatusBanner } from "@/features/webhooks/webhook-status-banner"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ dateTime: () => "when" }),
}))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const refresh = vi.hoisted(() => vi.fn())
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }))

const invalidateQueries = vi.hoisted(() => vi.fn())
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries }),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: { webhooksAPI: { key: () => ["webhooksAPI"] } },
}))

const resume = vi.hoisted(() => ({
  execute: vi.fn(),
  onSuccess: undefined as undefined | (() => void),
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (_action: unknown, config: { onSuccess: () => void }) => {
    resume.onSuccess = config.onSuccess
    return { execute: resume.execute, isPending: false }
  },
}))
vi.mock("@/features/webhooks/actions/resume-webhook-action", () => ({
  resumeWebhookAction: { bind: () => ({}) },
}))

let root: Root | null = null
let container: HTMLDivElement | null = null

const HOUR = 3_600_000
const render = (webhook: {
  disabledAt: Date | null
  pausedUntil: Date | null
}) => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() =>
    root?.render(
      <WebhookStatusBanner
        webhook={{ id: "w", ...webhook }}
        workspaceId="ws"
      />,
    ),
  )
  return container
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  vi.clearAllMocks()
})

describe("WebhookStatusBanner", () => {
  test("shows nothing for an active webhook", () => {
    expect(render({ disabledAt: null, pausedUntil: null }).textContent).toBe("")
  })

  test("shows nothing once a pause has expired", () => {
    const el = render({
      disabledAt: null,
      pausedUntil: new Date(Date.now() - HOUR),
    })
    expect(el.textContent).toBe("")
  })

  test("a current pause says so and offers Resume", () => {
    const el = render({
      disabledAt: null,
      pausedUntil: new Date(Date.now() + HOUR),
    })
    expect(el.textContent).toContain("webhooks.status.pausedTitle")
    expect(el.textContent).not.toContain("webhooks.status.disabledTitle")
    expect(el.textContent).toContain("actions.resume")
  })

  test("a disable wins over a pause", () => {
    const el = render({
      disabledAt: new Date(),
      pausedUntil: new Date(Date.now() + HOUR),
    })
    expect(el.textContent).toContain("webhooks.status.disabledTitle")
    expect(el.textContent).not.toContain("webhooks.status.pausedTitle")
  })

  test("Resume runs the action, then refreshes the history queries and the page", () => {
    const el = render({ disabledAt: new Date(), pausedUntil: null })

    act(() => {
      el.querySelector("button")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      )
    })
    expect(resume.execute).toHaveBeenCalledTimes(1)

    act(() => resume.onSuccess?.())
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["webhooksAPI"],
    })
    expect(refresh).toHaveBeenCalled()
  })
})
