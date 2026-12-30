// @vitest-environment jsdom

/** The leadConnector step's dialog: its fields, its test request and its mappings. */

import "../../../../../../__tests__/helpers/tiptap-jsdom-shims"
import {
  LEAD_CONNECTOR_ACTION_SPECS,
  LEAD_CONNECTOR_FALLBACK_MAX,
  LEAD_CONNECTOR_JSON_PATH_MAX,
  type LeadConnectorAction,
  type LeadConnectorErrorDetails,
  type LeadConnectorFieldKey,
  type LeadConnectorStepSchema,
  leadConnectorActions,
  leadConnectorErrorCodes,
  leadConnectorStepDefaultFn,
} from "@chatbotx.io/flow-config"
import { readJsonPath } from "@chatbotx.io/utils/json-path"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { FormProvider, type UseFormReturn, useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  type Mounted,
  mount,
} from "../../../../../../__tests__/helpers/google-ads-ui"
import {
  settle,
  typeInto,
} from "../../../../../../__tests__/helpers/tiptap-jsdom"
import german from "../../../../../../messages/de.json"
import messages from "../../../../../../messages/en.json"

if (typeof globalThis.PointerEvent === "undefined") {
  Object.assign(globalThis, { PointerEvent: MouseEvent })
}
Element.prototype.scrollIntoView ??= () => undefined
globalThis.ResizeObserver ??= class {
  observe() {
    // jsdom has no layout
  }
  unobserve() {
    // jsdom has no layout
  }
  disconnect() {
    // jsdom has no layout
  }
}

const mocks = vi.hoisted(() => ({
  testRequest: vi.fn(),
  getStatus: vi.fn(),
  listContacts: vi.fn(),
}))

vi.mock("next/navigation", () => ({ useParams: () => ({ workspaceId: "1" }) }))
vi.mock(
  "@/features/integration-lead-connector/actions/test-request.action",
  () => ({ testLeadConnectorRequestAction: mocks.testRequest }),
)
// Needs the tenant's settings.
vi.mock("@/features/contacts/components/contact-avatar", () => ({
  ContactAvatar: () => null,
}))
// Only reachable with `allowCreate`; it loads a server action.
vi.mock("@/features/custom-fields/create-custom-field", () => ({
  CreateCustomFieldDialog: () => null,
}))
vi.mock("@/lib/orpc/query", () => {
  const query =
    (key: string, queryFn: () => unknown) =>
    ({ input, ...options }: { input: unknown }) => ({
      queryKey: [key, input],
      queryFn,
      ...options,
    })
  return {
    orpc: {
      leadConnectorAPI: {
        getStatus: { queryOptions: query("status", () => mocks.getStatus()) },
      },
      contactsAPIs: {
        listContactsByPOSTAuthenticatedAPI: {
          queryOptions: query("contacts", () => mocks.listContacts()),
        },
      },
      customFieldsAPI: {
        key: () => ["customFields"],
        privateListCustomFieldsAPI: {
          queryOptions: query("customFields", () => ({
            data: [
              { id: "501", name: "CRM contact ID", type: "shortText" },
              { id: "502", name: "CRM stage", type: "shortText" },
            ],
          })),
        },
      },
      botFieldAPIs: {
        privateListBotFieldsAPI: {
          queryOptions: query("botFields", () => ({ data: [] })),
        },
      },
      pipelinesAPI: {
        privateListPipelineOptionsAPI: {
          queryOptions: query("pipelines", () => ({ data: [] })),
        },
      },
    },
  }
})

const { default: LeadConnectorStepEditor } = await import(
  "../lead-connector/editor"
)
const { StepStoreProvider } = await import("../../stores/step-store-provider")

const CONNECTED = {
  name: "Acme CRM",
  available: true,
  connection: "connected",
} as const

const text = messages.leadConnector.editor
const germanText = german.leadConnector.editor
const actionLabels = messages.leadConnector.actions
const ACTION = text.action
const TEST_REQUEST = text.testRequest

const FIELD_LABELS: Record<LeadConnectorFieldKey, string> = {
  query: "Query",
  limit: "Limit",
  crmContactId: "Contact ID",
  crmOpportunityId: "Opportunity ID",
  crmPipelineId: "Pipeline ID",
  crmStageId: "Pipeline stage ID",
  crmUserId: "Assigned to (user ID)",
  crmCampaignId: "Campaign ID",
  status: "Status",
  firstName: "First name",
  lastName: "Last name",
  name: "Name",
  email: "Email",
  phone: "Phone",
  address1: "Address",
  city: "City",
  state: "State",
  postalCode: "ZIP / postal code",
  country: "Country",
  website: "Website",
  tags: "Tags",
  customFields: "Custom Fields",
  monetaryValue: "Monetary value",
  getCalendarEvents: "Get calendar events",
}

let ui: Mounted
let parent: UseFormReturn<{ steps: LeadConnectorStepSchema[] }>

const Host = ({ step }: { step: LeadConnectorStepSchema }) => {
  parent = useForm({ defaultValues: { steps: [step] } })
  return (
    <FormProvider {...parent}>
      <LeadConnectorStepEditor parentName="steps.0" />
    </FormProvider>
  )
}

const makeStep = (
  request: LeadConnectorStepSchema["request"],
  rest: Partial<LeadConnectorStepSchema> = {},
): LeadConnectorStepSchema => ({
  ...leadConnectorStepDefaultFn(),
  request,
  ...rest,
})

const saved = () => {
  const { request, keysToRemove, mapping } = parent.getValues("steps.0")
  return { request, keysToRemove, mapping }
}

const dialog = () => {
  const element = document.querySelector<HTMLElement>(
    '[data-slot="dialog-content"]',
  )
  if (!element) {
    throw new Error("the dialog is not open")
  }
  return element
}
const confirmation = () =>
  document.querySelector<HTMLElement>('[data-slot="alert-dialog-content"]')

/** What a screen reader calls the element, without the required marker. */
const nameOf = (element: Element): string => {
  const labelledBy = element.getAttribute("aria-labelledby")
  const label = labelledBy
    ? document.getElementById(labelledBy)
    : Array.from(document.querySelectorAll("label")).find(
        ({ htmlFor }) => htmlFor !== "" && htmlFor === element.id,
      )
  return (element.getAttribute("aria-label") ?? label?.textContent ?? "")
    .replace("*", "")
    .trim()
}

const CONTROLS = 'input:not([aria-hidden]), [role="textbox"], [role="combobox"]'
const controls = () =>
  Array.from(dialog().querySelectorAll<HTMLElement>(CONTROLS))
const queryControl = (name: string) =>
  controls().find((element) => nameOf(element) === name)
const control = (name: string) => {
  const found = queryControl(name)
  if (!found) {
    throw new Error(
      `no control named "${name}" in: ${controls().map(nameOf).join(" | ")}`,
    )
  }
  return found
}

const queryButton = (name: string, root: ParentNode = dialog()) =>
  Array.from(root.querySelectorAll<HTMLElement>("button, a")).find(
    (element) =>
      (element.getAttribute("aria-label") ?? element.textContent)?.trim() ===
      name,
  )
const button = (name: string, root: ParentNode = dialog()) => {
  const found = queryButton(name, root)
  if (!found) {
    throw new Error(`no button named "${name}"`)
  }
  return found
}
const isDisabled = (element: HTMLElement) =>
  element.hasAttribute("disabled") ||
  element.getAttribute("aria-disabled") === "true"

const press = async (element: HTMLElement) => {
  await act(async () => {
    element.click()
    await Promise.resolve()
  })
  await settle()
}

const type = async (name: string, value: string) => {
  const element = control(name)
  if (element instanceof HTMLInputElement) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(element, value)
      element.dispatchEvent(new Event("input", { bubbles: true }))
      await Promise.resolve()
    })
    await settle()
    return
  }
  await typeInto(element, value)
}

/** The option rows of an opened select or combobox, wherever they portal to. */
const options = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
const openChoices = async (name: string) => {
  await act(async () => {
    const element = control(name)
    element.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
    )
    element.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0 }),
    )
    element.click()
    await Promise.resolve()
  })
  await settle()
}
const choose = async (name: string, option: string) => {
  await openChoices(name)
  const row = options().find(
    (element) => element.textContent?.trim() === option,
  )
  if (!row) {
    throw new Error(
      `no option "${option}" in: ${options()
        .map((element) => element.textContent)
        .join(" | ")}`,
    )
  }
  await act(async () => {
    row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))
    row.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    row.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }))
    row.click()
    await Promise.resolve()
  })
  await settle()
}

const openDialog = async (
  step: LeadConnectorStepSchema,
  {
    canTestWithContact = true,
    locale = "en",
  }: { canTestWithContact?: boolean; locale?: "en" | "de" } = {},
) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  ui.render(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "de" ? (german as never) : messages}
      timeZone="UTC"
    >
      <QueryClientProvider client={client}>
        <StepStoreProvider initialState={{ canTestWithContact }}>
          <Host step={step} />
        </StepStoreProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>,
  )
  await settle()
  await press(
    button(locale === "de" ? german.actions.edit : "Edit", ui.container),
  )
}
const reopen = () => press(button("Edit", ui.container))
const save = () => press(button("Save"))

const answer = (result: Record<string, unknown>) => ({
  data: {
    status: "success",
    statusCode: 200,
    durationMs: 340,
    nothingFound: false,
    ...result,
  },
})

const deferred = <T,>() => {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const search = () =>
  makeStep({ action: "searchContacts", fields: { query: "jane", limit: "1" } })
const upsert = () =>
  makeStep({ action: "upsertContact", fields: { email: "a@b.co" } })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getStatus.mockResolvedValue(CONNECTED)
  mocks.listContacts.mockResolvedValue({
    data: [
      { id: "77", fullName: "Jane Doe", contactInboxes: [] },
      { id: "78", fullName: "Bo Lee", contactInboxes: [] },
    ],
  })
  mocks.testRequest.mockResolvedValue(answer({ body: { contacts: [] } }))
  ui = mount()
})
afterEach(() => {
  ui.unmount()
  document.body.innerHTML = ""
})

describe("action and fields", () => {
  test.each(
    leadConnectorActions.options,
  )("%s shows exactly its fields, with the required ones marked", async (action) => {
    const { fields, required, effect } = LEAD_CONNECTOR_ACTION_SPECS[action]
    await openDialog(makeStep({ action, fields: {} }))

    expect(control(ACTION).textContent).toContain(actionLabels[action])
    const shown = controls()
      .map(nameOf)
      .filter((name) => Object.values(FIELD_LABELS).includes(name))
    expect(shown.sort()).toEqual(fields.map((key) => FIELD_LABELS[key]).sort())
    const marked = fields.filter(
      (key) =>
        control(FIELD_LABELS[key]).getAttribute("aria-required") === "true",
    )
    expect(marked.sort()).toEqual([...required].sort())
    expect(Boolean(queryControl("Keys to remove"))).toBe(effect === "read")
  })

  test("groups the actions", async () => {
    await openDialog(search())
    await openChoices(ACTION)

    const groups = Array.from(
      document.querySelectorAll('[data-slot="select-label"]'),
    ).map((label) => label.textContent)
    expect(groups).toEqual(["Contacts", "Opportunities"])
    expect(options().map((option) => option.textContent?.trim())).toEqual(
      Object.values(actionLabels),
    )
  })

  test("switching keeps shared values and mappings, and drops the rest on save", async () => {
    const mapping = [{ jsonPath: "contact.id", outputFieldId: "501" }]
    await openDialog(
      makeStep(
        {
          action: "upsertContact",
          fields: { email: "a@b.co", city: "Hue", name: "Jane" },
        },
        { mapping },
      ),
    )

    await choose(ACTION, actionLabels.createOpportunity)
    expect(control("Name").textContent).toBe("Jane")
    await type("Pipeline ID", "p1")
    await choose("Status", "Won")
    await save()

    expect(saved()).toEqual({
      request: {
        action: "createOpportunity",
        fields: { name: "Jane", crmPipelineId: "p1", status: "won" },
      },
      keysToRemove: undefined,
      mapping,
    })
  })

  test("switching back before saving restores the values", async () => {
    await openDialog(
      makeStep({
        action: "upsertContact",
        fields: { email: "a@b.co", city: "Hue" },
      }),
    )

    await choose(ACTION, actionLabels.getPipelines)
    expect(queryControl("City")).toBeUndefined()
    await choose(ACTION, actionLabels.upsertContact)
    expect(control("City").textContent).toBe("Hue")
    await save()

    expect(saved().request.fields).toEqual({ email: "a@b.co", city: "Hue" })
  })

  test("keys to remove do not follow a switch to a write action", async () => {
    await openDialog(
      makeStep(
        { action: "getContact", fields: { crmContactId: "c1" } },
        { keysToRemove: "traceId" },
      ),
    )
    expect((control("Keys to remove") as HTMLInputElement).value).toBe(
      "traceId",
    )

    await choose(ACTION, actionLabels.deleteContact)
    await save()

    expect(saved().request.action).toBe("deleteContact")
    expect(saved().keysToRemove).toBeUndefined()
  })

  test("Cancel changes nothing, and reopening shows the saved step", async () => {
    const step = upsert()
    await openDialog(step)
    await type("Email", "changed@b.co")
    await press(button("Cancel"))

    expect(parent.getValues("steps.0")).toEqual(step)
    await reopen()
    expect(control("Email").textContent).toBe("a@b.co")
  })

  test("saving keeps the step's id and outputs", async () => {
    const step = upsert()
    await openDialog(step)
    await type("City", "Hue")
    await save()

    const { id, stepType, states } = parent.getValues("steps.0")
    expect({ id, stepType, states }).toEqual({
      id: step.id,
      stepType: step.stepType,
      states: step.states,
    })
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull()
  })

  test("saves text as typed", async () => {
    await openDialog(upsert())
    const json = '[{"id":"x_1","fieldValue":"**{{email}}**"}]'
    await type("Custom Fields", json)
    await save()

    expect(saved().request.fields.customFields).toBe(json)
  })

  test("the variable picker inserts a variable", async () => {
    await openDialog(makeStep({ action: "getContact", fields: {} }))
    await press(
      dialog().querySelector(
        '[aria-label="Add Variable: Contact ID"]',
      ) as HTMLElement,
    )
    await press(button("Email", document))
    await save()

    expect(saved().request.fields.crmContactId).toBe("{{email}}")
  })

  test("explains tags, custom fields and keys to remove", async () => {
    await openDialog(upsert())
    expect(dialog().textContent).toContain(text.help.tags)
    expect(dialog().textContent).toContain('"fieldValue"')

    await choose(ACTION, actionLabels.getContact)
    expect(dialog().textContent).toContain(text.help.keysToRemove)
  })
})

describe("errors", () => {
  const errorOf = (name: string) => {
    const element = control(name)
    expect(element.getAttribute("aria-invalid")).toBe("true")
    const ids = element.getAttribute("aria-describedby")?.split(" ") ?? []
    return ids
      .map((id) => document.getElementById(id))
      .find((node) => node?.getAttribute("data-slot") === "form-message")
      ?.textContent
  }

  test("a missing required field is named at the field and stops the save", async () => {
    const step = makeStep({ action: "getContact", fields: {} })
    await openDialog(step)
    await save()

    expect(errorOf("Contact ID")).toBe("This field is required.")
    expect(document.activeElement).toBe(control("Contact ID"))
    expect(parent.getValues("steps.0")).toEqual(step)
  })

  test("email or phone: either one clears both errors", async () => {
    await openDialog(makeStep({ action: "upsertContact", fields: {} }))
    await save()
    expect(errorOf("Email")).toBe(text.help.emailOrPhone)
    expect(errorOf("Phone")).toBe(text.help.emailOrPhone)

    await type("Phone", "+8490")
    expect(control("Email").getAttribute("aria-invalid")).toBe("false")
    expect(control("Phone").getAttribute("aria-invalid")).toBe("false")
  })

  test("limit and monetary value explain what they accept", async () => {
    await openDialog(search())
    await type("Limit", "500")
    expect(errorOf("Limit")).toBe(
      "Enter a whole number from 1 to 100, or a variable.",
    )

    await choose(ACTION, actionLabels.updateOpportunity)
    await type("Monetary value", "lots")
    expect(errorOf("Monetary value")).toBe(text.errors.monetaryValue)
  })

  test("a test with a missing field shows the error and sends nothing", async () => {
    await openDialog(makeStep({ action: "getContact", fields: {} }))
    await press(button(TEST_REQUEST))

    expect(errorOf("Contact ID")).toBe("This field is required.")
    expect(mocks.testRequest).not.toHaveBeenCalled()
  })
})

describe("status", () => {
  test("All is offered only when searching, and is not carried to other actions", async () => {
    await openDialog(
      makeStep({
        action: "searchOpportunities",
        fields: { status: "all", limit: "1" },
      }),
    )
    expect(control("Status").textContent).toContain("All")

    await choose(ACTION, actionLabels.updateOpportunityStatus)
    await openChoices("Status")
    expect(options().map((option) => option.textContent?.trim())).not.toContain(
      "All",
    )
    await press(control("Status"))
    await type("Opportunity ID", "o1")
    await save()
    expect(control("Status").getAttribute("aria-invalid")).toBe("true")
  })

  test("accepts a variable, and refuses other text", async () => {
    await openDialog(
      makeStep({
        action: "updateOpportunityStatus",
        fields: { crmOpportunityId: "o1", status: "open" },
      }),
    )
    await choose("Status", text.statuses.variable)
    const input = () =>
      controls().find(
        (element) =>
          element.getAttribute("role") === "textbox" &&
          nameOf(element) === "Status",
      ) as HTMLElement
    await typeInto(input(), "maybe")
    await save()
    expect(input().getAttribute("aria-invalid")).toBe("true")
    expect(dialog().textContent).toContain(text.errors.status)

    await typeInto(input(), "{{deal_status}}")
    await save()
    expect(saved().request.fields.status).toBe("{{deal_status}}")

    await reopen()
    expect(input().textContent).toBe("{{deal_status}}")
  })
})

describe("test request", () => {
  test("a read runs at once with the unsaved values and shows the answer", async () => {
    mocks.testRequest.mockResolvedValue(
      answer({ body: { total: 3, note: "<b>hi</b>" } }),
    )
    await openDialog(search())
    await type("Query", "john")
    await type("Keys to remove", "traceId")
    await press(button(TEST_REQUEST))

    expect(confirmation()).toBeNull()
    expect(mocks.testRequest).toHaveBeenCalledExactlyOnceWith("1", {
      request: {
        action: "searchContacts",
        fields: { query: "john", limit: "1" },
      },
      keysToRemove: "traceId",
    })
    const announced = dialog().querySelector('[role="status"]')?.textContent
    expect(announced).toContain("Success")
    expect(announced).toContain("200")
    expect(announced).toContain("340ms")
    expect(dialog().textContent).toContain("<b>hi</b>")
    expect(dialog().querySelector("b")).toBeNull()
    expect(parent.getValues("steps.0.request.fields.query")).toBe("jane")
  })

  test("a write asks first, naming the action", async () => {
    await openDialog(upsert())
    await press(button(TEST_REQUEST))

    expect(confirmation()?.getAttribute("role")).toBe("alertdialog")
    expect(confirmation()?.textContent).toContain('"Upsert contact"')
    expect(confirmation()?.textContent).toContain("Acme CRM")
    await press(button("Cancel", confirmation() as HTMLElement))
    expect(mocks.testRequest).not.toHaveBeenCalled()

    await press(button(TEST_REQUEST))
    await press(button("Upsert contact", confirmation() as HTMLElement))
    expect(mocks.testRequest).toHaveBeenCalledExactlyOnceWith("1", {
      request: { action: "upsertContact", fields: { email: "a@b.co" } },
    })
    expect(confirmation()).toBeNull()
  })

  test("Escape closes the confirmation without sending", async () => {
    await openDialog(upsert())
    await press(button(TEST_REQUEST))
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      )
      await Promise.resolve()
    })
    await settle()

    expect(confirmation()).toBeNull()
    expect(dialog()).not.toBeNull()
    expect(mocks.testRequest).not.toHaveBeenCalled()
  })

  test("deletes show the stronger warning", async () => {
    await openDialog(
      makeStep({ action: "deleteContact", fields: { crmContactId: "c1" } }),
    )
    await press(button(TEST_REQUEST))
    expect(confirmation()?.textContent).toContain("can't be undone from here")
    expect(confirmation()?.textContent).toContain("opportunities")
    await press(button("Cancel", confirmation() as HTMLElement))

    await choose(ACTION, actionLabels.deleteOpportunity)
    await type("Opportunity ID", "o1")
    await press(button(TEST_REQUEST))
    expect(confirmation()?.textContent).toContain(
      "This deletes the opportunity from Acme CRM",
    )
    expect(confirmation()?.textContent).not.toContain(
      "This changes real data in Acme CRM",
    )
  })

  test("variables ask for a contact, then use the one picked", async () => {
    await openDialog(
      makeStep({
        action: "getContact",
        fields: { crmContactId: "{{crm_id}}" },
      }),
    )
    await press(button(TEST_REQUEST))
    expect(dialog().textContent).toContain(
      messages.leadConnector.testErrors.contactRequired,
    )
    expect(mocks.testRequest).not.toHaveBeenCalled()

    await press(button(text.chooseContact))
    await press(
      options().find((option) =>
        option.textContent?.includes("Jane Doe"),
      ) as HTMLElement,
    )
    expect(dialog().textContent).not.toContain(
      messages.leadConnector.testErrors.contactRequired,
    )
    await press(button(TEST_REQUEST))
    expect(mocks.testRequest.mock.calls[0]?.[1]).toMatchObject({
      contactId: "77",
    })
  })

  test("choosing or clearing the contact returns the focus to the picker's button", async () => {
    await openDialog(
      makeStep({
        action: "getContact",
        fields: { crmContactId: "{{crm_id}}" },
      }),
    )
    await press(button(text.chooseContact))
    await press(
      options().find((option) =>
        option.textContent?.includes("Jane Doe"),
      ) as HTMLElement,
    )
    expect(document.activeElement).toBe(button(text.changeContact))

    await press(button(messages.actions.clear))
    expect(document.activeElement).toBe(button(text.chooseContact))
  })

  test("without sight of email and phone there is no picker, only typed values", async () => {
    await openDialog(
      makeStep({
        action: "getContact",
        fields: { crmContactId: "{{crm_id}}" },
      }),
      { canTestWithContact: false },
    )
    expect(queryButton(text.chooseContact)).toBeUndefined()
    expect(mocks.listContacts).not.toHaveBeenCalled()
    expect(dialog().textContent).toContain(text.typedValuesOnly)
    await press(button(TEST_REQUEST))
    expect(mocks.testRequest).not.toHaveBeenCalled()

    await type("Contact ID", "c1")
    expect(dialog().textContent).not.toContain(text.typedValuesOnly)
    await press(button(TEST_REQUEST))
    expect(mocks.testRequest).toHaveBeenCalledOnce()
  })

  test("a failure shows the CRM's status and message, whatever the status code", async () => {
    mocks.testRequest.mockResolvedValue(
      answer({
        status: "failed",
        statusCode: 200,
        errorMessage: "Unreadable <i>answer</i>",
      }),
    )
    await openDialog(search())
    await press(button(TEST_REQUEST))

    const announced = dialog().querySelector('[role="status"]')?.textContent
    expect(announced).toContain("Failed")
    expect(announced).not.toContain("Success")
    expect(announced).toContain("Unreadable <i>answer</i>")
    expect(dialog().querySelector("i")).toBeNull()
    expect(dialog().textContent).toContain(text.noJson)
  })

  test.each<[LeadConnectorErrorDetails, string]>([
    [{ code: "notConnected" }, "Das CRM ist nicht verbunden."],
    [
      { code: "httpError", httpStatus: 1404 },
      "Das CRM hat einen Fehler zurückgegeben (HTTP 1404).",
    ],
    [
      { code: "fieldRequired", fields: ["crmPipelineId"] },
      "Dieses Pflichtfeld war leer: Pipeline-ID.",
    ],
    [
      { code: "oneFieldRequired", fields: ["email", "phone"] },
      "Füllen Sie mindestens eines dieser Felder aus: E-Mail oder Telefon.",
    ],
    [
      { code: "limitInvalid", fields: ["limit"], min: 1, max: 100 },
      "Limit: Verwenden Sie eine ganze Zahl von 1 bis 100.",
    ],
    [
      { code: "statusInvalid", fields: ["status"], allowed: ["open", "won"] },
      "Status: Verwenden Sie einen dieser Werte: open, won.",
    ],
  ])("our own message is translated: %o", async (errorDetails, message) => {
    mocks.testRequest.mockResolvedValue(
      answer({
        status: "failed",
        errorMessage: "The English text",
        errorDetails,
      }),
    )
    await openDialog(search(), { locale: "de" })
    await press(button(germanText.testRequest))

    expect(dialog().textContent).toContain(message)
    expect(dialog().textContent).not.toContain("The English text")
  })

  test("the CRM's own message to an unclear write is followed by our translated hint", async () => {
    mocks.testRequest.mockResolvedValue(
      answer({
        status: "failed",
        statusCode: 503,
        errorMessage: "Try <b>later</b>; the change may have been saved",
        errorDetails: { code: "crmErrorWrite" },
      }),
    )
    await openDialog(search(), { locale: "de" })
    await press(button(germanText.testRequest))

    const shown = dialog().textContent
    expect(shown).toContain(
      "Try <b>later</b>\nDie Änderung wurde möglicherweise gespeichert.",
    )
    expect(shown).not.toContain("the change may have been saved")
  })

  test("the CRM's own message, or a code we do not know, is shown as received", async () => {
    for (const errorDetails of [undefined, { code: "addedLater" }]) {
      mocks.testRequest.mockResolvedValue(
        answer({ status: "failed", errorMessage: "As received", errorDetails }),
      )
      await openDialog(search(), { locale: "de" })
      await press(button(germanText.testRequest))
      expect(dialog().textContent).toContain("As received")
      await press(button("Abbrechen"))
    }
  })

  test("every code has a message", () => {
    expect(Object.keys(text.failures).sort()).toEqual(
      [...leadConnectorErrorCodes.options].sort(),
    )
  })

  test("saved without its tags is told apart from a plain failure", async () => {
    mocks.testRequest.mockResolvedValue(
      answer({
        status: "failed",
        partial: "tagsNotAdded",
        errorMessage: "Tag limit",
        body: { contact: { id: "c1" } },
      }),
    )
    await openDialog(upsert())
    await press(button(TEST_REQUEST))
    await press(button("Upsert contact", confirmation() as HTMLElement))

    expect(dialog().textContent).toContain(text.result.tagsNotAdded)
    expect(dialog().textContent).toContain("Tag limit")
  })

  test("nothing found, without a call, shows no status code", async () => {
    mocks.testRequest.mockResolvedValue(
      answer({
        status: "nothingFound",
        nothingFound: true,
        statusCode: null,
        durationMs: 0,
      }),
    )
    await openDialog(search())
    await press(button(TEST_REQUEST))

    const announced = dialog().querySelector('[role="status"]')?.textContent
    expect(announced).toContain(text.result.nothingFound)
    expect(announced).not.toContain("Status Code")
    expect(announced).not.toContain("0ms")
  })

  test("a refusal and a broken call are shown in the panel", async () => {
    mocks.testRequest.mockResolvedValueOnce({
      serverError: "Contact not found.",
    })
    await openDialog(search())
    await press(button(TEST_REQUEST))
    expect(dialog().querySelector('[role="status"]')?.textContent).toContain(
      "Contact not found.",
    )

    mocks.testRequest.mockRejectedValueOnce(new Error("network secret"))
    await press(button(TEST_REQUEST))
    expect(dialog().textContent).toContain(text.testFailed)
    expect(dialog().textContent).not.toContain("network secret")
  })

  test("switching the action clears the shown response", async () => {
    mocks.testRequest.mockResolvedValue(answer({ body: { marker: 1 } }))
    await openDialog(search())
    await press(button(TEST_REQUEST))
    expect(dialog().textContent).toContain("marker")

    await choose(ACTION, actionLabels.getPipelines)
    expect(dialog().textContent).not.toContain("marker")
    await choose(ACTION, actionLabels.searchContacts)
    expect(dialog().textContent).not.toContain("marker")
  })

  test.each<[string, () => Promise<void>]>([
    ["action", () => choose(ACTION, actionLabels.getPipelines)],
    ["a field", () => type("Query", "other")],
    ["the keys to remove", () => type("Keys to remove", "id")],
    [
      "the contact",
      async () => {
        await press(button(text.chooseContact))
        await press(options()[0] as HTMLElement)
      },
    ],
  ])("a late answer is ignored after changing %s", async (_what, change) => {
    const late = deferred<unknown>()
    mocks.testRequest.mockReturnValueOnce(late.promise)
    await openDialog(search())
    await press(button(TEST_REQUEST))
    await change()

    // Still running: no second request can start.
    expect(isDisabled(button(TEST_REQUEST))).toBe(true)
    await press(button(TEST_REQUEST))
    expect(mocks.testRequest).toHaveBeenCalledOnce()

    late.resolve(answer({ body: { marker: 1 } }))
    await settle()
    expect(dialog().textContent).not.toContain("marker")
    expect(isDisabled(button(TEST_REQUEST))).toBe(false)
  })

  test("a confirmed write sends what was checked when it was asked for", async () => {
    await openDialog(
      makeStep({
        action: "upsertContact",
        fields: { email: "{{email}}", city: "Hue" },
      }),
    )
    const pick = async (name: string, opener: string) => {
      await press(button(opener))
      await press(
        options().find((option) =>
          option.textContent?.includes(name),
        ) as HTMLElement,
      )
    }
    await pick("Jane Doe", text.chooseContact)
    await press(button(TEST_REQUEST))
    await type("City", "Paris")
    await pick("Bo Lee", text.changeContact)
    await press(button("Upsert contact", confirmation() as HTMLElement))

    expect(mocks.testRequest).toHaveBeenCalledExactlyOnceWith("1", {
      request: {
        action: "upsertContact",
        fields: { email: "{{email}}", city: "Hue" },
      },
      contactId: "77",
    })
    expect(dialog().textContent).toContain(earlier("succeeded"))
  })

  test("the confirmation keeps naming the action it was opened for", async () => {
    await openDialog(upsert())
    await press(button(TEST_REQUEST))
    await choose(ACTION, actionLabels.deleteContact)

    expect(confirmation()?.textContent).toContain('"Upsert contact"')
    await press(button("Upsert contact", confirmation() as HTMLElement))
    expect(mocks.testRequest.mock.calls[0]?.[1]).toMatchObject({
      request: { action: "upsertContact" },
    })
  })

  const earlier = (
    outcome: keyof typeof text.earlierTest,
    action = "Upsert contact",
  ) => text.earlierTest[outcome].replace("{action}", action)
  const announced = () =>
    dialog().querySelector('[role="status"]')?.textContent ?? ""

  /** Starts a write test and leaves it running. */
  const startWrite = async () => {
    const late = deferred<unknown>()
    mocks.testRequest.mockReturnValueOnce(late.promise)
    await openDialog(upsert())
    await press(button(TEST_REQUEST))
    await press(button("Upsert contact", confirmation() as HTMLElement))
    return late
  }

  test.each<[keyof typeof text.earlierTest, unknown]>([
    ["succeeded", answer({ body: { marker: 1 } })],
    ["failed", answer({ status: "failed", body: { marker: 1 } })],
    ["failed", { serverError: "marker" }],
  ])("a late write is only reported as %s", async (outcome, response) => {
    const late = await startWrite()
    await choose(ACTION, actionLabels.getPipelines)
    late.resolve(response)
    await settle()

    expect(announced()).toContain(earlier(outcome))
    expect(dialog().textContent).not.toContain("marker")

    // Gone once the next test starts.
    await press(button(TEST_REQUEST))
    expect(mocks.testRequest).toHaveBeenCalledTimes(2)
    expect(announced()).not.toContain(earlier(outcome))
  })

  test("a write that ends after closing is reported on reopening", async () => {
    const whileClosed = await startWrite()
    await press(button("Cancel"))
    whileClosed.resolve(answer({}))
    await settle()
    await reopen()
    expect(announced()).toContain(earlier("succeeded"))
  })

  test("a write that ends after reopening is reported there", async () => {
    const afterReopening = await startWrite()
    await press(button("Cancel"))
    await reopen()
    expect(announced()).not.toContain(earlier("succeeded"))
    afterReopening.resolve(answer({}))
    await settle()
    expect(announced()).toContain(earlier("succeeded"))
  })

  test("a late read stays silent", async () => {
    const late = deferred<unknown>()
    mocks.testRequest.mockReturnValueOnce(late.promise)
    await openDialog(search())
    await press(button(TEST_REQUEST))
    await type("Query", "other")
    late.resolve(answer({ body: { marker: 1 } }))
    await settle()

    expect(announced()).toBe("")
  })

  test("a late answer counts when the values are the sent ones again", async () => {
    const late = deferred<unknown>()
    mocks.testRequest.mockReturnValueOnce(late.promise)
    await openDialog(search())
    await press(button(TEST_REQUEST))
    await type("Query", "other")
    await type("Query", "jane")
    late.resolve(answer({ body: { marker: 1 } }))
    await settle()

    expect(dialog().textContent).toContain("marker")
  })

  test("an answer after closing is ignored, and blocks a second test until then", async () => {
    const late = deferred<unknown>()
    mocks.testRequest.mockReturnValueOnce(late.promise)
    await openDialog(search())
    await press(button(TEST_REQUEST))
    await press(button("Cancel"))
    await reopen()
    expect(isDisabled(button(TEST_REQUEST))).toBe(true)

    late.resolve(answer({ body: { marker: 1 } }))
    await settle()
    expect(dialog().textContent).not.toContain("marker")
    expect(isDisabled(button(TEST_REQUEST))).toBe(false)
  })

  test("a huge response is cut short on screen, and says so", async () => {
    const rows = Array.from({ length: 5000 }, (_, id) => ({ id }))
    mocks.testRequest.mockResolvedValue(
      answer({ body: { blob: "x".repeat(2_000_000), rows } }),
    )
    await openDialog(search())
    await press(button(TEST_REQUEST))
    expect(dialog().textContent).toContain(text.shortened)
    expect(dialog().textContent?.length).toBeLessThan(20_000)

    const row = button("rows").parentElement as HTMLElement
    await press(button("Expand", row))
    await press(button("Show 100 more"))
    expect(dialog().querySelectorAll('[aria-label="Expand"]').length).toBe(200)
  })
})

describe("connection", () => {
  test.each([
    ["none", text.notConnected],
    ["needsReauth", text.needsReconnect],
  ] as const)("%s: says so, links to the settings row, and still saves", async (connection, message) => {
    mocks.getStatus.mockResolvedValue({ ...CONNECTED, connection })
    await openDialog(upsert())

    expect(dialog().textContent).toContain(
      message.replace("{name}", "Acme CRM"),
    )
    expect(button(text.openSettings).getAttribute("href")).toBe(
      "/space/1/settings/integrations/crm",
    )
    expect(isDisabled(button(TEST_REQUEST))).toBe(true)
    await press(button(TEST_REQUEST))
    expect(confirmation()).toBeNull()

    await type("City", "Hue")
    await save()
    expect(saved().request.fields.city).toBe("Hue")
  })

  test("an unknown status claims nothing and leaves the check to the server", async () => {
    mocks.getStatus.mockRejectedValue(new Error("down"))
    await openDialog(search())

    expect(queryButton(text.openSettings)).toBeUndefined()
    expect(dialog().textContent).toContain("CRM")
    expect(dialog().textContent).not.toContain("LeadConnector")
    expect(isDisabled(button(TEST_REQUEST))).toBe(false)
  })

  test("the custom name is plain text", async () => {
    const name = "<b>{name}</b>'s"
    mocks.getStatus.mockResolvedValue({ ...CONNECTED, name })
    await openDialog(upsert())
    await press(button(TEST_REQUEST))

    expect(dialog().textContent).toContain(name)
    expect(confirmation()?.textContent).toContain(name)
    expect(document.querySelector("b")).toBeNull()
  })
})

describe("mapping", () => {
  const PATH = "JSON path"
  const runWith = async (body: unknown, step = search()) => {
    mocks.testRequest.mockResolvedValue(answer({ body }))
    await openDialog(step)
    await press(button(TEST_REQUEST))
  }
  const pathValue = () => (control(PATH) as HTMLInputElement).value
  const checkResult = () =>
    dialog().querySelector("[data-check-result]")?.textContent

  test("clicking a value fills in its path, and Check shows the value", async () => {
    await runWith({ contact: { id: "ocQH", tags: ["vip"] } })
    await press(
      button("Expand", button("contact").parentElement as HTMLElement),
    )
    await press(button('id: "ocQH"'))

    expect(pathValue()).toBe("contact.id")
    await press(button(text.mapping.check))
    expect(checkResult()).toBe("ocQH")
  })

  test("every picked path reads back the picked value", async () => {
    const body = {
      "a.b": "dot",
      "two words": "space",
      $: "dollar",
      "": "blank",
      'q"[0]': "quote",
      " edge ": "edges",
      "007": "digits",
    }
    await runWith(body)
    for (const [key, value] of Object.entries(body)) {
      await press(button(`${key}: "${value}"`.trim()))
      expect(readJsonPath(body, pathValue())).toBe(value)
    }
  })

  test("Check accepts a leading $. and says when nothing is there", async () => {
    await runWith({ contacts: [{ email: null, tags: ["a"] }] })
    await type(PATH, "$.contacts.0.tags")
    await press(button(text.mapping.check))
    expect(checkResult()).toBe('["a"]')

    // A saved value would fall back for null as well.
    for (const path of ["contacts.0.email", "contacts.3"]) {
      await type(PATH, path)
      expect(checkResult()).toBe("")
      await press(button(text.mapping.check))
      expect(checkResult()).toBe(text.mapping.nothingFound)
    }
  })

  test("Check before a test asks for one", async () => {
    await openDialog(search())
    await type(PATH, "contact.id")
    await press(button(text.mapping.check))
    expect(checkResult()).toBe(text.mapping.runTestFirst)
  })

  test("Add appends a row with a fallback, and saving stores it", async () => {
    await openDialog(search())
    await type(PATH, "$.contact.id")
    await choose(text.mapping.saveTo, "CRM contact ID")
    await press(button("Add"))

    expect(pathValue()).toBe("")
    await type(`${text.mapping.fallback} 1`, "{{user_id}}")
    await save()
    expect(saved().mapping).toEqual([
      {
        jsonPath: "$.contact.id",
        outputFieldId: "501",
        fallback: "{{user_id}}",
      },
    ])
  })

  test("Add refuses an invalid path, a missing field and an over-long path", async () => {
    await openDialog(search())
    const pathError = () =>
      document.getElementById(
        control(PATH).getAttribute("aria-describedby")?.split(" ").at(-1) ?? "",
      )?.textContent

    await press(button("Add"))
    expect(pathError()).toBe("This field is required.")
    expect(dialog().textContent?.split("This field is required.").length).toBe(
      3,
    )

    await type(PATH, "contact[")
    await press(button("Add"))
    expect(pathError()).toBe(text.errors.path)

    await type(PATH, "a".repeat(LEAD_CONNECTOR_JSON_PATH_MAX + 1))
    await press(button("Add"))
    expect(pathError()).toBe("Use 200 characters or fewer.")
    expect(queryControl(`${PATH} 1`)).toBeUndefined()
  })

  const REQUIRED = "This field is required."
  const isOpen = () =>
    document.querySelector('[data-slot="dialog-content"]') !== null
  const oneRow = () =>
    makeStep(search().request, {
      mapping: [{ jsonPath: "contact.id", outputFieldId: "501" }],
    })

  test("Save adds a picked path and its field that were not added", async () => {
    await runWith({ total: 2 }, oneRow())
    await press(button("total: 2"))
    await choose(text.mapping.saveTo, "CRM stage")
    await save()

    expect(isOpen()).toBe(false)
    expect(saved().mapping).toEqual([
      { jsonPath: "contact.id", outputFieldId: "501" },
      { jsonPath: "total", outputFieldId: "502" },
    ])
    await reopen()
    expect(pathValue()).toBe("")
    await save()
    expect(saved().mapping).toHaveLength(2)
  })

  test("a picked path without a field stops the save, at the field", async () => {
    const step = search()
    await runWith({ total: 2 }, step)
    await press(button("total: 2"))
    await save()

    expect(isOpen()).toBe(true)
    expect(parent.getValues("steps.0")).toEqual(step)
    expect(dialog().textContent?.split(REQUIRED)).toHaveLength(2)
    expect(document.activeElement).toBe(control(text.mapping.saveTo))
  })

  test.each([
    ["no path", "", REQUIRED],
    ["an invalid path", "contact[", text.errors.path],
  ])("a field with %s stops the save, at the path", async (_what, path, error) => {
    const step = search()
    await openDialog(step)
    await type(PATH, path)
    await choose(text.mapping.saveTo, "CRM stage")
    await save()

    expect(isOpen()).toBe(true)
    expect(parent.getValues("steps.0")).toEqual(step)
    expect(dialog().textContent).toContain(error)
    expect(document.activeElement).toBe(control(PATH))
  })

  test("an unfinished mapping can be cleared, and then saves nothing", async () => {
    await openDialog(oneRow())
    expect(queryButton("Clear")).toBeUndefined()
    await choose(text.mapping.saveTo, "CRM stage")
    await save()
    await press(button("Clear"))

    expect(dialog().textContent).not.toContain(REQUIRED)
    expect(control(text.mapping.saveTo).textContent).not.toContain("CRM stage")
    expect(document.activeElement).toBe(control(PATH))
    await save()
    expect(isOpen()).toBe(false)
    expect(saved().mapping).toEqual(oneRow().mapping)
  })

  test("Cancel drops an unfinished mapping", async () => {
    const step = search()
    await openDialog(step)
    await type(PATH, "contact.id")
    await choose(text.mapping.saveTo, "CRM stage")
    await press(button("Cancel"))

    expect(parent.getValues("steps.0")).toEqual(step)
    await reopen()
    expect(pathValue()).toBe("")
  })

  test("errors of the action and of the unfinished mapping show together", async () => {
    await openDialog(makeStep({ action: "getContact", fields: {} }))
    await type(PATH, "contact[")
    await choose(text.mapping.saveTo, "CRM stage")
    await save()

    expect(control("Contact ID").getAttribute("aria-invalid")).toBe("true")
    expect(control(PATH).getAttribute("aria-invalid")).toBe("true")
    expect(document.activeElement).toBe(control("Contact ID"))
  })

  test("the unfinished mapping is focused before the rows below it", async () => {
    await openDialog(oneRow())
    await type(`${PATH} 1`, "")
    await save()
    expect(document.activeElement).toBe(control(`${PATH} 1`))

    await type(PATH, "contact[")
    await save()
    expect(document.activeElement).toBe(control(PATH))
  })

  test("a refused save, pressed again, adds the mapping once", async () => {
    await openDialog(makeStep({ action: "getContact", fields: {} }))
    await type(PATH, " $.contact.id ")
    await choose(text.mapping.saveTo, "CRM stage")
    await save()
    await save()
    expect(isOpen()).toBe(true)
    expect(queryControl(`${PATH} 1`)).toBeUndefined()

    await type("Contact ID", "c1")
    await save()
    expect(saved().mapping).toEqual([
      { jsonPath: "$.contact.id", outputFieldId: "502" },
    ])
  })

  test("an over-long fallback and an emptied path stop the save at their input", async () => {
    await openDialog(
      makeStep(search().request, {
        mapping: [{ jsonPath: "contact.id", outputFieldId: "501" }],
      }),
    )
    await type(`${PATH} 1`, "")
    await type(
      `${text.mapping.fallback} 1`,
      "f".repeat(LEAD_CONNECTOR_FALLBACK_MAX + 1),
    )
    await save()

    expect(dialog().textContent).toContain("This field is required.")
    expect(dialog().textContent).toContain("Use 5000 characters or fewer.")
    expect(saved().mapping).toEqual([
      { jsonPath: "contact.id", outputFieldId: "501" },
    ])
  })

  test("removing a row keeps the others' values", async () => {
    const row = (n: number) => ({
      jsonPath: `p${n}`,
      outputFieldId: "501",
      fallback: `f${n}`,
    })
    await openDialog(
      makeStep(search().request, { mapping: [row(1), row(2), row(3)] }),
    )
    await press(button("Remove 1"))
    expect(control(`${text.mapping.fallback} 1`).textContent).toBe("f2")
    await type(`${text.mapping.fallback} 1`, "new")
    await save()

    expect(saved().mapping).toEqual([{ ...row(2), fallback: "new" }, row(3)])
  })

  test("Enter in the path input checks instead of saving", async () => {
    await runWith({ total: 2 })
    await type(PATH, "total")
    await act(async () => {
      control(PATH).dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      )
      await Promise.resolve()
    })
    await settle()
    expect(checkResult()).toBe("2")
    expect(dialog()).not.toBeNull()
  })
})

// Keeps the label table honest: every action's every field is named above.
test("the label table covers every field", () => {
  const keys = new Set(
    (Object.keys(LEAD_CONNECTOR_ACTION_SPECS) as LeadConnectorAction[]).flatMap(
      (action) => LEAD_CONNECTOR_ACTION_SPECS[action].fields,
    ),
  )
  expect(Object.keys(FIELD_LABELS).sort()).toEqual([...keys].sort())
})
