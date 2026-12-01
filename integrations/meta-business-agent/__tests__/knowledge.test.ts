import { HttpResponse, http } from "msw"
import { describe, expect, test } from "vitest"
import {
  createFaq,
  createSkill,
  deleteBusinessInfo,
  deleteFaq,
  deleteSkill,
  getBusinessInfo,
  listFaqs,
  listSkills,
  putBusinessInfo,
  updateFaq,
  updateSkill,
} from "../src/apis/knowledge"
import { credentials, entityUrl, fixture, useMswServer } from "./support/server"

const server = useMswServer()

describe("business info", () => {
  test("getBusinessInfo parses empty strings and a null contact", async () => {
    server.use(
      http.get(entityUrl("agent_config/business_info"), () =>
        HttpResponse.json(fixture("business-info")),
      ),
    )
    await expect(getBusinessInfo(credentials)).resolves.toMatchObject({
      business_description: "ChatbotX",
      contact_info: null,
    })
  })

  test("putBusinessInfo sends the whole object", async () => {
    let body: unknown
    server.use(
      http.put(entityUrl("agent_config/business_info"), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(fixture("business-info"))
      }),
    )
    const info = { business_description: "ChatbotX", contact_info: null }
    await putBusinessInfo(credentials, info)
    expect(body).toEqual(info)
  })

  test("deleteBusinessInfo resets the object and reads a 204", async () => {
    let called = false
    server.use(
      http.delete(entityUrl("agent_config/business_info"), () => {
        called = true
        return new HttpResponse(null, { status: 204 })
      }),
    )
    await expect(deleteBusinessInfo(credentials)).resolves.toBeUndefined()
    expect(called).toBe(true)
  })

  test("a concurrent write is reported as a conflict", async () => {
    server.use(
      http.put(entityUrl("agent_config/business_info"), () =>
        HttpResponse.json(
          { title: "Conflict", detail: "A concurrent write changed it." },
          { status: 409 },
        ),
      ),
    )
    await expect(putBusinessInfo(credentials, {})).rejects.toMatchObject({
      code: "conflict",
    })
  })
})

describe("faqs", () => {
  test("listFaqs, createFaq and updateFaq use the faq fixture", async () => {
    let created: unknown
    let updatedPath = ""
    server.use(
      http.get(entityUrl("agent_config/faq"), () =>
        HttpResponse.json([fixture("faq")]),
      ),
      http.post(entityUrl("agent_config/faq"), async ({ request }) => {
        created = await request.json()
        return HttpResponse.json(fixture("faq"), { status: 201 })
      }),
      http.put(entityUrl("agent_config/faq/:id"), ({ request }) => {
        updatedPath = new URL(request.url).pathname
        return HttpResponse.json({ ...(fixture("faq") as object), id: "<new>" })
      }),
    )
    expect(await listFaqs(credentials)).toHaveLength(1)
    const input = { question: "Q?", answer: "A." }
    await createFaq(credentials, input)
    expect(created).toEqual(input)
    const updated = await updateFaq(credentials, "faq/1", input)
    expect(updatedPath).toBe("/12345/agent_config/faq/faq%2F1")
    expect(updated.id).toBe("<new>")
  })

  test("deleteFaq resolves on 204 and reports 404 as notFound", async () => {
    server.use(
      http.delete(
        entityUrl("agent_config/faq/ok"),
        () => new HttpResponse(null, { status: 204 }),
      ),
      http.delete(entityUrl("agent_config/faq/gone"), () =>
        HttpResponse.json(fixture("error-faq-not-found"), { status: 404 }),
      ),
    )
    await expect(deleteFaq(credentials, "ok")).resolves.toBeUndefined()
    await expect(deleteFaq(credentials, "gone")).rejects.toMatchObject({
      code: "notFound",
    })
  })
})

describe("skills", () => {
  test("createSkill reads pending_review and a later read reads active", async () => {
    server.use(
      http.post(entityUrl("agent_config/skills"), () =>
        HttpResponse.json(fixture("skill-pending-review"), { status: 201 }),
      ),
      http.get(entityUrl("agent_config/skills"), () =>
        HttpResponse.json([fixture("skill-active")]),
      ),
    )
    const created = await createSkill(credentials, {
      title: "probe-size-help",
      description: "d",
      skill: "s",
    })
    expect(created.status).toBe("pending_review")
    const [listed] = await listSkills(credentials)
    expect(listed?.status).toBe("active")
  })

  test("a bad title is an invalid request", async () => {
    server.use(
      http.post(entityUrl("agent_config/skills"), () =>
        HttpResponse.json(fixture("error-skill-title"), { status: 400 }),
      ),
    )
    await expect(
      createSkill(credentials, { title: "Bad!", description: "d", skill: "s" }),
    ).rejects.toMatchObject({ code: "invalidRequest" })
  })

  test("updateSkill sends only the changed fields; deleteSkill resolves", async () => {
    let body: unknown
    server.use(
      http.put(entityUrl("agent_config/skills/s1"), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(fixture("skill-active"))
      }),
      http.delete(
        entityUrl("agent_config/skills/s1"),
        () => new HttpResponse(null, { status: 204 }),
      ),
    )
    await updateSkill(credentials, "s1", { description: "new" })
    expect(body).toEqual({ description: "new" })
    await expect(deleteSkill(credentials, "s1")).resolves.toBeUndefined()
  })
})

describe("ids placed in a path", () => {
  test.each([
    "",
    ".",
    "..",
  ])("%j is refused before any HTTP call", async (id) => {
    // No handler is registered: msw would fail the test on any request.
    await expect(deleteFaq(credentials, id)).rejects.toMatchObject({
      code: "invalidRequest",
      outcomeUnknown: false,
    })
    await expect(
      updateFaq(credentials, id, { question: "q", answer: "a" }),
    ).rejects.toMatchObject({ code: "invalidRequest" })
    await expect(deleteSkill(credentials, id)).rejects.toMatchObject({
      code: "invalidRequest",
    })
    await expect(
      updateSkill(credentials, id, { title: "t" }),
    ).rejects.toMatchObject({ code: "invalidRequest" })
  })
})
