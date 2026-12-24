import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { WebhookSecurityCard } from "@/features/webhooks/webhook-security-card"

vi.mock("next-intl", () => ({
  useTranslations: () =>
    Object.assign((key: string) => key, {
      rich: (key: string) => key,
    }),
}))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("@chatbotx.io/ui/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ render }: { render: React.ReactNode }) => render,
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="tooltip">{children}</div>
  ),
}))
vi.mock("@/components/confirm-dialog", () => ({
  ConfirmDialog: (props: {
    open: boolean
    title: string
    onConfirm: () => void
  }) =>
    props.open ? (
      <div data-testid="confirm">
        <span>{props.title}</span>
        <button
          data-testid="confirm-yes"
          onClick={props.onConfirm}
          type="button"
        >
          yes
        </button>
      </div>
    ) : null,
}))

const actions = vi.hoisted(() => ({
  config: {} as Record<string, { onSuccess?: (arg: unknown) => void }>,
  execute: {} as Record<string, ReturnType<typeof vi.fn>>,
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (
    action: { kind: string },
    config: { onSuccess?: (arg: unknown) => void },
  ) => {
    actions.config[action.kind] = config
    actions.execute[action.kind] ??= vi.fn()
    return { execute: actions.execute[action.kind], isPending: false }
  },
}))
vi.mock("@/features/webhooks/actions/webhook-signing-secret-actions", () => ({
  revealWebhookSigningSecretAction: { bind: () => ({ kind: "reveal" }) },
  rotateWebhookSigningSecretAction: { bind: () => ({ kind: "rotate" }) },
}))

let root: Root | null = null
let container: HTMLDivElement | null = null

const render = (canManage: boolean) => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() =>
    root?.render(
      <WebhookSecurityCard
        canManage={canManage}
        webhookId="w"
        workspaceId="ws"
      />,
    ),
  )
  return container
}

const button = (el: HTMLElement, text: string) =>
  Array.from(el.querySelectorAll("button")).find((b) =>
    b.textContent?.includes(text),
  ) as HTMLButtonElement

const click = (target: HTMLElement) =>
  act(() => {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })

beforeEach(() => {
  actions.execute = {}
})
afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
})

describe("WebhookSecurityCard", () => {
  test("a non-admin gets disabled buttons and the admin-only tooltip", () => {
    const el = render(false)

    expect(button(el, "webhooks.security.reveal").disabled).toBe(true)
    expect(button(el, "webhooks.security.rotate").disabled).toBe(true)
    expect(el.textContent).toContain("webhooks.security.adminOnly")
  })

  test("an admin sees no tooltip and the secret stays hidden until revealed", () => {
    const el = render(true)

    expect(el.querySelector("[data-testid=tooltip]")).toBeNull()
    expect(el.querySelector("input")).toBeNull()
  })

  test("the help button is labelled and opens the explanation on click", () => {
    const el = render(true)
    const help = el.querySelector(
      "button[aria-label='webhooks.security.helpLabel']",
    ) as HTMLElement

    expect(document.body.textContent).not.toContain("webhooks.security.help")
    click(help)
    expect(document.body.textContent).toContain("webhooks.security.help")
  })

  test("hovering the help button also shows the explanation", () => {
    vi.useFakeTimers()
    try {
      const el = render(true)
      const help = el.querySelector(
        "button[aria-label='webhooks.security.helpLabel']",
      ) as HTMLElement

      act(() => {
        help.dispatchEvent(
          new MouseEvent("mouseenter", { bubbles: false, clientX: 1 }),
        )
        help.dispatchEvent(
          new MouseEvent("mousemove", { bubbles: true, clientX: 2 }),
        )
        vi.advanceTimersByTime(300)
      })
      expect(document.body.textContent).toContain("webhooks.security.help")
    } finally {
      vi.useRealTimers()
    }
  })

  test("reveal asks the server, shows the secret, and hide removes it again", () => {
    const el = render(true)

    click(button(el, "webhooks.security.reveal"))
    expect(actions.execute.reveal).toHaveBeenCalledTimes(1)

    act(() =>
      actions.config.reveal.onSuccess?.({ data: { signingSecret: "whsec_x" } }),
    )
    expect(el.querySelector("input")?.value).toBe("whsec_x")

    click(button(el, "webhooks.security.hide"))
    expect(el.querySelector("input")).toBeNull()
  })

  test("rotate only runs after the confirmation, and then shows the new secret", () => {
    const el = render(true)

    click(button(el, "webhooks.security.rotate"))
    expect(el.querySelector("[data-testid=confirm]")).not.toBeNull()
    expect(actions.execute.rotate).not.toHaveBeenCalled()

    click(el.querySelector("[data-testid=confirm-yes]") as HTMLElement)
    expect(actions.execute.rotate).toHaveBeenCalledTimes(1)

    act(() =>
      actions.config.rotate.onSuccess?.({
        data: { signingSecret: "whsec_new" },
      }),
    )
    expect(el.querySelector("input")?.value).toBe("whsec_new")
    expect(el.querySelector("[data-testid=confirm]")).toBeNull()
  })
})
