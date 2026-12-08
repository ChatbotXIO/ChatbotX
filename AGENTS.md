# AGENTS.md

ChatbotX: open-source omnichannel chatbot platform. pnpm + Turborepo monorepo, `@chatbotx.io/*` packages, Next.js builder, BullMQ worker, Drizzle/PostgreSQL. **AI agents are the primary users**, through the public API, CLI and MCP server; the web UI is a second client of the same operations.

Most rules here are enforced by `pnpm lint`, `pnpm check-types` and the guard tests. A failure message names the rule; fix the code, never the check or its allowlist. What follows is only what no check catches.

## Commands

```bash
pnpm lint          # agent-text, invariant and API-surface (spec snapshot, parity manifest, CLI names) checks, biome — CI runs this
pnpm check-types   # always this, never bare `turbo check-types` (10 parallel tsc ≈ 40 GB → machine freeze)
pnpm test          # or: pnpm --filter <ws> exec vitest run <file>   (`test -- <file>` runs the whole suite)
pnpm fix           # biome auto-fix; don't hand-format
pnpm --filter @chatbotx.io/database make:migration <name>
```

- **Never run `db:migrate` yourself.** Generate the migration, show the SQL, wait for the user to approve applying it.
- New workspace package: link it with `CI=true pnpm install --no-frozen-lockfile` (without `CI=true` it hangs on a TTY prompt).
- Add a dependency with `pnpm add <pkg> --filter <ws>`; a version shared across workspaces goes in the `catalog:` of `pnpm-workspace.yaml`.

## Where code goes

- `action | public API handler → service (packages/business) → repository (packages/database) → DB`. App code never imports `db` (lint) and calls a service, not a repository, unless it is a pure read with no logic. The public and private path for one resource call the **same** service method, passing the caller's scope as plain data.
- **A new feature or operation ships a public procedure first** (`features/<x>/api/public.ts`), then the UI, both calling one function. Result-returning operations count: a link, preview, test send, stats, export, AI generation. Then update `apps/cli/README.md` and `apps/mcp-server/README.md` if the command/tool surface changed. Exempt: sign-in/account settings, platform admin, end-customer public pages, OAuth browser redirects, UI plumbing, token minting.
- Public/unauthenticated route → add its prefix to `PUBLIC_ROUTES` in `apps/builder/src/lib/public-routes.ts`.
- Tests: `<workspace>/__tests__/` for anything crossing a boundary; colocated `src/**/__tests__` only for a narrow unit test.

## Invariants no check catches

Numbers are stable (code comments cite them).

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
