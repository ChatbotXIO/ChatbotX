---
name: data-access
description: >-
  The action/API handler → service → repository → DB chain: what each layer owns.
  The `db` import ban is enforced by biome; the rest is judgment.
globs:
  - apps/builder/**
  - apps/worker/**
  - apps/mcp-server/**
  - integrations/**
  - packages/business/**
  - packages/database/**
  - packages/connections/**
---

# Data access

`biome.json` fails a new `db` import in `apps/` or `integrations/`; its legacy override only shrinks. What lint cannot see:

- **Repository** (`packages/database/src/repositories`): raw where-builders, joins, pagination, shard routing. Never cache invalidation, events or validation.
- **Service** (`packages/business/src`): validation, orchestration, cache invalidation, events, audit, quota. Takes an optional `tx?: DatabaseClient`. App code calls the service, and reaches a repository directly only for a pure read with no logic at all.
- **`packages/connections`** orchestrates provider calls and transactions and passes the handle down. It never issues raw queries.
- **`.query.ts`** (`features/*/queries`) is a thin adapter: session context → plain params (`accessScope`, …) → service → response shape. No where-builders, pagination or counts. A session-free read needs no query file.
- **One service method per operation.** The public API handler and the private action call the same method; only the app layer resolves the caller's scope and passes it as plain data. Never write a second implementation for the public path.
- An operation with no DB access (e.g. a link builder) lives in `features/<x>/lib/`, and both paths call it.
