import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"

const statements = readFileSync(
  join(
    import.meta.dirname,
    "../drizzle/20261228065016_workspace_ai_platform_fallback/migration.sql",
  ),
  "utf8",
)
  .replaceAll(/^--(?!>).*$/gm, "")
  .split("--> statement-breakpoint")
  .map((statement) => statement.trim())

test("existing workspaces get backup credit off, new ones on", () => {
  // The default at ADD COLUMN time fills every existing row; no later
  // statement may update them.
  expect(statements).toEqual([
    'ALTER TABLE "Workspace" ADD COLUMN "aiPlatformFallback" boolean DEFAULT false NOT NULL;',
    'ALTER TABLE "Workspace" ALTER COLUMN "aiPlatformFallback" SET DEFAULT true;',
  ])
})
