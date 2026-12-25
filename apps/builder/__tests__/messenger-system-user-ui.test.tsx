// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { NextIntlClientProvider } from "next-intl"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

type MutationOptions = {
  mutationFn: (input: unknown) => Promise<unknown>
  onSuccess?: (data: unknown) => void | Promise<void>
  onError?: (error: unknown) => void
}

/** What each mocked API answers: the test sets one before it acts. */
const apis = vi.hoisted(() => ({
  calls: [] as { api: string; input: unknown }[],
  answers: {} as Record<string, { data: unknown } | { error: unknown }>,
  ownApp: { data: undefined, error: null, isPending: false } as {
    data: unknown
    error: unknown
    isPending: boolean
  },
  pathname: "/space/ws-1/settings/channels/messenger",
  search: new URLSearchParams(),
  router: { push: vi.fn(), refresh: vi.fn(), replace: vi.fn() },
  invalidateInboxes: vi.fn(),
  invalidateQueries: vi.fn(async () => undefined),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock("@tanstack/react-query", async () => {
  const { useState } = await import("react")
  return {
    // A stateful stand-in: `data` / `error` follow the answer the test set, `reset` clears them.
    useMutation: (options: MutationOptions) => {
      const [state, setState] = useState<{ data?: unknown; error?: unknown }>(
        {},
      )
      const run = async (input: unknown) => {
        try {
          const data = await options.mutationFn(input)
          setState({ data })
          await options.onSuccess?.(data)
          return data
        } catch (error) {
          setState({ error })
          options.onError?.(error)
          throw error
        }
      }
      return {
        data: state.data,
        error: state.error ?? null,
        isPending: false,
        reset: () => setState({}),
        mutate: (input: unknown) => {
          run(input).catch(() => undefined)
        },
        mutateAsync: (input: unknown) => run(input),
      }
    },
    useQuery: () => ({
      data: apis.ownApp.data,
      error: apis.ownApp.error,
      isError: apis.ownApp.error !== null,
      isPending: apis.ownApp.isPending,
    }),
    useQueryClient: () => ({ invalidateQueries: apis.invalidateQueries }),
  }
})
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    integrationMessengerAPIs: {
      getOwnMetaAppAPI: {
        key: () => ["getOwnApp"],
        queryOptions: (options: object) => options,
      },
    },
  },
}))
vi.mock("@/lib/orpc/orpc", () => {
  // What each route answers: the test sets `apis.answers[name]` before it acts.
  const route = (api: string) => (input: unknown) => {
    apis.calls.push({ api, input })
    const answer = apis.answers[api]
    if (answer && "error" in answer) {
      return Promise.reject(answer.error)
    }
    return Promise.resolve(answer?.data)
  }
  return {
    client: {
      integrationMessengerAPIs: {
        previewSystemUserPagesAPI: route("preview"),
        startSystemUserConnectSessionAPI: route("start"),
        updateSystemUserTokenAPI: route("update"),
      },
    },
  }
})
vi.mock("next/navigation", () => ({
  usePathname: () => apis.pathname,
  useRouter: () => apis.router,
  useSearchParams: () => apis.search,
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/tenant/tenant-settings-provider", () => ({
  useTenantSettings: () => ({ name: "Acme Bots" }),
}))
vi.mock(
  "../src/features/integration-messenger/components/messenger-reconnect",
  () => ({
    MessengerReconnect: () => <button type="button">reconnect</button>,
  }),
)
vi.mock("sonner", () => ({
  toast: { error: apis.toastError, success: apis.toastSuccess },
}))
vi.mock("@/features/inboxes/provider/inbox-hook", () => ({
  useInvalidateInboxes: () => apis.invalidateInboxes,
}))
vi.mock("@/hooks/use-clipboard", () => ({
  useClipboard: () => ({ handleCopy: vi.fn() }),
}))
vi.mock("@chatbotx.io/ui/components/ui/dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>
  return {
    Dialog: Pass,
    DialogContent: Pass,
    DialogDescription: Pass,
    DialogFooter: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass,
  }
})
vi.mock("@chatbotx.io/ui/components/ui/alert-dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>
  return {
    AlertDialog: Pass,
    AlertDialogAction: ({
      children,
      onClick,
    }: {
      children?: ReactNode
      onClick?: (event: { preventDefault: () => void }) => void
    }) => (
      <button
        data-testid="confirm"
        onClick={() => onClick?.({ preventDefault: () => undefined })}
        type="button"
      >
        {children}
      </button>
    ),
    AlertDialogCancel: Pass,
    AlertDialogContent: Pass,
    AlertDialogDescription: Pass,
    AlertDialogFooter: Pass,
    AlertDialogHeader: Pass,
    AlertDialogTitle: Pass,
    AlertDialogTrigger: ({ render }: { render: ReactNode }) => <>{render}</>,
  }
})
// Base UI's checkbox needs PointerEvent, which jsdom lacks.
vi.mock("@chatbotx.io/ui/components/ui/checkbox", () => ({
  Checkbox: ({
    checked,
    id,
    onCheckedChange,
  }: {
    checked?: boolean
    id?: string
    onCheckedChange?: (checked: boolean) => void
  }) => (
    <input
      checked={checked}
      id={id}
      onChange={(event) => onCheckedChange?.(event.target.checked)}
      type="checkbox"
    />
  ),
}))
// A checkbox with the switch's contract: Base UI's own needs PointerEvent.
vi.mock("@chatbotx.io/ui/components/ui/switch", () => ({
  Switch: ({
    checked,
    disabled,
    id,
    onCheckedChange,
  }: {
    checked?: boolean
    disabled?: boolean
    id?: string
    onCheckedChange?: (checked: boolean) => void
  }) => (
    <input
      aria-checked={checked ?? false}
      checked={checked ?? false}
      disabled={disabled}
      id={id}
      onChange={(event) => onCheckedChange?.(event.target.checked)}
      role="switch"
      type="checkbox"
    />
  ),
}))
vi.mock("@chatbotx.io/ui/components/ui/collapsible", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>
  return {
    Collapsible: Pass,
    CollapsibleContent: Pass,
    CollapsibleTrigger: Pass,
  }
})

const { ManualTokenConnectForm } = await import(
  "../src/features/channel-connect/components/manual-token-connect/manual-token-connect-form"
)
const { UpdateTokenDialog } = await import(
  "../src/features/channel-connect/components/manual-token-connect/update-token-dialog"
)
const { CONNECT_CHANNEL_REGISTRY } = await import(
  "../src/features/channel-connect/lib/registry"
)

const config = CONNECT_CHANNEL_REGISTRY.messenger.manualTokenConnect
const { MessengerCreate } = await import(
  "../src/features/integration-messenger/components/messenger-create"
)
const { MessengerTokenActions } = await import(
  "../src/features/integration-messenger/components/messenger-token-actions"
)

const OWN_APP = {
  appId: "1234567",
  verifyToken: "verify-me",
  webhookUrl: "https://example.test/integrations/messenger/webhook/c/9",
}

const PREVIEW = {
  app: { appId: "99999", source: "platform" },
  grantedScopes: ["pages_show_list"],
  missingOptionalScopes: ["leads_retrieval"],
  mode: "preview",
  pages: [
    {
      connectedWhere: null,
      integrationId: null,
      name: "Acme Shoes",
      pageId: "111",
      selectable: true,
      unavailableReason: null,
    },
    {
      connectedWhere: null,
      integrationId: null,
      name: "Acme Hats",
      pageId: "222",
      selectable: false,
      unavailableReason: "missingTask",
    },
  ],
  systemUserId: "su-1",
  tokenExpiresAt: 0,
}

const updatedPage = (
  integrationId: string,
  name: string,
  overrides: object = {},
) => ({
  conflictReason: null,
  integrationId,
  name,
  outcome: "updated",
  pageId: `page-${integrationId}`,
  permissions: {
    added: ["leads_retrieval"],
    granted: ["pages_show_list", "leads_retrieval"],
    previous: ["pages_show_list"],
    removed: [],
  },
  previouslyConnectedWith: "system_user",
  ...overrides,
})

describe("System User connect and token update UI", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    apis.calls.length = 0
    for (const key of Object.keys(apis.answers)) {
      delete apis.answers[key]
    }
    apis.ownApp = {
      data: { app: null },
      error: null,
      isPending: false,
    }
    apis.search = new URLSearchParams()
    vi.clearAllMocks()
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (node: ReactNode) => {
    act(() =>
      root.render(
        <NextIntlClientProvider locale="en" messages={messages}>
          {node}
        </NextIntlClientProvider>,
      ),
    )
  }
  const buttonByText = (text: string) =>
    Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes(text),
    )
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
  // Async: the mutations call the (mocked) client, which answers on a later tick.
  const click = async (element: Element | undefined) => {
    expect(element).toBeDefined()
    await act(async () => {
      ;(element as HTMLElement).click()
      await flush()
    })
  }
  const inputValues = () =>
    Array.from(container.querySelectorAll("input")).map((input) => input.value)
  const typeToken = (value: string) => {
    const input = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="password"]'),
    ).at(-1)
    expect(input).toBeDefined()
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set
      setter?.call(input, value)
      input?.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }
  const submitTokenForm = async () => {
    const form = container.querySelector("form")
    await act(async () => {
      form?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      )
      await flush()
    })
  }

  describe("ManualTokenConnectForm", () => {
    const renderConnect = () =>
      render(<ManualTokenConnectForm config={config} workspaceId="ws-1" />)
    const field = (name: string) =>
      container.querySelector<HTMLInputElement>(`input[name="${name}"]`)
    const setField = (name: string, value: string) => {
      const input = field(name)
      expect(input, name).not.toBeNull()
      act(() => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set?.call(input, value)
        input?.dispatchEvent(new Event("input", { bubbles: true }))
      })
    }
    const verify = async () => {
      await act(async () => {
        container
          .querySelector("form")
          ?.dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          )
        await flush()
      })
    }

    test("shows the generic System User guide with the token field only: no App ID, no App Secret, no request-access step, no switch", () => {
      renderConnect()

      expect(field("accessToken")?.type).toBe("password")
      expect(field("appId")).toBeNull()
      expect(field("appSecret")).toBeNull()
      expect(container.querySelector('input[role="switch"]')).toBeNull()
      expect(container.textContent).not.toContain("Request access")
      expect(container.textContent).toContain("Assign assets → Apps")
    })

    test("a rejected token shows a friendly message and offers no way on", async () => {
      apis.answers.preview = {
        error: new ORPCError("metaTokenInvalid", { message: "raw" }),
      }
      renderConnect()
      setField("accessToken", "EAAinvalid")
      await verify()

      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "Meta rejected this token",
      )
      expect((buttonByText("Select Pages") as HTMLButtonElement).disabled).toBe(
        true,
      )
    })

    test("a token of an app this account cannot add names that app", async () => {
      apis.answers.preview = {
        error: new ORPCError("metaTokenForAnotherApp", {
          data: { appId: "7654321", appName: "Acme Bot" },
          message: "raw",
        }),
      }
      renderConnect()
      setField("accessToken", "EAAx")
      await verify()

      expect(container.textContent).toContain("Acme Bot (ID 7654321)")
    })

    test("lists the permissions a token is missing", async () => {
      apis.answers.preview = {
        error: new ORPCError("metaTokenMissingScopes", {
          data: { missingScopes: "pages_messaging,pages_show_list" },
          message: "raw",
        }),
      }
      renderConnect()
      setField("accessToken", "EAAx")
      await verify()

      expect(container.textContent).toContain(
        "pages_messaging, pages_show_list",
      )
    })

    test("a verified token shows its Pages, then continues to the existing picker", async () => {
      apis.answers.preview = { data: PREVIEW }
      apis.answers.start = {
        data: { selectPath: "/channels/messenger/select?session=s-1" },
      }
      renderConnect()
      setField("accessToken", "EAAvalid")
      await verify()

      expect(container.textContent).toContain("Acme Shoes")
      expect(container.textContent).toContain("Assign the Page with Messages")

      await click(buttonByText("Select Pages"))

      expect(apis.calls.at(-1)).toEqual({
        api: "start",
        input: { accessToken: "EAAvalid", workspaceId: "ws-1" },
      })
      expect(apis.router.push).toHaveBeenCalledWith(
        "/channels/messenger/select?session=s-1",
      )
    })

    test("a token of the saved own app shows the webhook values to set, like WhatsApp's manual result", async () => {
      apis.ownApp = {
        data: { app: OWN_APP },
        error: null,
        isPending: false,
      }
      apis.answers.preview = {
        data: { ...PREVIEW, app: { appId: "1234567", source: "ownApp" } },
      }
      renderConnect()
      setField("accessToken", "EAAvalid")
      await verify()

      expect(inputValues()).toContain(OWN_APP.webhookUrl)
      expect(inputValues()).not.toContain(OWN_APP.verifyToken)
      const reveal = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Show Verify token"]',
      )
      expect(reveal).not.toBeNull()
      act(() => reveal?.click())
      expect(inputValues()).toContain(OWN_APP.verifyToken)
      expect(container.textContent).toContain("messaging_postbacks")
      expect(container.textContent).toContain(
        "Acme Bots doesn't verify Meta's signature on this app's webhooks, so keep the Callback URL private.",
      )
    })

    test("a token of the platform app shows no webhook values", async () => {
      apis.ownApp = {
        data: { app: OWN_APP },
        error: null,
        isPending: false,
      }
      apis.answers.preview = { data: PREVIEW }
      renderConnect()
      setField("accessToken", "EAAvalid")
      await verify()

      expect(inputValues()).not.toContain(OWN_APP.webhookUrl)
    })

    test("editing the token after a check clears the result", async () => {
      apis.answers.preview = { data: PREVIEW }
      renderConnect()
      setField("accessToken", "EAAvalid")
      await verify()
      expect(container.textContent).toContain("Acme Shoes")

      setField("accessToken", "EAAother")

      expect(container.textContent).not.toContain("Acme Shoes")
    })
  })

  describe("UpdateTokenDialog", () => {
    const DRY_RUN = {
      app: { appId: "99999", source: "platform" },
      dryRun: true,
      tokenExpiresAt: 0,
      pages: [
        updatedPage("1", "Acme Shoes"),
        updatedPage("2", "Acme Hats"),
        updatedPage("3", "Acme Bags", { outcome: "notListed" }),
      ],
      systemUserId: "su-1",
    }
    const renderUpdate = (
      connectedWith: "facebook_login" | "system_user" = "system_user",
    ) =>
      render(
        <UpdateTokenDialog
          config={config}
          integration={{ id: "1", name: "Acme Shoes" }}
          mode={connectedWith === "facebook_login" ? "switch" : "update"}
          onOpenChange={vi.fn()}
          open={true}
          workspaceId="ws-1"
        />,
      )

    test("a dry run shows the permission changes and the opt-in for the Pages that can take the token", async () => {
      apis.answers.update = { data: DRY_RUN }
      renderUpdate()
      typeToken("EAAnew")
      await submitTokenForm()

      expect(apis.calls[0]).toEqual({
        api: "update",
        input: {
          accessToken: "EAAnew",
          applyTo: "same_system_user",
          dryRun: true,
          id: "1",
          workspaceId: "ws-1",
        },
      })
      expect(container.textContent).toContain("Newly granted")
      expect(container.textContent).toContain("Still missing")
      expect(container.textContent).toContain("catalog_management")
      // Only the other Page that would be updated counts; the unlisted one does not.
      expect(container.textContent).toContain("1 other Page")
    })

    test("a token that never expires shows Never and no warning", async () => {
      apis.answers.update = { data: DRY_RUN }
      renderUpdate()
      typeToken("EAAnew")
      await submitTokenForm()

      expect(container.textContent).toContain("Expires")
      expect(container.textContent).toContain("Never")
      expect(container.textContent).not.toContain("This token expires")
    })

    test("a token that expires shows its date and the cannot-refresh warning", async () => {
      apis.answers.update = {
        data: { ...DRY_RUN, tokenExpiresAt: 4_102_444_800 },
      }
      renderUpdate()
      typeToken("EAAnew")
      await submitTokenForm()

      expect(container.textContent).toContain("2100")
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "This token expires",
      )
    })

    test("saving without the opt-in updates only this Page, refreshes and closes", async () => {
      apis.answers.update = { data: DRY_RUN }
      renderUpdate()
      typeToken("EAAnew")
      await submitTokenForm()
      apis.answers.update = {
        data: {
          ...DRY_RUN,
          dryRun: false,
          pages: [updatedPage("1", "Acme Shoes")],
        },
      }

      await click(buttonByText("Save token"))

      expect(apis.calls[1]).toEqual({
        api: "update",
        input: {
          accessToken: "EAAnew",
          applyTo: "page",
          dryRun: false,
          id: "1",
          workspaceId: "ws-1",
        },
      })
      expect(apis.invalidateInboxes).toHaveBeenCalled()
      expect(apis.router.refresh).toHaveBeenCalled()
      expect(apis.toastSuccess).toHaveBeenCalledWith("Token updated")
    })

    test("with the opt-in it applies to the same System User, and a partial result stays open with each outcome", async () => {
      apis.answers.update = { data: DRY_RUN }
      renderUpdate()
      typeToken("EAAnew")
      await submitTokenForm()
      await click(
        container.querySelector('input[type="checkbox"]') ?? undefined,
      )
      apis.answers.update = {
        data: {
          ...DRY_RUN,
          dryRun: false,
          pages: [
            updatedPage("1", "Acme Shoes"),
            updatedPage("2", "Acme Hats", { outcome: "subscriptionFailed" }),
          ],
        },
      }

      await click(buttonByText("Save token"))

      expect(apis.calls[1]?.input).toMatchObject({
        applyTo: "same_system_user",
        dryRun: false,
      })
      expect(container.textContent).toContain("webhook subscription failed")
      expect(apis.toastSuccess).not.toHaveBeenCalled()
    })

    test("a token for another app is refused with its message and cannot be saved", async () => {
      apis.answers.update = {
        error: new ORPCError("metaTokenForAnotherApp", { message: "raw" }),
      }
      renderUpdate()
      typeToken("EAAother")
      await submitTokenForm()

      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "different Meta app",
      )
      expect((buttonByText("Save token") as HTMLButtonElement).disabled).toBe(
        true,
      )
    })

    test("switching a Facebook-login Page uses its own title", () => {
      renderUpdate("facebook_login")

      expect(container.textContent).toContain("Switch to System User")
      expect(container.textContent).toContain("connected with Facebook login")
    })
  })

  describe("MessengerCreate card", () => {
    const renderAdd = (canLoginWithFacebook = true) =>
      render(
        <MessengerCreate
          canLoginWithFacebook={canLoginWithFacebook}
          facebookLoginHref="/channels/create/messenger?workspaceId=ws-1"
          workspaceId="ws-1"
        />,
      )
    const manualSwitch = () =>
      container.querySelector<HTMLInputElement>('input[role="switch"]')
    const facebookLink = () =>
      Array.from(container.querySelectorAll("a")).find(
        (link) =>
          link.getAttribute("href") ===
          "/channels/create/messenger?workspaceId=ws-1",
      )

    test("starts on Facebook login, which is a plain link to the OAuth start route", () => {
      renderAdd()

      expect(facebookLink()?.getAttribute("href")).toBe(
        "/channels/create/messenger?workspaceId=ws-1",
      )
      expect(container.querySelector('input[type="password"]')).toBeNull()
    })

    test("switching the manual option on swaps Facebook login for the token flow, and off brings it back", async () => {
      renderAdd()

      await click(manualSwitch() ?? undefined)

      expect(facebookLink()).toBeUndefined()
      expect(container.querySelector('input[type="password"]')).not.toBeNull()

      await click(manualSwitch() ?? undefined)

      expect(facebookLink()).toBeDefined()
      expect(container.querySelector('input[type="password"]')).toBeNull()
    })
  })

  describe("MessengerCreate without a Messenger OAuth credential", () => {
    test("offers only the pasted token: no Facebook link and no manual-option switch", () => {
      render(
        <MessengerCreate
          canLoginWithFacebook={false}
          facebookLoginHref="/channels/create/messenger?workspaceId=ws-1"
          workspaceId="ws-1"
        />,
      )

      expect(container.textContent).not.toContain(
        "Manual connect using System User access token",
      )
      expect(
        Array.from(container.querySelectorAll("a")).some(
          (link) =>
            link.getAttribute("href") ===
            "/channels/create/messenger?workspaceId=ws-1",
        ),
      ).toBe(false)
      expect(container.querySelector('input[type="password"]')).not.toBeNull()
    })
  })

  describe("MessengerTokenActions", () => {
    const page = (connectedWith: "system_user" | "facebook_login") => ({
      connectedWith,
      id: "1",
      inboxId: "10",
      name: "Acme Shoes",
      tokenRefreshError: null,
      appId: "1234567",
    })
    const renderActions = (
      connectedWith: "system_user" | "facebook_login",
      openUpdateByDefault = false,
    ) =>
      render(
        <MessengerTokenActions
          integrationMessenger={page(connectedWith)}
          openUpdateByDefault={openUpdateByDefault}
        />,
      )

    test("a System User Page offers Update token, never a login", () => {
      renderActions("system_user")

      expect(buttonByText("Update token")).toBeDefined()
      expect(buttonByText("reconnect")).toBeUndefined()
      expect(buttonByText("Switch to System User")).toBeUndefined()
    })

    test("a Facebook-login Page offers Reconnect and Switch to System User", () => {
      renderActions("facebook_login")

      expect(buttonByText("reconnect")).toBeDefined()
      expect(buttonByText("Switch to System User")).toBeDefined()
      expect(buttonByText("Update token")).toBeUndefined()
    })

    test("opened from the deep link, closing the dialog drops only the updateToken parameter", async () => {
      apis.search = new URLSearchParams("updateToken=1&tab=x")
      renderActions("system_user", true)
      expect(container.textContent).toContain("Update System User token")

      await click(buttonByText("Cancel"))

      expect(apis.router.replace).toHaveBeenCalledWith(
        "/space/ws-1/settings/channels/messenger?tab=x",
      )
    })

    test("with nothing else in the URL the replace goes to the bare path", async () => {
      apis.search = new URLSearchParams("updateToken=1")
      renderActions("system_user", true)

      await click(buttonByText("Cancel"))

      expect(apis.router.replace).toHaveBeenCalledWith(
        "/space/ws-1/settings/channels/messenger",
      )
    })

    test("a dialog the person opened themselves leaves the URL alone", async () => {
      renderActions("system_user")

      await click(buttonByText("Cancel"))

      expect(apis.router.replace).not.toHaveBeenCalled()
    })
  })
})
