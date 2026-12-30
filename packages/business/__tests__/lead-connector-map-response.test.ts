// @vitest-environment node

import type { LeadConnectorMapping } from "@chatbotx.io/flow-config"
import {
  beforeEach,
  describe,
  expect,
  type MockInstance,
  test,
  vi,
} from "vitest"

const mocks = vi.hoisted(() => ({ loggerError: vi.fn() }))

vi.mock("../src/logger", () => ({
  logger: {
    error: mocks.loggerError,
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}))

const { contactCustomFieldService } = await import(
  "../src/contact-custom-field/service"
)
const { leadConnectorActionService } = await import(
  "../src/integration-lead-connector"
)

let setValues: MockInstance<typeof contactCustomFieldService.setValues>

const resolveText = vi.fn(async (text: string) =>
  text.replace("{{name}}", "Ann").replace("{{missing}}", ""),
)

const body = {
  contact: {
    id: "c1",
    score: 0,
    active: false,
    tags: ["a"],
    empty: null,
  },
  contacts: [{ email: "a@b.co" }],
}

const save = (mapping: LeadConnectorMapping[], responseBody: unknown = body) =>
  leadConnectorActionService.saveMapping({
    workspaceId: "ws-1",
    contactId: "contact-1",
    body: responseBody,
    mapping,
    resolveText,
  })

const saved = () =>
  setValues.mock.calls.flatMap(([input]) =>
    input.fields.map((field) => [field.customFieldId, field.value]),
  )

const row = (jsonPath: string, outputFieldId: string, fallback?: string) => ({
  jsonPath,
  outputFieldId,
  fallback,
})

beforeEach(() => {
  setValues = vi
    .spyOn(contactCustomFieldService, "setValues")
    .mockResolvedValue(undefined)
  resolveText.mockClear()
  mocks.loggerError.mockReset()
})

describe("saveMapping", () => {
  test("reads a path with or without the leading $.", async () => {
    await save([
      row("contact.id", "1"),
      row("$.contact.id", "2"),
      row("contacts.0.email", "3"),
    ])

    expect(saved()).toEqual([
      ["1", "c1"],
      ["2", "c1"],
      ["3", "a@b.co"],
    ])
    expect(setValues).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "contact-1",
      fields: [{ customFieldId: "1", value: "c1" }],
    })
  })

  test("saves values that are not text as JSON", async () => {
    await save(
      [
        row("contact.score", "1"),
        row("contact.active", "2"),
        row("contact.tags", "3"),
        row("$", "4"),
      ],
      { contact: { score: 0, active: false, tags: ["a"] } },
    )

    expect(saved().slice(0, 3)).toEqual([
      ["1", "0"],
      ["2", "false"],
      ["3", '["a"]'],
    ])
    expect(saved()[3]?.[1]).toBe(
      '{"contact":{"score":0,"active":false,"tags":["a"]}}',
    )
  })

  test("saves the fallback for a null or missing value", async () => {
    await save([
      row("contact.empty", "1", "none"),
      row("contact.nope", "2", " {{name}} "),
    ])

    expect(saved()).toEqual([
      ["1", "none"],
      ["2", "Ann"],
    ])
  })

  test("leaves the field alone without a usable fallback", async () => {
    await save([
      row("contact.empty", "1"),
      row("contact.nope", "2", "{{missing}}"),
      row("contact.nope", "3", "  "),
    ])

    expect(setValues).not.toHaveBeenCalled()
  })

  test("resolves the fallback only when it is needed", async () => {
    await save([row("contact.id", "1", "{{name}}")])

    expect(resolveText).not.toHaveBeenCalled()
  })

  test("saves fallbacks when there is no body", async () => {
    await save([row("contact.id", "1", "none")], null)

    expect(saved()).toEqual([["1", "none"]])
  })

  test("one failing row does not stop the others, and no value is logged", async () => {
    setValues.mockRejectedValueOnce(new Error("insert failed: c1"))
    resolveText.mockRejectedValueOnce(new Error("c1"))

    await expect(
      save([
        row("contact.id", "1"),
        row("contact.nope", "2", "{{name}}"),
        row("contacts.0.email", "3"),
      ]),
    ).resolves.toBeUndefined()

    expect(setValues).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fields: [{ customFieldId: "3", value: "a@b.co" }],
      }),
    )
    expect(mocks.loggerError).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(mocks.loggerError.mock.calls)).not.toContain("c1")
  })
})
