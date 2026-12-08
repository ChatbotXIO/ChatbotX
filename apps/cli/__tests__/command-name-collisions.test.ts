import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, test } from "vitest"
import { pathAndMethodToCommandName } from "../src/openapi-loader"

// Two public operations that reduce to the same CLI command name make
// `toolsToCommands` keep the first and silently drop the other, so the
// operation exists in the API and MCP but has no CLI command. This test reads
// the builder's committed public-spec snapshot (kept current by
// apps/builder/__tests__/public-spec-operations.test.ts) and fails on any new
// collision, including a new operation joining an old one. Fix one by adding a
// `COMMAND_NAME_OVERRIDES` entry in src/openapi-loader.ts, never by adding to
// the list below.

// Collisions that predate this guard, with their exact operations. Shrink only.
const KNOWN_COLLISIONS: Record<string, string[]> = {
  "ads:find-by-conversion-rules": [
    "GET /v1/ads/conversion-rules/{id}",
    "PUT /v1/ads/conversion-rules/{id}",
  ],
  "contacts:update": [
    "PATCH /v1/contacts/{identifier}",
    "PUT /v1/contacts/{identifier}",
  ],
  "integrations:find-by-ai": [
    "DELETE /v1/integrations/ai/{provider}",
    "GET /v1/integrations/ai/{provider}",
    "PUT /v1/integrations/ai/{provider}",
  ],
  "me:device-tokens": [
    "DELETE /v1/me/device-tokens",
    "PUT /v1/me/device-tokens",
  ],
  "media-library:files": [
    "GET /v1/media-library/files",
    "POST /v1/media-library/files",
  ],
  "media-library:find-by-files": [
    "DELETE /v1/media-library/files/{fileId}",
    "GET /v1/media-library/files/{fileId}",
  ],
  "media-library:find-by-folders": [
    "DELETE /v1/media-library/folders/{folderId}",
    "PUT /v1/media-library/folders/{folderId}",
  ],
  "media-library:folders": [
    "GET /v1/media-library/folders",
    "POST /v1/media-library/folders",
  ],
  "minigames:update": ["PATCH /v1/minigames/{id}", "PUT /v1/minigames/{id}"],
  "tags:update": ["PATCH /v1/tags/{id}", "PUT /v1/tags/{id}"],
  "workspaces:get": ["GET /v1/workspaces", "GET /v1/workspaces/{id}"],
}

const SNAPSHOT = path.resolve(
  import.meta.dirname,
  "../../builder/__tests__/__snapshots__/public-spec-operations.test.ts.snap",
)
const OPERATION =
  /"method": "([A-Z]+)",\s*"operationId": "[^"]+",\s*"path": "([^"]+)"/g

const collisions = (): Record<string, string[]> => {
  const byName = new Map<string, string[]>()

  for (const [, method, pathTemplate] of readFileSync(
    SNAPSHOT,
    "utf8",
  ).matchAll(OPERATION)) {
    const name = pathAndMethodToCommandName(pathTemplate, method)
    byName.set(name, [...(byName.get(name) ?? []), `${method} ${pathTemplate}`])
  }

  return Object.fromEntries(
    [...byName]
      .filter(([, operations]) => operations.length > 1)
      .map(([name, operations]) => [name, operations.toSorted()]),
  )
}

describe("CLI command names", () => {
  test("no public operation loses its command to a name collision", () => {
    // A failure names the colliding operations: give each new one a
    // COMMAND_NAME_OVERRIDES entry in apps/cli/src/openapi-loader.ts. If an old
    // collision was fixed, delete it from KNOWN_COLLISIONS.
    expect(collisions()).toEqual(KNOWN_COLLISIONS)
  })
})
