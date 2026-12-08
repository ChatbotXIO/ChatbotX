# ChatbotX Repository Instructions

These instructions apply repository-wide. Read the relevant detailed rule in `.agents/rules/` before making specialized changes.

## Project context

- ChatbotX is a pnpm workspace + Turborepo monorepo.
- The builder is Next.js 16 with React 19; persistence uses Drizzle ORM and PostgreSQL; workers use BullMQ and Redis.
- Application and integration code must follow the service/repository boundaries described in `.agents/rules/data-access.md`.

## Required workflow

- Inspect nearby code and an existing analogous feature before changing architecture or behavior.
- Use `pnpm lint` after changes. Use `pnpm fix` for formatting fixes.
- Run the relevant workspace `check-types` and tests before reporting completion.
- Do not commit secrets, and stage specific files only.

## Critical project invariants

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

## Rule index

- Data access: `.agents/rules/data-access.md`
- Git and pull requests: `.agents/rules/git.md`
- Static imports: `.agents/rules/no-dynamic-import.md`

## Common commands

```bash
pnpm lint
pnpm --filter builder check-types
pnpm --filter @chatbotx.io/database check-types
pnpm --filter worker test
pnpm build
```
