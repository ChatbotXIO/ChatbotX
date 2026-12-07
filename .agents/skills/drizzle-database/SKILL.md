---
name: drizzle-database
description: >-
  Use when creating or changing a table in `packages/database/src/schema`,
  generating a migration (`make:migration`), adding relations to
  `relations/index.ts`, fixing `db:check-drift`, or writing Drizzle queries in a
  repository, or upgrading `drizzle-orm`/`drizzle-kit`. Covers migration safety
  (never auto-apply `db:migrate`), the `.default()`-is-not-a-DB-default trap, and
  the drizzle-orm rc `undefined`-in-`where` trap.
---

# Drizzle Database

Package: `packages/database` (`@chatbotx.io/database`)

## Table Definition

Tables use `pgTable` with `sharedColumns` spread for consistent `id`, `createdAt`,
`updatedAt`. For a real workspace-scoped table to copy, read
`packages/database/src/schema/minigame.ts` or any sibling in `schema/`; the shape is:

```typescript
import { pgTable, text, index, uniqueIndex } from "drizzle-orm/pg-core"
import { sharedColumns, bigintAsString, timestampConfig } from "../partials/shared"
import { otherModel } from "./other"

export const myModel = pgTable(
  "MyModel",
  {
    ...sharedColumns,
    name: text().notNull(),
    description: text(),
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
  },
  (table) => [
    index("MyModel_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    uniqueIndex("MyModel_name_workspaceId_key").on(
      table.name,
      table.workspaceId,
    ),
  ],
)
```

### Key Conventions

- Table name: `PascalCase` string matching the SQL table name
- Export name: `camelCaseModel` (e.g. `contactModel`, `workspaceModel`)
- `sharedColumns` provides: `id` (bigint as string, auto-generated), `createdAt`, `updatedAt`
- `bigintAsString()` custom type: stores `bigint` in DB, exposes as `string` in app
- FK pattern: `.references(() => otherModel.id, { onDelete, onUpdate })`
- Index naming: `TableName_columnName_idx` or `TableName_column_key` for unique
- Every FK column must lead an index so RI cascade lookups do not scan child tables. `pnpm --filter @chatbotx.io/database test` runs `workspace-purge-coverage.test.ts`, which rejects any newly unindexed FK.
- A new table with `workspaceId` requires the `workspace-purge` skill. Partitioned-table indexes use the per-partition recipe in `20260924105732_add_contact_inbox_fk_indexes`.

### Enums

Any column whose value is constrained to a fixed set of strings **must** use `pgEnum`, not `text`. This enforces the constraint at the database level and provides TypeScript types automatically.

**Step 1** — define the Zod enum in `src/partials/<domain>.ts`:

```typescript
import z from "zod"

export const myStatusTypes = z.enum(["active", "inactive", "pending"])
export type MyStatusType = z.infer<typeof myStatusTypes>
```

**Step 2** — export it from `src/partials/index.ts`:

```typescript
export * from "./<domain>"
```

**Step 3** — create the `pgEnum` and use it in the table schema:

```typescript
import { pgEnum, pgTable } from "drizzle-orm/pg-core"
import { myStatusTypes } from "../partials/<domain>"

export const myStatus = pgEnum(
  "myStatus",
  myStatusTypes.options as [string, ...string[]],
)

export const myModel = pgTable("MyModel", {
  ...sharedColumns,
  status: myStatus().default("active").notNull(),
})
```

The enum name passed to `pgEnum` becomes the PostgreSQL enum type name — use `camelCase` matching the column name.

> **Templates.** A new table holding content users build, or a new column on a template-copied kind (or an id column pointing at one), must be registered with the Templates engine — read the `template-integration` skill before writing the migration. A new column on a template-copied table must also be classified (copy / reset / drop / rebind / reference) in that adapter's column map, or the build fails. A new `templateResourceCategory` value is its own forward-only `ALTER TYPE … ADD VALUE … BEFORE 'customFields'` migration.

## Relations

Define in `src/relations/<domain>.ts` using `defineRelationsPart`:

```typescript
import { defineRelationsPart } from "drizzle-orm"
import * as schema from "../schema"

export const myModelRelations = defineRelationsPart(schema, (r) => ({
  myModel: {
    workspace: r.one.workspaceModel({
      from: r.myModel.workspaceId,
      to: r.workspaceModel.id,
    }),
    items: r.many.myItemModel({
      from: r.myModel.id,
      to: r.myItemModel.myModelId,
    }),
  },
}))
```

Then add the export to `src/relations/index.ts`.

### Relation Types

- `r.one.targetModel({ from, to })` — belongs-to
- `r.many.targetModel({ from, to })` — has-many
- `r.one.through(r.junctionModel.fk)` — many-to-many via junction

## Migration Workflow

1. **Modify schema** in `src/schema/` (and `src/relations/` if needed)
2. **Generate migration:** `pnpm --filter database make:migration <descriptive_name>`
3. **Read the generated SQL** and show it to the user. Diff it against the schema change: the snapshot chain has broken before, so a migration can re-add columns that already exist.
4. **Apply only after explicit user approval:** `pnpm --filter database db:migrate`. Never apply it automatically, even when a plan lists it as a verification step.
5. **Inspect:** `pnpm --filter database db:studio`

Migrations output to `packages/database/drizzle/<timestamp>_<name>/migration.sql`. `pnpm lint` runs `db:check-drift`, which fails when `src/schema` and the snapshot chain disagree.

Database-backed tests: `pnpm --filter @chatbotx.io/database test:db` (parallel part, then the plan-sensitive file alone). To run one file use `test:db:parallel <file>`, or `test:db:plans` for `conversion-destination-repository`; a file name after plain `test:db` only filters the plans part.

### Trap — `.default()` is not a database default

`.default(...)` only makes the column optional in `$inferInsert`; drizzle emits the bare `DEFAULT` keyword and never inlines the value. A `jsonb().default(sql\`[]\`)` serializes as *no* database default, so omitting the key is a NOT NULL violation at runtime that `db:check-drift` cannot see. Prefer a real SQL default; if a column must stay TS-only, add it to `packages/database/__tests__/integration/schema-default-parity.test.ts` and write the value explicitly on every insert path.

## Schema Registration

After creating a new table, update **3 files** (do all in one batch):

| # | File | Edit |
|---|------|------|
| 1 | `src/schema/index.ts` | `export * from "./<file>"` |
| 2 | `src/types.ts` | `export type MyModel = typeof schema.myModel.$inferSelect` |
| 3 | `src/relations/index.ts` | **TWO** edits: import at top + spread in `relations` object |

### CRITICAL — `relations/index.ts` requires TWO edits:

```typescript
// 1. Add import at top of file (near other imports)
import { myModelRelations } from "./<file>"

// 2. Add spread inside the relations object
export const relations = {
  ...existingRelations,
  ...myModelRelations,  // ← add this
}
```

After editing, always **read back the file** to verify both the import line AND the spread exist. It is very common for one to be added but not the other.

### Enum Registration (channel/integration types)

When adding a new channel or integration type:

| File | Edit |
|------|------|
| `src/partials/channel.ts` | Add value to `channelTypes` z.enum |
| `src/partials/integration.ts` | Add value to `integrationTypes` z.enum |

**CRITICAL cascade:** Adding a value to `channelTypes` causes compile errors in every `Record<ChannelType, ...>` that doesn't include the new key. Always grep `Record<ChannelType` across the codebase and fix ALL hits.

## Query Patterns

**Important:** Direct `db` usage is only allowed inside `packages/database/src/repositories/` and `packages/business/src/`. App-layer code (`apps/`, `integrations/`) calls a service from `@chatbotx.io/business`, never `db` (lint-enforced) and not a repository unless it is a pure read with no business logic. See `.agents/rules/data-access.md`.

### Relational Queries (inside a service or repository)

```typescript
import { db } from "@chatbotx.io/database/client"

const items = await db.query.myModel.findMany({
  where: { workspaceId },
  with: { workspace: true },
  columns: { id: true, name: true },
})

const item = await db.query.myModel.findFirst({
  where: { id: itemId, workspaceId },
})
```

### Trap — `undefined` in a relational `where`

drizzle-orm 1.0.0-rc **throws** `Unexpected 'undefined' in filter value. Use 'EmptyFilter'…` when a relational filter holds `undefined`, at the top level or inside `with: { x: { where } }`. Beta skipped those keys, and many repositories build `where` objects with optional filters (`name: input.name ? { ilike: … } : undefined`). After #1759 bumped drizzle to rc, that took down the Flows list in production.

The fix is now central, so do not copy it per repository:

- `packages/database/src/client.ts` wraps `findMany`/`findFirst` on the shared relational query builder prototype. The config goes through `stripUndefined` (`relations-filter.ts`), which covers every `db.query.*` and `tx.query.*`.
- `relationsFilterToSQL` from `@chatbotx.io/database/client` (used by `$count`, `countWithRelationsFilter`) strips them too. Import it from there, never straight from `drizzle-orm`.
- Guarded by `packages/database/__tests__/relational-query-undefined.test.ts` and `relations-filter.test.ts`.

Rules:

- Optional filter keys may stay `undefined`. Do not use `null` to mean "skip": `null` is a real value (`{ isNull: true }` is the explicit form).
- Any query path that bypasses `db.query.*` and the wrapped `relationsFilterToSQL` (a new drizzle instance, raw drizzle `relationsFilterToSQL`) must strip `undefined` itself.
- A repository test should run the query **without** its optional filters (`findMany(...).toSQL()` is enough, no database needed). Most `undefined` bugs only show up on the unfiltered default view.

### SQL Builder (inside a service or repository)

```typescript
import { db, eq, and, inArray } from "@chatbotx.io/database/client"
import { myModel } from "@chatbotx.io/database/schema"

await db
  .update(myModel)
  .set({ name: "new name" })
  .where(and(eq(myModel.id, id), eq(myModel.workspaceId, workspaceId)))

await db.insert(myModel).values({ name, workspaceId })
```

### Helpers (inside a service or repository)

```typescript
import { findOrFail } from "@chatbotx.io/database/client"
import { myModel } from "@chatbotx.io/database/schema"

const item = await findOrFail({ table: myModel, where: { id } })
```

## Upgrading `drizzle-orm` / `drizzle-kit`

The versions are pinned in the `catalog:` of `pnpm-workspace.yaml`. Before merging a bump, especially beta → rc → stable:

1. Read the drizzle release notes for changes to relational-query filter semantics (`undefined`/`EmptyFilter`, `null`), the `relationsFilterToSQL` return shape, and the `db.execute` result shape.
2. Keep the guard tests green: `relational-query-undefined.test.ts`, `relations-filter.test.ts`, and the `db.execute` shape test. If a bump breaks the prototype wrap in `client.ts` (the class or method names changed), fix the wrap. Do not delete the test.
3. Mocked repository and service tests do not exercise drizzle's query builder. Also smoke-test the main list pages (Flows, Contacts, Broadcasts, Inbox) with **no filters** against a real database before deploying.

## Soft-delete convention

`Workspace.scheduledDeletionAt` is the repository's soft-delete convention:
use a nullable timestamp with an index. Scheduling sets it to `now + 24h`,
cancellation clears it, and the workspace row remains live during the grace
window. The hourly purge cron drains large children in bounded batches before
hard-deleting the workspace; read `workspace-purge` before adding a
workspace-scoped table or teardown step. `UserQuota.channelsTornDownAt` is the
sibling marker for one-shot trial-expiry channel teardown; it is not a second
soft-delete state.

## Transactions

**Rule:** Use `db.transaction()` whenever an action performs 2 or more write operations (INSERT, UPDATE, DELETE) so all succeed or fail together.

```typescript
import { db } from "@chatbotx.io/database/client"

await db.transaction(async (tx) => {
  const product = await productService.create({ data, tx })

  await Promise.all([
    productVariantService.createBulk({ productId: product.id, variants, tx }),
    productAddonService.createBulk({ productId: product.id, addons, tx }),
  ])
})
```

- Pass `tx` down to every service method inside the callback — never mix `tx` and bare `db` within the same transaction.
- Services accept `tx?: DatabaseClient` as an optional parameter (defaults to `db`), so they work both inside and outside a transaction.
- Return values from the transaction callback are returned by `db.transaction()`.

## Imports Cheatsheet

| What | Import from |
|------|-------------|
| `db`, `eq`, `and`, `inArray`, etc. | `@chatbotx.io/database/client` |
| Table models | `@chatbotx.io/database/schema` |
| TypeScript types | `@chatbotx.io/database/types` |
| Partials, Zod enums | `@chatbotx.io/database/partials` |
| `sharedColumns`, `bigintAsString` | `../partials/shared` (within package) |
