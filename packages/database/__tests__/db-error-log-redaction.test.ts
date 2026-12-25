// @vitest-environment node

import { redactErrSerializer, scrubLogArgs } from "@chatbotx.io/logger"
import { DrizzleQueryError } from "drizzle-orm/errors"
import { describe, expect, test } from "vitest"

const APP_SECRET = "app-secret-rotated-9f3c"
const PAGE_TOKEN = "EAAB-page-token-abc123"

/** What the platform logger writes for an error: the `err` serializer's output and the derived `msg`. */
const logged = (err: Error): string =>
  JSON.stringify([redactErrSerializer(err), scrubLogArgs([err]).at(-1)])

const failedQuery = (query: string, params: unknown[]) =>
  new DrizzleQueryError(query, params, new Error("connection terminated"))

describe("a failed query never logs its bound values", () => {
  test("a rotated app secret bound to the Pages' jsonb_set", () => {
    const err = failedQuery(
      `update "IntegrationMessenger" set "auth" = jsonb_set("auth", '{clientSecret}', to_jsonb($1::text)) where "id" = $2`,
      [APP_SECRET, "42"],
    )

    const line = logged(err)

    expect(line).not.toContain(APP_SECRET)
    expect(line).toContain("to_jsonb($1::text)")
    expect(line).toContain("connection terminated")
  })

  test("a whole auth JSON bound by a token replacement", () => {
    const auth = JSON.stringify({
      clientSecret: APP_SECRET,
      tokens: { accessToken: PAGE_TOKEN },
    })
    const err = failedQuery(
      `update "IntegrationMessenger" set "auth" = $1 where "id" = $2`,
      [auth, "42"],
    )

    const line = logged(err)

    expect(line).not.toContain(APP_SECRET)
    expect(line).not.toContain(PAGE_TOKEN)
  })

  test("a query error nested as the cause of another error", () => {
    const inner = failedQuery(`update "x" set "a" = $1`, [APP_SECRET])
    const err = new Error("replace failed", { cause: inner })

    const line = logged(err)

    expect(line).not.toContain(APP_SECRET)
  })
})

const STACK_POSITION = /:\d+:\d+/
const PARAMS_TEXT = /params: 1\b/

describe("only the spliced params are cut", () => {
  test("params that are a bare digit leave `$1` and stack positions alone", () => {
    const err = failedQuery(`update "x" set "a" = $1 where "id" = $2`, ["1"])

    const out = JSON.stringify(redactErrSerializer(err))
    const parsed = JSON.parse(out) as { message: string; stack: string }

    expect(parsed.message).toContain(`"a" = $1 where "id" = $2`)
    expect(parsed.message).toContain("params: [query params omitted]")
    // Stack frames keep their line:column numbers.
    expect(parsed.stack).toMatch(STACK_POSITION)
    expect(parsed.stack).not.toMatch(PARAMS_TEXT)
  })
})
