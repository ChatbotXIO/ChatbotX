import type { TenantLegalPagesState } from "@chatbotx.io/business/tenant-legal-pages"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

const router = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock("next/navigation", () => ({ useRouter: () => router }))

const toastMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock("sonner", () => ({ toast: toastMocks }))

vi.mock(
  "../src/enterprise/features/legal-pages/actions/update-legal-pages.action",
  () => ({ updateLegalPagesAction: { name: "update" } }),
)
vi.mock(
  "../src/enterprise/features/legal-pages/actions/preview-legal-pages.action",
  () => ({ previewLegalPagesAction: { name: "preview" } }),
)

// `useAction` stand-in: one `execute` and one set of callbacks per action.
type ActionCallbacks = {
  onSuccess: (arg: { data: unknown; input: unknown }) => void
  onError: (arg: { error: unknown; input: unknown }) => void
}
const actions = vi.hoisted(() => ({
  execute: { update: vi.fn(), preview: vi.fn() },
  callbacks: {} as Record<string, ActionCallbacks>,
  pending: { update: false, preview: false },
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (
    action: { name: "update" | "preview" },
    callbacks: ActionCallbacks,
  ) => {
    actions.callbacks[action.name] = callbacks
    return {
      execute: actions.execute[action.name],
      isPending: actions.pending[action.name],
    }
  },
}))

// The real adapter wires a safe-action to react-hook-form; here the form is a
// real react-hook-form instance with the real resolver, and the action's
// `executeAsync` is `adapter.submitted`: it gets what the card sends.
const adapter = vi.hoisted(() => ({
  submitted: vi.fn(),
  actionProps: undefined as
    | {
        onSuccess: (arg: { data: unknown }) => void
        onError: (arg: {
          error: {
            serverError?: string
            validationErrors?: Record<string, { _errors?: string[] }>
          }
        }) => void
      }
    | undefined,
  form: undefined as ReturnType<typeof useForm> | undefined,
}))
vi.mock("@next-safe-action/adapter-react-hook-form/hooks", () => ({
  useHookFormAction: (
    _action: unknown,
    resolver: Parameters<typeof useForm>[0] extends infer O
      ? O extends { resolver?: infer R }
        ? R
        : never
      : never,
    options: {
      formProps: { defaultValues: unknown }
      actionProps: typeof adapter.actionProps
    },
  ) => {
    adapter.actionProps = options.actionProps
    const form = useForm({
      resolver,
      defaultValues: options.formProps.defaultValues as never,
    })
    adapter.form = form as never
    return { form, action: { executeAsync: adapter.submitted } }
  },
}))

const { LegalPagesSettings } = await import(
  "../src/enterprise/features/legal-pages/components/legal-pages-settings"
)

const NO_URLS: TenantLegalPagesState["urls"] = {
  terms: null,
  privacy: null,
  "cookie-policy": null,
  dpa: null,
}
const LIVE_URLS: TenantLegalPagesState["urls"] = {
  terms: "https://app.banana.test/legal/terms",
  privacy: "https://app.banana.test/legal/privacy",
  "cookie-policy": "https://app.banana.test/legal/cookie-policy",
  dpa: "https://app.banana.test/legal/dpa",
}
const BASE: TenantLegalPagesState = {
  details: {
    legalName: "Banana Co",
    registeredAddress: null,
    countryCode: "VN",
    registrationNumber: null,
    contactEmail: "legal@banana.test",
  },
  published: false,
  linkedOnSignUp: false,
  missingFields: [],
  customDomain: "app.banana.test",
  urls: NO_URLS,
}
const LIVE: TenantLegalPagesState = {
  ...BASE,
  published: true,
  urls: LIVE_URLS,
}

describe("LegalPagesSettings", () => {
  let container: HTMLDivElement
  let root: Root

  const render = (state: TenantLegalPagesState) =>
    act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <LegalPagesSettings initialState={state} />
        </NextIntlClientProvider>,
      )
    })

  const text = () => document.body.textContent ?? ""
  const buttonByText = (label: string) =>
    Array.from(document.body.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === label,
    )
  const saveButton = () => buttonByText("Save")
  const publishSwitch = () =>
    container.querySelector<HTMLElement>("[role='switch']")
  const reviewCheckbox = () =>
    container.querySelector<HTMLElement>("#legal-pages-reviewed")
  const input = (name: string) =>
    container.querySelector<HTMLInputElement>(`input[name='${name}']`)
  const type = (name: string, value: string) =>
    act(() => {
      const field = input(name)
      if (!field) {
        throw new Error(`no ${name} input`)
      }
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(field, value)
      field.dispatchEvent(new Event("input", { bubbles: true }))
    })
  const click = (element: HTMLElement | undefined | null) =>
    act(() => element?.click())
  const openPreview = async () => {
    click(buttonByText("Preview and download"))
    await vi.waitFor(() => expect(text()).toContain("Loading the document"))
  }
  const submitForm = async () =>
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        )
      await Promise.resolve()
    })

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    // base-ui's Switch builds a PointerEvent on click, which jsdom lacks.
    if (!window.PointerEvent) {
      Object.assign(window, { PointerEvent: MouseEvent })
    }
    vi.clearAllMocks()
    actions.pending.update = false
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  describe("no active domain", () => {
    test("the switch stays off and points to custom domain setup", () => {
      render({ ...BASE, customDomain: null })

      expect(publishSwitch()?.hasAttribute("data-disabled")).toBe(true)
      const link = container.querySelector<HTMLAnchorElement>(
        "a[href='/portal/custom-domain']",
      )
      expect(link?.textContent).toBe("Set up a custom domain")
    })

    test("pages that are still published can be switched off, and the card says they are not reachable", () => {
      render({ ...LIVE, customDomain: null, urls: NO_URLS })

      expect(publishSwitch()?.hasAttribute("data-disabled")).toBe(false)
      expect(text()).toContain(
        "Your pages are not reachable until you have an active custom domain.",
      )
      expect(text()).not.toContain("Publishing needs an active custom domain.")
      expect(
        container.querySelector("a[href='/portal/custom-domain']")?.textContent,
      ).toBe("Set up a custom domain")
    })

    test("with an active domain no domain message shows", () => {
      render(LIVE)

      expect(text()).not.toContain("Publishing needs an active custom domain.")
      expect(container.querySelector("a[href='/portal/custom-domain']")).toBe(
        null,
      )
    })

    test("the form and the preview still work", async () => {
      render({ ...BASE, customDomain: null })

      await openPreview()

      expect(actions.execute.preview).toHaveBeenCalledWith(
        expect.objectContaining({ document: "terms", legalName: "Banana Co" }),
      )
    })
  })

  describe("layout", () => {
    test("the country is a searchable list showing the saved country", () => {
      render(BASE)

      expect(container.querySelector("[role='combobox']")?.textContent).toBe(
        "Vietnam",
      )
    })

    test("choosing the empty entry of an empty country is no change", () => {
      render({ ...BASE, details: { ...BASE.details, countryCode: null } })

      click(container.querySelector<HTMLElement>("[role='combobox']"))
      const clearItem = Array.from(
        document.body.querySelectorAll<HTMLElement>("[cmdk-item]"),
      ).find((item) => item.textContent === "----")
      expect(clearItem).toBeDefined()
      click(clearItem)

      expect(saveButton()?.hasAttribute("disabled")).toBe(true)
    })

    test("no field is marked optional and the hints read as specified", () => {
      render(BASE)

      expect(text()).not.toContain("(optional)")
      expect(text()).toContain(
        "Chamber of commerce or company number, optional.",
      )
      expect(text()).toContain(
        "One line per element (street, city, country). Shown in the contact blocks.",
      )
      expect(text()).toContain(
        "Where the company is established. Used as the governing law and the courts in the Terms.",
      )
    })
  })

  describe("saving", () => {
    test("Save is disabled until something changes", () => {
      render(BASE)
      expect(saveButton()?.hasAttribute("disabled")).toBe(true)

      type("legalName", "Banana Ltd")
      expect(saveButton()?.hasAttribute("disabled")).toBe(false)
    })

    test("only the changed detail is sent, never the publish state", async () => {
      render(LIVE)
      type("registrationNumber", "0312345678")
      await submitForm()

      expect(adapter.submitted).toHaveBeenCalledExactlyOnceWith({
        registrationNumber: "0312345678",
      })
    })

    test("switching the pages on sends the switch alone", async () => {
      render(BASE)
      click(publishSwitch())
      click(reviewCheckbox())
      await submitForm()

      expect(adapter.submitted).toHaveBeenCalledExactlyOnceWith({
        published: true,
      })
    })

    test("a detail and the switch together are both sent, nothing else", async () => {
      render(BASE)
      type("legalName", "Banana Ltd")
      click(publishSwitch())
      click(reviewCheckbox())
      await submitForm()

      expect(adapter.submitted).toHaveBeenCalledExactlyOnceWith({
        legalName: "Banana Ltd",
        published: true,
      })
    })

    test("a tab left open on old values cannot undo another editor's publish change", async () => {
      // This tab loaded the pages as unpublished; meanwhile another editor
      // published them. Saving a detail here must not send `published`.
      render(BASE)
      type("contactEmail", "privacy@banana.test")
      await submitForm()

      expect(adapter.submitted).toHaveBeenCalledExactlyOnceWith({
        contactEmail: "privacy@banana.test",
      })
    })

    test("a value typed back to the saved one is not sent", async () => {
      render(BASE)
      type("legalName", "Banana Ltd")
      type("legalName", "Banana Co")
      type("registrationNumber", "42")
      await submitForm()

      expect(adapter.submitted).toHaveBeenCalledExactlyOnceWith({
        registrationNumber: "42",
      })
    })

    test("a wrong email shows its reason in words, and nothing is sent", async () => {
      render(BASE)
      type("contactEmail", "abc")
      await submitForm()

      await vi.waitFor(() =>
        expect(text()).toContain("Enter a valid email address."),
      )
      expect(adapter.submitted).not.toHaveBeenCalled()
    })

    test("a name over the limit shows a plain message", async () => {
      render(BASE)
      type("legalName", "x".repeat(201))
      await submitForm()

      await vi.waitFor(() =>
        expect(text()).toContain("Enter at most 200 characters."),
      )
      expect(text()).not.toContain("Too big")
      expect(adapter.submitted).not.toHaveBeenCalled()
    })

    test("after a save the card shows the server's state and starts clean", () => {
      render(BASE)
      type("legalName", "Banana Ltd")

      act(() =>
        adapter.actionProps?.onSuccess({
          data: {
            ...LIVE,
            details: { ...LIVE.details, legalName: "Banana Ltd" },
          },
        }),
      )

      expect(text()).toContain("Your hosted pages")
      expect(
        container.querySelector<HTMLAnchorElement>("section a")?.href,
      ).toBe(LIVE_URLS.terms)
      expect(input("legalName")?.value).toBe("Banana Ltd")
      expect(saveButton()?.hasAttribute("disabled")).toBe(true)
      expect(toastMocks.success).toHaveBeenCalledWith(
        "Legal pages updated successfully",
      )
      expect(router.refresh).toHaveBeenCalledOnce()
    })

    test("while a save is pending the fields, switch and checkbox cannot be edited", async () => {
      let finishSave: () => void = () => undefined
      adapter.submitted.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finishSave = resolve
        }),
      )
      render(BASE)
      type("legalName", "Banana Ltd")
      click(publishSwitch())
      const pending = submitForm()
      await vi.waitFor(() => expect(adapter.submitted).toHaveBeenCalledOnce())

      const fieldset = container.querySelector("fieldset")
      expect(fieldset?.disabled).toBe(true)
      for (const control of [
        input("legalName"),
        input("contactEmail"),
        container.querySelector("textarea"),
        container.querySelector("[role='combobox']"),
        publishSwitch(),
        reviewCheckbox(),
      ]) {
        expect(
          control?.matches(":disabled") ||
            control?.hasAttribute("data-disabled"),
        ).toBe(true)
      }

      finishSave()
      await act(async () => {
        await pending
      })
      await vi.waitFor(() => expect(fieldset?.disabled).toBe(false))
    })

    test("a failed save toasts the error and keeps what was typed", () => {
      render(BASE)
      type("legalName", "Banana Ltd")

      act(() =>
        adapter.actionProps?.onError({ error: { serverError: "Boom" } }),
      )

      expect(toastMocks.error).toHaveBeenCalledWith("Boom")
      expect(input("legalName")?.value).toBe("Banana Ltd")
      expect(saveButton()?.hasAttribute("disabled")).toBe(false)
    })

    test("a failure that never reached the server still toasts", () => {
      render(BASE)

      act(() => adapter.actionProps?.onError({ error: {} }))

      expect(toastMocks.error).toHaveBeenCalledExactlyOnceWith(
        messages.messages.sendConnectionError,
      )
    })

    test("a refusal on a field does not also toast", () => {
      render(BASE)

      act(() =>
        adapter.actionProps?.onError({
          error: {
            validationErrors: {
              published: { _errors: ["Add and activate a custom domain."] },
            },
          },
        }),
      )

      expect(toastMocks.error).not.toHaveBeenCalled()
    })

    test("a refusal from the service shows on its field", () => {
      render(BASE)

      act(() => {
        adapter.form?.setError("contactEmail", {
          message: "Enter an email address for data-protection requests.",
        })
        adapter.form?.setError("published", {
          message: "Add and activate a custom domain before you publish.",
        })
      })

      const messageFor = (name: string) =>
        input(name)
          ?.closest("[data-slot='form-item']")
          ?.querySelector("[data-slot='form-message']")?.textContent
      expect(messageFor("contactEmail")).toBe(
        "Enter an email address for data-protection requests.",
      )
      expect(text()).toContain(
        "Add and activate a custom domain before you publish.",
      )
    })
  })

  describe("publishing", () => {
    test("turning it on asks for the review, and Save waits for the tick", async () => {
      render(BASE)
      expect(reviewCheckbox()).toBe(null)

      click(publishSwitch())
      expect(reviewCheckbox()).not.toBe(null)
      expect(text()).toContain(
        "I will review these templates with my own legal counsel",
      )
      expect(saveButton()?.hasAttribute("disabled")).toBe(true)

      click(reviewCheckbox())
      expect(saveButton()?.hasAttribute("disabled")).toBe(false)
      await submitForm()
      expect(adapter.submitted).toHaveBeenCalledWith({ published: true })
    })

    test("pages that are already published do not ask again", () => {
      render(LIVE)
      expect(reviewCheckbox()).toBe(null)
    })

    test("turning it off asks first and sends nothing until confirmed", async () => {
      render(LIVE)
      click(publishSwitch())
      expect(saveButton()?.hasAttribute("disabled")).toBe(false)

      await submitForm()
      await vi.waitFor(() =>
        expect(text()).toContain("Unpublish the legal pages?"),
      )
      expect(text()).toContain(
        "The four pages will show “Not published” and the signup page links to them are removed.",
      )
      expect(adapter.submitted).not.toHaveBeenCalled()

      await act(async () => {
        buttonByText("Unpublish")?.click()
        await Promise.resolve()
      })
      expect(adapter.submitted).toHaveBeenCalledExactlyOnceWith({
        published: false,
      })
    })

    test("an invalid field shows its error and opens no confirmation", async () => {
      render(LIVE)
      click(publishSwitch())
      type("contactEmail", "abc")

      await submitForm()

      await vi.waitFor(() =>
        expect(text()).toContain("Enter a valid email address."),
      )
      expect(text()).not.toContain("Unpublish the legal pages?")
      expect(adapter.submitted).not.toHaveBeenCalled()
    })

    test("cancelling the confirmation keeps everything", async () => {
      render(LIVE)
      click(publishSwitch())
      await submitForm()
      await vi.waitFor(() =>
        expect(text()).toContain("Unpublish the legal pages?"),
      )

      click(buttonByText("Cancel"))

      expect(adapter.submitted).not.toHaveBeenCalled()
      await vi.waitFor(() =>
        expect(text()).not.toContain("Unpublish the legal pages?"),
      )
    })
  })

  describe("hosted pages", () => {
    test("are not shown until the pages are live", () => {
      render(BASE)
      expect(text()).not.toContain("Your hosted pages")
    })

    test("list the four pages as links that open in a new tab, each followed by its address as text", () => {
      render(LIVE)

      expect(text()).toContain("Your hosted pages")
      const links = Array.from(
        container.querySelectorAll<HTMLAnchorElement>("section a"),
      )
      expect(links.map((link) => link.href)).toEqual(Object.values(LIVE_URLS))
      expect(links.map((link) => link.getAttribute("target"))).toEqual(
        new Array(4).fill("_blank"),
      )
      expect(links.map((link) => link.nextElementSibling?.textContent)).toEqual(
        Object.values(LIVE_URLS),
      )
      expect(container.querySelector("section input")).toBe(null)
      expect(
        Array.from(container.querySelectorAll("section button")).map(
          (button) => button.textContent,
        ),
      ).toEqual(["Use these links on the signup page"])
      expect(buttonByText("Use these links on the signup page")).toBeDefined()
    })

    test("using the links sends only that choice", () => {
      render(LIVE)

      click(buttonByText("Use these links on the signup page"))

      expect(actions.execute.update).toHaveBeenCalledWith({
        linkedOnSignUp: true,
      })
    })

    test("links in use show their state and can be undone in one click", () => {
      render({ ...LIVE, linkedOnSignUp: true })

      expect(text()).toContain("Used on your signup page")
      expect(buttonByText("Use these links on the signup page")).toBe(undefined)
      click(buttonByText("Undo"))

      expect(actions.execute.update).toHaveBeenCalledWith({
        linkedOnSignUp: false,
      })
      expect(text()).not.toContain("Unpublish the legal pages?")
    })

    test("show the server's answer after a link change, without touching unsaved edits", () => {
      render(LIVE)
      type("legalName", "Typed, not saved")

      act(() =>
        actions.callbacks.update?.onSuccess({
          data: { ...LIVE, linkedOnSignUp: true },
          input: { linkedOnSignUp: true },
        }),
      )

      expect(text()).toContain("Used on your signup page")
      expect(input("legalName")?.value).toBe("Typed, not saved")
      expect(toastMocks.success).toHaveBeenCalledWith(
        "Legal pages updated successfully",
      )
    })

    test("a refused link change says why", () => {
      render(LIVE)

      act(() =>
        actions.callbacks.update?.onError({
          error: {
            validationErrors: {
              linkedOnSignUp: {
                _errors: [
                  "Publish the pages before you use them on the signup page.",
                ],
              },
            },
          },
          input: { linkedOnSignUp: true },
        }),
      )

      expect(toastMocks.error).toHaveBeenCalledWith(
        "Publish the pages before you use them on the signup page.",
      )
    })
  })

  describe("a link change that never reached the server", () => {
    test("toasts the connection message", () => {
      render(LIVE)

      act(() => actions.callbacks.update?.onError({ error: {}, input: {} }))

      expect(toastMocks.error).toHaveBeenCalledExactlyOnceWith(
        messages.messages.sendConnectionError,
      )
    })
  })

  describe("preview", () => {
    const FILLED = { title: "Terms of Service", sections: [] }

    test("uses the values on screen, saved or not", async () => {
      render(BASE)
      type("contactEmail", "privacy@new.test")

      await openPreview()

      expect(actions.execute.preview).toHaveBeenCalledWith(
        expect.objectContaining({
          document: "terms",
          contactEmail: "privacy@new.test",
        }),
      )
    })

    test("an invalid value shows on its field and opens nothing", async () => {
      render(BASE)
      type("legalName", "x".repeat(250))

      click(buttonByText("Preview and download"))

      await vi.waitFor(() =>
        expect(text()).toContain("Enter at most 200 characters."),
      )
      expect(actions.execute.preview).not.toHaveBeenCalled()
      expect(text()).not.toContain("Loading the document")
    })

    test("shows the document with copy, Word and print actions", async () => {
      render(BASE)
      await openPreview()
      expect(text()).toContain("Loading the document…")

      act(() =>
        actions.callbacks.preview?.onSuccess({
          data: {
            title: "Terms of Service",
            sections: [
              {
                heading: "1. Parties",
                blocks: [
                  { type: "paragraph", text: "[Your legal entity] agrees" },
                ],
              },
            ],
          },
          input: { document: "terms" },
        }),
      )

      expect(text()).toContain("[Your legal entity] agrees")
      expect(buttonByText("Copy text")).toBeDefined()
      expect(buttonByText("Download for Word")).toBeDefined()
      expect(buttonByText("Print or save as PDF")).toBeDefined()
      expect(
        document.body.querySelector("[data-slot='dialog-title']")?.textContent,
      ).toBe("Preview and download")
      expect(text()).not.toContain("Filled with the details above")
      for (const label of [
        "Copy text",
        "Download for Word",
        "Print or save as PDF",
      ]) {
        expect(buttonByText(label)?.querySelector("svg")).toBe(null)
      }
    })

    test("loads another document when its tab is chosen, once", async () => {
      render(BASE)
      await openPreview()
      act(() =>
        actions.callbacks.preview?.onSuccess({
          data: FILLED,
          input: { document: "terms" },
        }),
      )
      actions.execute.preview.mockClear()

      click(buttonByText("Data Processing Agreement"))
      expect(actions.execute.preview).toHaveBeenCalledWith(
        expect.objectContaining({ document: "dpa" }),
      )
      act(() =>
        actions.callbacks.preview?.onSuccess({
          data: { title: "DPA", sections: [] },
          input: { document: "dpa" },
        }),
      )
      actions.execute.preview.mockClear()

      click(buttonByText("Terms of Service"))
      click(buttonByText("Data Processing Agreement"))
      expect(actions.execute.preview).not.toHaveBeenCalled()
    })

    test("a failed load offers a retry", async () => {
      render(BASE)
      await openPreview()

      act(() =>
        actions.callbacks.preview?.onError({
          error: {},
          input: { document: "terms" },
        }),
      )
      expect(text()).toContain("Could not load the document.")
      actions.execute.preview.mockClear()

      click(buttonByText("Retry"))
      expect(actions.execute.preview).toHaveBeenCalledWith(
        expect.objectContaining({ document: "terms" }),
      )
      expect(text()).toContain("Loading the document…")
    })

    test("closing it and opening it again reads the values then on screen", async () => {
      render(BASE)
      await openPreview()
      click(document.querySelector<HTMLElement>("[data-slot='dialog-close']"))
      type("legalName", "Banana Ltd")
      actions.execute.preview.mockClear()

      await openPreview()

      expect(actions.execute.preview).toHaveBeenCalledWith(
        expect.objectContaining({ legalName: "Banana Ltd" }),
      )
    })
  })
})
