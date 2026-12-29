// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("server-only", () => ({}))

const graph = vi.hoisted(() => ({
  listLeadForms: vi.fn(),
  createLeadForm: vi.fn(),
  createTestLead: vi.fn(),
  listTestLeads: vi.fn(),
  deleteTestLead: vi.fn(),
  archiveLeadForm: vi.fn(),
  getLeadForm: vi.fn(),
}))
vi.mock(
  "@chatbotx.io/integration-messenger/apis/leadgen-forms",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@chatbotx.io/integration-messenger/apis/leadgen-forms")
    >()),
    ...graph,
  }),
)

const business = vi.hoisted(() => ({
  findByIdForWorkspace: vi.fn(),
  findByWorkspaceId: vi.fn(),
  begin: vi.fn(),
  resolve: vi.fn(),
  discard: vi.fn(),
  find: vi.fn(),
  assertSupported: vi.fn(),
  invalidate: vi.fn(),
}))
vi.mock("@chatbotx.io/business", () => ({
  messengerIntegrationService: {
    findByIdForWorkspace: business.findByIdForWorkspace,
    findByWorkspaceId: business.findByWorkspaceId,
  },
}))
vi.mock("@chatbotx.io/business/ads-lead/test-lead-intent", () => ({
  adsLeadTestLeadIntentService: {
    begin: business.begin,
    resolve: business.resolve,
    discard: business.discard,
    find: business.find,
  },
  assertTestLeadsSupported: business.assertSupported,
}))
vi.mock("@chatbotx.io/business/ads-lead/lead-forms-cache", () => ({
  invalidateLeadForms: business.invalidate,
  readCachedLeadForms: ({ fetch }: { fetch: () => Promise<unknown> }) =>
    fetch(),
}))

const { leadForms } = await import("@/features/ads/lib/lead-forms")

const page = {
  id: "int-1",
  pageId: "page-1",
  name: "My Page",
  workspaceId: "ws-1",
  auth: { tokens: { accessToken: "token" }, metadata: { version: "v23.0" } },
}
const ref = { workspaceId: "ws-1", integrationId: "int-1" }
const graphRefusal = (message: string, code = 100) =>
  Object.assign(new Error(message), { code, httpStatusCode: 400 })
const noAnswer = () =>
  Object.assign(new Error("timeout"), {
    code: "messengerError",
    httpStatusCode: 400,
  })

const formInput = {
  integrationId: "int-1",
  name: "Spring",
  questions: [{ type: "FULL_NAME" as const }, { type: "EMAIL" as const }],
  privacyPolicy: { url: "https://example.test/p", linkText: "Privacy" },
}

beforeEach(() => {
  vi.clearAllMocks()
  business.findByIdForWorkspace.mockResolvedValue(page)
  business.begin.mockResolvedValue("intent-1")
  graph.listLeadForms.mockResolvedValue([])
  graph.listTestLeads.mockResolvedValue([])
})

describe("creating a form", () => {
  test("is sent once, with numbered question keys, and the Page's list is invalidated", async () => {
    graph.createLeadForm.mockResolvedValue({ id: "1001" })

    await expect(
      leadForms.create({ workspaceId: "ws-1", form: formInput }),
    ).resolves.toEqual({ id: "1001" })

    expect(graph.createLeadForm).toHaveBeenCalledTimes(1)
    expect(graph.createLeadForm.mock.calls[0]?.[2].questions).toEqual([
      { type: "FULL_NAME", key: "question1" },
      { type: "EMAIL", key: "question2" },
    ])
    expect(business.invalidate).toHaveBeenCalled()
  })

  test("is refused while an active form of the same name exists, and an archived one does not count", async () => {
    graph.listLeadForms.mockResolvedValue([
      { id: "a", name: " spring ", status: "ACTIVE" },
    ])
    await expect(
      leadForms.create({ workspaceId: "ws-1", form: formInput }),
    ).rejects.toMatchObject({ code: "adsLeadFormNameExists" })
    expect(graph.createLeadForm).not.toHaveBeenCalled()

    graph.listLeadForms.mockResolvedValue([
      { id: "a", name: "Spring", status: "ARCHIVED" },
    ])
    graph.createLeadForm.mockResolvedValue({ id: "1002" })
    await expect(
      leadForms.create({ workspaceId: "ws-1", form: formInput }),
    ).resolves.toEqual({ id: "1002" })
  })

  test("an answer that never came back is unconfirmed, never retried", async () => {
    graph.createLeadForm.mockRejectedValue(noAnswer())

    await expect(
      leadForms.create({ workspaceId: "ws-1", form: formInput }),
    ).rejects.toMatchObject({ code: "adsLeadFormCreateUnconfirmed" })
    expect(graph.createLeadForm).toHaveBeenCalledTimes(1)
  })

  test("Page terms not accepted carry Meta's link; a permission refusal asks to reconnect", async () => {
    graph.createLeadForm.mockRejectedValueOnce(
      graphRefusal(
        "Accept the lead ads terms of service: https://example.test/tos",
      ),
    )
    await expect(
      leadForms.create({ workspaceId: "ws-1", form: formInput }),
    ).rejects.toMatchObject({
      code: "adsLeadFormsTermsNotAccepted",
      message: expect.stringContaining("https://example.test/tos"),
    })

    graph.createLeadForm.mockRejectedValueOnce(graphRefusal("denied", 200))
    await expect(
      leadForms.create({ workspaceId: "ws-1", form: formInput }),
    ).rejects.toMatchObject({ code: "adsLeadFormsReconnect" })
  })

  test("a Page of another workspace is not found", async () => {
    business.findByIdForWorkspace.mockResolvedValue(undefined)
    await expect(
      leadForms.create({ workspaceId: "ws-1", form: formInput }),
    ).rejects.toMatchObject({ code: "adsLeadFormsPageNotFound" })
    expect(graph.createLeadForm).not.toHaveBeenCalled()
  })
})

describe("the form list", () => {
  test("one Page that cannot be read does not hide the others", async () => {
    business.findByWorkspaceId.mockResolvedValue([
      page,
      { ...page, id: "int-2", pageId: "page-2", name: "Other" },
    ])
    graph.listLeadForms
      .mockResolvedValueOnce([
        { id: "1001", name: "A", status: "ACTIVE", leads_count: 3 },
      ])
      .mockRejectedValueOnce(graphRefusal("denied", 200))

    const { pages } = await leadForms.list({ workspaceId: "ws-1" })

    expect(pages[0]).toMatchObject({
      forms: [{ id: "1001", leadsCount: 3 }],
      error: null,
    })
    expect(pages[1]).toMatchObject({
      forms: [],
      error: { code: "adsLeadFormsReconnect" },
    })
  })
})

describe("test leads", () => {
  test("the intent is written before Meta is asked and tied to the answer", async () => {
    const order: string[] = []
    business.begin.mockImplementation(() => {
      order.push("begin")
      return Promise.resolve("intent-1")
    })
    graph.createTestLead.mockImplementation(() => {
      order.push("create")
      return Promise.resolve({ id: "L1" })
    })

    await expect(
      leadForms.createTestLead({ ...ref, formId: "1001" }),
    ).resolves.toEqual({ leadId: "L1" })

    expect(order).toEqual(["begin", "create"])
    expect(business.resolve).toHaveBeenCalledWith({
      id: "intent-1",
      workspaceId: "ws-1",
      leadgenId: "L1",
    })
  })

  test("an existing test lead is refused before anything is recorded or sent", async () => {
    graph.listTestLeads.mockResolvedValue([{ id: "old" }])

    await expect(
      leadForms.createTestLead({ ...ref, formId: "1001" }),
    ).rejects.toMatchObject({ code: "adsLeadTestLeadExists" })
    expect(business.begin).not.toHaveBeenCalled()
    expect(graph.createTestLead).not.toHaveBeenCalled()
  })

  test("a refusal removes the intent; an unanswered request keeps it", async () => {
    graph.createTestLead.mockRejectedValueOnce(graphRefusal("denied", 200))
    await expect(
      leadForms.createTestLead({ ...ref, formId: "1001" }),
    ).rejects.toMatchObject({ code: "adsLeadFormsReconnect" })
    expect(business.discard).toHaveBeenCalledTimes(1)

    graph.createTestLead.mockRejectedValueOnce(noAnswer())
    await expect(
      leadForms.createTestLead({ ...ref, formId: "1001" }),
    ).rejects.toMatchObject({ code: "adsLeadFormCreateUnconfirmed" })
    expect(business.discard).toHaveBeenCalledTimes(1)
    expect(graph.createTestLead).toHaveBeenCalledTimes(2)
  })

  test("only a test lead of the form can be deleted; a real lead id is refused", async () => {
    business.find.mockResolvedValue(undefined)
    graph.listTestLeads.mockResolvedValue([{ id: "T1" }])
    graph.deleteTestLead.mockResolvedValue({ success: true })

    await expect(
      leadForms.deleteTestLead({ ...ref, formId: "1001", leadId: "REAL" }),
    ).rejects.toMatchObject({ code: "adsLeadTestLeadNotFound" })
    expect(graph.deleteTestLead).not.toHaveBeenCalled()

    await expect(
      leadForms.deleteTestLead({ ...ref, formId: "1001", leadId: "T1" }),
    ).resolves.toEqual({ success: true })
    // A test made elsewhere is remembered before it is deleted.
    expect(business.begin).toHaveBeenCalledTimes(1)
    expect(business.resolve).toHaveBeenCalledWith(
      expect.objectContaining({ leadgenId: "T1" }),
    )
  })

  test("a test lead we made can be deleted even when Meta's list is not readable", async () => {
    business.find.mockResolvedValue({ formKey: "1001" })
    graph.deleteTestLead.mockResolvedValue({ success: true })

    await leadForms.deleteTestLead({ ...ref, formId: "1001", leadId: "T1" })

    expect(graph.listTestLeads).not.toHaveBeenCalled()
    expect(graph.deleteTestLead).toHaveBeenCalledTimes(1)
  })
})
