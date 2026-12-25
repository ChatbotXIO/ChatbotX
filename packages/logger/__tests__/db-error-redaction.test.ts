// @vitest-environment node

import { Writable } from "node:stream"
import pino from "pino"
import { describe, expect, test } from "vitest"
import { redactErrSerializer, scrubLogArgs } from "../src/index"

const APP_SECRET = "app-secret-rotated-9f3c"
const PAGE_TOKEN = "EAAB-page-token-abc123"

/** The real serializer and message hook, wired into a real pino instance writing to memory. */
const logThrough = (log: (logger: pino.Logger) => void): string => {
  let out = ""
  const logger = pino(
    {
      hooks: {
        logMethod(args, method) {
          return method.apply(
            this,
            scrubLogArgs(args) as Parameters<typeof method>,
          )
        },
      },
      serializers: { err: redactErrSerializer },
    },
    new Writable({
      write(chunk, _enc, done) {
        out += chunk.toString()
        done()
      },
    }),
  )
  log(logger)
  return out
}

/** The shape of drizzle-orm's `DrizzleQueryError` (rc): bound values in `params` and in the message. */
class DrizzleQueryError extends Error {
  query: string
  params: unknown[]
  constructor(query: string, params: unknown[], cause: Error) {
    super(`Failed query: ${query}\nparams: ${params}`)
    this.name = "DrizzleQueryError"
    this.query = query
    this.params = params
    this.cause = cause
  }
}

const failedQuery = (query: string, params: unknown[]) =>
  new DrizzleQueryError(query, params, new Error("connection terminated"))

describe("a failed query never logs its bound values", () => {
  test("a whole auth JSON bound by a token replacement, nested as a cause, logged with no explicit message", () => {
    const auth = JSON.stringify({
      clientSecret: APP_SECRET,
      tokens: { accessToken: PAGE_TOKEN },
    })
    const inner = failedQuery(
      `update "IntegrationMessenger" set "auth" = $1 where "id" = $2`,
      [auth, "42"],
    )
    const err = new Error("replace failed", { cause: inner })

    const line = logThrough((logger) => logger.error(err))

    expect(line).not.toContain(APP_SECRET)
    expect(line).not.toContain(PAGE_TOKEN)
    expect(line).toContain(`set \\"auth\\" = $1`)
  })
})
