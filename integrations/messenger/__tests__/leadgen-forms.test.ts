import {
  beforeEach,
  describe,
  expect,
  type MockInstance,
  test,
  vi,
} from "vitest"

vi.mock("../src/lib/http-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/http-client")>()),
  facebookGraphClient: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
}))

// Dynamic imports ensure vi.mock is fully applied before loading these modules.
const forms = await import("../src/apis/leadgen-forms")
const { facebookGraphClient } = await import("../src/lib/http-client")

const mockGet = facebookGraphClient.get as MockInstance
const mockPost = facebookGraphClient.post as MockInstance
const mockDelete = facebookGraphClient.delete as MockInstance

beforeEach(() => {
  mockGet.mockReset()
  mockPost.mockReset()
  mockDelete.mockReset()
})

const newForm: Parameters<typeof forms.createLeadForm>[2] = {
  name: "Spring",
  questions: [
    { type: "FULL_NAME", key: "question1" },
    {
      type: "CUSTOM",
      key: "question2",
      label: "Colour",
      options: ["Red", "Blue"],
    },
  ],
  privacyPolicy: { url: "https://example.test/privacy", linkText: "Privacy" },
  thankYouPage: { title: "Thanks" },
}

describe("lead form calls", () => {
  test("the form list follows the cursor to the end", async () => {
    mockGet
      .mockResolvedValueOnce({
        data: [{ id: "1", name: "A" }],
        paging: { cursors: { after: "c1" }, next: "https://next" },
      })
      .mockResolvedValueOnce({ data: [{ id: "2", name: "B" }] })

    const result = await forms.listLeadForms("page", "token", "v23.0")

    expect(result.map((form) => form.id)).toEqual(["1", "2"])
    expect(mockGet.mock.calls[1]?.[1].searchParams.after).toBe("c1")
    expect(mockGet.mock.calls[0]?.[0]).toBe("v23.0/page/leadgen_forms")
  })

  test("a form create is sent once with retries off, structured values as JSON strings", async () => {
    mockPost.mockResolvedValue({ id: "99" })

    await expect(
      forms.createLeadForm("page", "token", newForm, "v23.0"),
    ).resolves.toEqual({ id: "99" })

    const [endpoint, options] = mockPost.mock.calls[0] as [
      string,
      { retry: number; json: Record<string, string> },
    ]
    expect(endpoint).toBe("v23.0/page/leadgen_forms")
    expect(options.retry).toBe(0)
    expect(JSON.parse(options.json.questions ?? "")).toEqual([
      { type: "FULL_NAME", key: "question1" },
      {
        type: "CUSTOM",
        key: "question2",
        label: "Colour",
        options: [
          { key: "option1", value: "Red" },
          { key: "option2", value: "Blue" },
        ],
      },
    ])
    expect(JSON.parse(options.json.privacy_policy ?? "")).toEqual({
      url: "https://example.test/privacy",
      link_text: "Privacy",
    })
    expect(JSON.parse(options.json.thank_you_page ?? "")).toMatchObject({
      title: "Thanks",
      button_type: "NONE",
    })
  })

  test("a test lead create is sent once with retries off; archive sets ARCHIVED", async () => {
    mockPost.mockResolvedValue({ id: "5" })

    await forms.createTestLead("form", "token", "v23.0")
    await forms.archiveLeadForm("form", "token", "v23.0")

    expect(mockPost.mock.calls[0]?.[0]).toBe("v23.0/form/test_leads")
    expect(mockPost.mock.calls[0]?.[1].retry).toBe(0)
    expect(mockPost.mock.calls[1]?.[0]).toBe("v23.0/form")
    expect(mockPost.mock.calls[1]?.[1].json.status).toBe("ARCHIVED")
  })

  test("a test lead is deleted by its own id", async () => {
    mockDelete.mockResolvedValue({ success: true })

    await forms.deleteTestLead("lead", "token", "v23.0")

    expect(mockDelete.mock.calls[0]?.[0]).toBe("v23.0/lead")
  })
})

describe("classifyLeadFormError", () => {
  const source = (
    overrides: Partial<Parameters<typeof forms.classifyLeadFormError>[0]>,
  ) => ({ httpStatusCode: 400, ...overrides })

  test.each([
    [{ code: 200 }, "permission"],
    [{ code: 190 }, "permission"],
    [{ code: 80_005 }, "rateLimited"],
    [{ code: 4 }, "rateLimited"],
    [{ code: 1, httpStatusCode: 500 }, "transient"],
    [{ code: 100, subCode: 33 }, "notFound"],
    [{ code: 803 }, "notFound"],
    [{ code: 100, message: "Unsupported get request." }, "unsupported"],
    [{ code: 100, message: "Invalid parameter" }, "invalidInput"],
    [{ code: 999, message: "?" }, "unknown"],
  ] as const)("%j is %s", (error, kind) => {
    expect(forms.classifyLeadFormError(source(error)).kind).toBe(kind)
  })

  test("the Page terms are recognised only when Meta's message carries a link, and the link is Meta's", () => {
    const result = forms.classifyLeadFormError(
      source({
        code: 100,
        message:
          "Accept the Lead Ads Terms of Service at https://www.facebook.com/ads/leadgen/tos first",
      }),
    )
    expect(result).toMatchObject({
      kind: "termsNotAccepted",
      link: "https://www.facebook.com/ads/leadgen/tos",
    })
    expect(
      forms.classifyLeadFormError(
        source({ code: 100, message: "terms of service" }),
      ).kind,
    ).toBe("invalidInput")
  })

  test("an existing test lead is recognised from Meta's message", () => {
    expect(
      forms.classifyLeadFormError(
        source({
          code: 100,
          message: "A test lead already exists for this form",
        }),
      ).kind,
    ).toBe("testLeadExists")
  })
})
