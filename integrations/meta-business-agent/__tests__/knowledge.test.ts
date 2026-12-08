import { HttpResponse, http } from "msw"
import { describe, expect, test } from "vitest"
import {
  createFaq,
  createSkill,
  createWebsite,
  deleteBusinessInfo,
  deleteFaq,
  deleteFile,
  deleteSkill,
  deleteWebsite,
  getBusinessInfo,
  getFile,
  getWebsite,
  listFaqs,
  listFiles,
  listSkills,
  listWebsites,
  putBusinessInfo,
  updateFaq,
  updateSkill,
  updateWebsite,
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

describe("websites", () => {
  const WEBSITES = "agent_config/websites"

  test("createWebsite posts the scope fields and reads a pending crawl", async () => {
    let body: unknown
    server.use(
      http.post(entityUrl(WEBSITES), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(fixture("website-pending"), { status: 201 })
      }),
    )
    const input = {
      url: "https://example.com",
      single_urls: ["https://example.com/"],
      excluded_url_patterns: [],
    }
    const website = await createWebsite(credentials, input)
    expect(body).toEqual(input)
    expect(website).toMatchObject({ crawl_status: "pending", pages_crawled: 0 })
  })

  test("getWebsite and listWebsites parse a crawl in progress", async () => {
    server.use(
      http.get(entityUrl(`${WEBSITES}/w1`), () =>
        HttpResponse.json(fixture("website-in-progress")),
      ),
      http.get(entityUrl(WEBSITES), () =>
        HttpResponse.json([fixture("website-in-progress")]),
      ),
    )
    expect((await getWebsite(credentials, "w1")).crawl_status).toBe(
      "in_progress",
    )
    expect(await listWebsites(credentials)).toHaveLength(1)
  })

  test("a crawl status Meta documents but never showed live still parses", async () => {
    const statuses = ["not_started", "completed", "completed_no_data", "failed"]
    for (const crawl_status of statuses) {
      server.use(
        http.get(entityUrl(`${WEBSITES}/w1`), () =>
          HttpResponse.json({
            ...(fixture("website-in-progress") as object),
            crawl_status,
            crawl_error: crawl_status === "failed" ? "robots.txt" : "",
          }),
        ),
      )
      expect((await getWebsite(credentials, "w1")).crawl_status).toBe(
        crawl_status,
      )
    }
  })

  test("a crawl status Meta adds later still parses", async () => {
    server.use(
      http.get(entityUrl(`${WEBSITES}/w1`), () =>
        HttpResponse.json({
          ...(fixture("website-in-progress") as object),
          crawl_status: "paused",
        }),
      ),
    )
    expect((await getWebsite(credentials, "w1")).crawl_status).toBe("paused")
  })

  test("updateWebsite PUTs every field and reads the restarted crawl", async () => {
    let body: unknown
    let method = ""
    server.use(
      http.put(entityUrl(`${WEBSITES}/w1`), async ({ request }) => {
        method = request.method
        body = await request.json()
        return HttpResponse.json(fixture("website-updated"))
      }),
    )
    const input = {
      url: "https://example.com",
      excluded_url_patterns: ["/private"],
      single_urls: ["https://example.com/"],
    }
    const website = await updateWebsite(credentials, "w1", input)
    expect(method).toBe("PUT")
    expect(body).toEqual(input)
    expect(website.crawl_status).toBe("pending")
  })

  test("a PUT without a url is an invalidRequest", async () => {
    server.use(
      http.put(entityUrl(`${WEBSITES}/w1`), () =>
        HttpResponse.json(fixture("error-website-url-required"), {
          status: 400,
        }),
      ),
    )
    await expect(
      updateWebsite(credentials, "w1", { url: "" }),
    ).rejects.toMatchObject({ code: "invalidRequest" })
  })

  test("deleteWebsite reads a 204; deleting twice is an unknown outcome (500)", async () => {
    server.use(
      http.delete(
        entityUrl(`${WEBSITES}/w1`),
        () => new HttpResponse(null, { status: 204 }),
      ),
      http.delete(entityUrl(`${WEBSITES}/w2`), () =>
        HttpResponse.json(fixture("error-website-delete-again"), {
          status: 500,
        }),
      ),
    )
    await expect(deleteWebsite(credentials, "w1")).resolves.toBeUndefined()
    await expect(deleteWebsite(credentials, "w2")).rejects.toMatchObject({
      code: "unavailable",
      outcomeUnknown: true,
    })
  })
})

describe("files", () => {
  const FILES = "agent_config/files"

  test("listFiles and getFile parse id and name only", async () => {
    server.use(
      http.get(entityUrl(FILES), () => HttpResponse.json(fixture("file-list"))),
      http.get(entityUrl(`${FILES}/f1`), () =>
        HttpResponse.json(fixture("file-created")),
      ),
    )
    const files = await listFiles(credentials)
    expect(files.map((file) => file.file_name)).toEqual([
      "MBA-PROBE-UPPER.PDF",
      "mba-probe-noext.pdf",
      "mba-probe-shipping.pdf",
    ])
    expect(await getFile(credentials, "f1")).toEqual({
      id: "<id>",
      file_name: "mba-probe-shipping.pdf",
    })
  })

  test("deleteFile reads a 204; a second delete is notFound", async () => {
    server.use(
      http.delete(
        entityUrl(`${FILES}/f1`),
        () => new HttpResponse(null, { status: 204 }),
      ),
      http.delete(entityUrl(`${FILES}/f2`), () =>
        HttpResponse.json(
          {
            title: "File Not Found",
            detail: "File was not found.",
            status: 404,
          },
          { status: 404 },
        ),
      ),
    )
    await expect(deleteFile(credentials, "f1")).resolves.toBeUndefined()
    await expect(deleteFile(credentials, "f2")).rejects.toMatchObject({
      code: "notFound",
    })
  })
})
