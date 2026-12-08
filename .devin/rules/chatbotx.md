---
trigger: always_on
description: ChatbotX load-bearing invariants and conventions mirrored from AGENTS.md.
---

# ChatbotX — Project Invariants & Conventions

> The shared invariant block below is generated from `AGENTS.md`. Do not edit the generated section directly.

## Stack

pnpm workspaces + Turborepo · TypeScript 5 · React 19 · Next.js 16 (builder) · Drizzle ORM + PostgreSQL (pgvector) · Redis + BullMQ · Ultracite (Biome) lint. **Drizzle only — never Prisma.**

## Non-obvious invariants

<!-- BEGIN GENERATED: SHARED-INVARIANTS -->
7. **i18n** — every user-facing string goes through `useTranslations()`; reuse `apps/builder/messages/en.json` → `fields.*` before adding a key.
10. **Tenancy** — derive a new workspace's `tenantId` with `workspaceService.resolveWorkspaceTenant`; never take or return `tenantId` from client input. `User` email is unique per tenant, not globally.
12. **Quota is single-source** — the owner's `UserQuota` row is the tenant pool; extend `UserQuotaService`, never add a counter table.
13. **Keep method binding** — pass `(a, b) => client.get(a, b)`, never a bare `client.get` (loses `this` at runtime).
14. **Expired trial = read/delete-only** — actions that must still work after expiry (delete, disconnect, cancel) use `workspaceActionClientAllowExpired`.
15. **Workspace-scoped jobs use `withBlockedOwnerGuard`** — a blocked owner is a bare `return` (no retry, no dead letter). System, quota and tenancy jobs are exempt.
17. **One table, several `FolderType`s** — thread the discriminator into `FolderService.changeFolder`'s where-clause, as Keywords does, or rows move across folder namespaces.
18. **`Tenant.hiddenChannels` is a UI gate, not authorization** — gate through `resolveChannelPolicy`/`requireVisibleChannel` with the tenant-aware owner (a bare `userId` silently falls back to global), and keep already-connected channels visible.
19. **Support access is a synthetic membership** — every membership gate goes through `resolveWorkspaceAccess`; never query `WorkspaceMember` directly or write a row for it.
21. **TanStack mutations invalidate** — every create/update/delete/toggle/move calls the resource's invalidator (or `setQueryData`) before `router.push`; `router.refresh()` does not touch the query cache.
22. **`ContactInboxPost` has no FK and is partitioned by `workspaceId`** — delete through `contactInboxPostService`, filter every query by `workspaceId`, hold the workspace purge guard on writes.
<!-- END GENERATED: SHARED-INVARIANTS -->

## Workflow

- After any change: `pnpm lint` + `pnpm --filter <app> check-types`. Use `pnpm fix`, never hand-format.
- Git: stage specific files only (never `git add -A`); never commit `.env`/secrets; PR base is `main`.
