import { HttpResponse, http } from "msw"
import { describe, expect, test } from "vitest"
import {
  addAllowlistEntry,
  deleteAllowlistEntry,
  listAllowlist,
} from "../src/apis/allowlist"
import type { AllowlistInput } from "../src/schemas"
import { credentials, entityUrl, fixture, useMswServer } from "./support/server"

const server = useMswServer()
const ALLOWLIST = "agent_config/allowlist"

describe("allowlist", () => {
  test("listAllowlist reads phone and BSUID entries", async () => {
    server.use(
      http.get(entityUrl(ALLOWLIST), () =>
        HttpResponse.json(fixture("allowlist-list")),
      ),
    )
    await expect(listAllowlist(credentials)).resolves.toEqual([
      { id: "<id>", consumer_phone_number: "<phone>" },
      { id: "<id>", consumer_bsuid: "<bsuid>" },
    ])
  })

  test("addAllowlistEntry posts the phone number alone and reads a 201", async () => {
    let body: unknown
    server.use(
      http.post(entityUrl(ALLOWLIST), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(fixture("allowlist-phone"), { status: 201 })
      }),
    )
    const entry = await addAllowlistEntry(credentials, {
      consumer_phone_number: "+15555550100",
    })
    expect(body).toEqual({ consumer_phone_number: "+15555550100" })
    expect(entry.consumer_phone_number).toBe("<phone>")
  })

  test("addAllowlistEntry posts a BSUID alone", async () => {
    let body: unknown
    server.use(
      http.post(entityUrl(ALLOWLIST), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(fixture("allowlist-bsuid"), { status: 201 })
      }),
    )
    const entry = await addAllowlistEntry(credentials, {
      consumer_bsuid: "VN.1",
    })
    expect(body).toEqual({ consumer_bsuid: "VN.1" })
    expect(entry.consumer_bsuid).toBe("<bsuid>")
  })

  test.each([
    "error-allowlist-invalid",
    "error-allowlist-garbage",
    "error-allowlist-both",
  ])("%s is a definite invalidRequest", async (name) => {
    server.use(
      http.post(entityUrl(ALLOWLIST), () =>
        HttpResponse.json(fixture(name), { status: 400 }),
      ),
    )
    await expect(
      addAllowlistEntry(credentials, { consumer_phone_number: "x" }),
    ).rejects.toMatchObject({ code: "invalidRequest", outcomeUnknown: false })
  })

  test("deleteAllowlistEntry reads a 204; a second delete is notFound", async () => {
    let path = ""
    server.use(
      http.delete(entityUrl(`${ALLOWLIST}/e1`), ({ request }) => {
        path = new URL(request.url).pathname
        return new HttpResponse(null, { status: 204 })
      }),
      http.delete(entityUrl(`${ALLOWLIST}/gone`), () =>
        HttpResponse.json(fixture("error-allowlist-not-found"), {
          status: 404,
        }),
      ),
    )
    await expect(
      deleteAllowlistEntry(credentials, "e1"),
    ).resolves.toBeUndefined()
    expect(path).toBe(`/12345/${ALLOWLIST}/e1`)
    await expect(
      deleteAllowlistEntry(credentials, "gone"),
    ).rejects.toMatchObject({ code: "notFound" })
  })

  test("an entry id is refused before any call when it climbs the path", async () => {
    await expect(deleteAllowlistEntry(credentials, "..")).rejects.toMatchObject(
      { code: "invalidRequest" },
    )
  })

  test("both identities together do not type-check (Meta rejects them)", () => {
    // @ts-expect-error a phone and a BSUID are mutually exclusive
    const both: AllowlistInput = {
      consumer_phone_number: "p",
      consumer_bsuid: "b",
    }
    expect(both).toBeDefined()
  })
})
