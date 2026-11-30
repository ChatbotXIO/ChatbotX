import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { JsonBodyType } from "msw"
import { setupServer } from "msw/node"
import { afterAll, afterEach, beforeAll } from "vitest"

export const ENTITY_ID = "12345"
export const ACCESS_TOKEN = "test-token"
export const credentials = { entityId: ENTITY_ID, accessToken: ACCESS_TOKEN }
export const entityUrl = (path: string): string =>
  `https://api.facebook.com/${ENTITY_ID}/${path}`

const FIXTURES_DIR = join(import.meta.dirname, "..", "fixtures")

export const fixture = (name: string): JsonBodyType =>
  JSON.parse(readFileSync(join(FIXTURES_DIR, `${name}.json`), "utf8"))

/** msw server that fails any request a test did not mock. */
export const useMswServer = () => {
  const server = setupServer()
  beforeAll(() => server.listen({ onUnhandledRequest: "error" }))
  afterEach(() => server.resetHandlers())
  afterAll(() => server.close())
  return server
}
