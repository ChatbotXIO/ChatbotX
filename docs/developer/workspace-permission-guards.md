# Workspace permission guards and contact PII scoping

This document is for developers adding or changing workspace member permission
checks in the builder app. Workspace permissions are security boundaries, so
server guards and data scoping must be kept in sync with any UI visibility
changes.

## Permission model

Workspace member permissions are stored in the `WorkspaceMember.permissions`
jsonb field and typed by `WorkspaceMemberPermissions` in
`packages/database/src/partials/workspace.ts`.

| Permission | Meaning |
| --- | --- |
| `superAdmin` | Full workspace access. Bypasses every permission gate. |
| `analytics` | Analytics and dashboard access. |
| `flows` | Flow builder access. |
| `contacts` | Full contacts section access. |
| `onlyAssignedContacts` | Contacts section access limited to contacts assigned to the current user. |
| `emailAndPhone` | Permission to view and export contact email and phone fields. |
| `broadcast` | Broadcast and sequence access. |
| `ecommerce` | Product and ecommerce access. |
| `triggers` | Triggers page, trigger actions and trigger folders. |
| `webhooks` | Webhooks page, webhook actions and webhook folders. |
| `conversions` | Conversions section: send, import, rules. Reading it also needs only `analytics` (see below). |
| `ads` | Ads section: connect, create, retarget, export. Reading its reports also needs only `analytics` (see below). |

`triggers`, `webhooks`, `conversions` and `ads` were added after members existed. They
are `.default(false)` in `workspaceMemberPermissionsSchema`, so a stored row
without them parses with them off and no existing member gains access. Triggers
and webhooks used to be `superAdmin`-only; `superAdmin` still passes through
`hasWorkspacePermission`, so everyone who had access keeps it. A member holding
`triggers` does not get `webhooks` and the other way round.
`FULL_WORKSPACE_MEMBER_PERMISSIONS` (super-admin invites, the platform-support
synthetic membership, workspace owners) sets all four to `true`.

Always use `hasWorkspacePermission()` (defined in
`packages/business/src/workspace-member/permissions.ts`, re-exported by
`apps/builder/src/lib/auth/permission-routes.ts`) instead of reading flags
directly. It grants every permission to `superAdmin` and fails closed when a
jsonb key is missing or `undefined`.

## One predicate per rule, thin guards per surface

Every rule is one pure predicate in
`packages/business/src/workspace-member/permissions.ts`. Each surface is a thin
guard that calls it; no surface re-derives the rule.

| Predicate | Rule |
| --- | --- |
| `hasWorkspacePermission(p, key)` | `superAdmin` or the key. |
| `hasContactsAccess(p)` | `contacts` or `onlyAssignedContacts`. |
| `hasConversionsReadAccess(p)` | `analytics` or `conversions` (or `superAdmin`): who may read the Conversions section. Writes need `conversions`. |
| `hasAdsReadAccess(p)` | `ads` or `analytics` (or `superAdmin`): who may read the Ads reports. Every Ads action needs `ads`. Lead Ads is open to every member. |
| `hasAnyWorkspacePermission(p, keys)` | At least one of the keys. |
| `hasFolderTypeAccess(p, folderType)` | `trigger` folders need `triggers`, `webhook` folders need `webhooks`; every other folder type keeps its membership-only access. |

| Surface | Guard | Denial |
| --- | --- | --- |
| Page / layout (RSC) | `requireWorkspacePermission(workspaceId, key)`, `resolveGuardedWorkspaceId(params, key)`, `requireConversionsReadAccess(workspaceId)`, `requireAdsPage(workspaceId, page)` (`features/ads/lib/require-ads-page.ts`) | `notFound()` (404) |
| Server action | `requireMemberPermission(key)` middleware in `lib/safe-action.ts`; `triggersActionClient`, `webhooksActionClient`, `conversionsActionClient` and `adsActionClient` (each with an `…AllowExpired` variant where cleanup must survive a trial expiry) are ready-made clients | `ChatbotXException` 403 (`errors.permissionRequired`) |
| Private oRPC | `workspacePermissionMiddleware(key)`, `workspaceAnyPermissionMiddleware(keys)`, `workspaceConversionsReadMiddleware`, `workspaceAdsReadMiddleware` in `middlewares/auth.ts` | `FORBIDDEN` (403) |
| Folder actions | `assertCanManageFolderType`, `assertCanManageFoldersById` in `features/folders/lib/assert-folder-access.ts` (ids are resolved in one `folderService.listTypesByIds` query) | `ChatbotXException` 403 (`errors.permissionRequired`) |
| Private `listFolders` | `hasFolderTypeAccess` in the handler | `ORPCError` `FORBIDDEN` |

The page helper is never called from actions or API handlers (a page 404s, an
API answers 403). The mobile app calls the same private oRPC procedures, so the
oRPC middleware is its 403.

Trigger and webhook surfaces that carry the keys: both section layouts and edit
pages, every trigger/webhook server action (they were membership-only before),
the sidebar (`PERMISSION_NAV`), the workspace landing resolver, and the folder
actions and `listFolders` for the `trigger` / `webhook` folder types. Inbound
webhooks and workspace-token (public API) trigger/webhook procedures are
unchanged.

## Route and navigation guards

Server-side route guards are the source of truth. Sidebar filtering only hides
links and is not an authorization boundary.

Use these helpers from
`apps/builder/src/lib/auth/require-workspace-permission.ts`:

```ts
await resolveGuardedWorkspaceId(params, "broadcast")
await requireWorkspacePermission(workspaceId, "flows")
await requireContactsAccess(workspaceId)
```

- Use `resolveGuardedWorkspaceId(params, key)` in layouts and pages that receive
  `params: Promise<{ workspaceId: string }>` and need the resolved workspace id.
- Use `requireWorkspacePermission(workspaceId, key)` when the workspace id is
  already resolved.
- Use `requireContactsAccess(workspaceId)` for contacts pages. Contacts access is
  compound: `contacts || onlyAssignedContacts`.
- New guarded top-level sections should be added to `PERMISSION_NAV` in
  `apps/builder/src/lib/auth/permission-routes.ts` and to the sidebar filter in
  `apps/builder/src/components/app-sidebar.tsx`.
- Automation's child sections (Flows, Comments, Keywords, Sequences, Triggers,
  Webhooks) are not separate sidebar items: they are declared, with a permission
  each, in `apps/builder/src/features/automation/lib/automation-menu.ts`.
- Guard URL-equivalent route groups independently. For example, if both
  `products` and `(e-commerce)/products` can render product pages, both layouts
  need the ecommerce guard.

Existing examples:

- `apps/builder/src/app/space/[workspaceId]/dashboard/(analytics)/page.tsx` gates analytics
  access and additionally reads the member's raw `permissions` (via
  `getCurrentUserAndTargetWorkspace`) to decide whether to show the "add
  channel" card (`allowAddNew`, gated on `superAdmin`). Read the raw
  permissions object directly — instead of `requireWorkspacePermission` — when
  a page needs more than a pass/fail gate.
- `apps/builder/src/features/workspaces/components/workspace-status-switch.tsx`
  reads the raw member permissions on the home page, threads a `canManageStatus`
  boolean down from the list, and disables the toggle for non-super admins
  instead of failing after a click.
- `apps/builder/src/app/space/[workspaceId]/broadcasts/layout.tsx` gates
  broadcasts with `resolveGuardedWorkspaceId(params, "broadcast")`.
- `apps/builder/src/app/space/[workspaceId]/contacts/page.tsx` gates contacts
  with `requireContactsAccess(workspaceId)`.
- Channel create/edit surfaces outside the superAdmin-gated settings tree are
  gated on `superAdmin` directly: `apps/builder/src/app/(no-sidebar)/channels/create/page.tsx`
  (when a `workspaceId` query param is present) and the Threads, Zalo and TikTok
  start route it redirects to (`.../channels/create/[channel]/route.ts`,
  via `redirectToProviderConsent`, which also re-checks channel visibility),
  `apps/builder/src/app/space/[workspaceId]/messengers/[id]/layout.tsx` (via
  `resolveGuardedWorkspaceId`), and the instagram/webchat edit and
  webchat-create pages (via `requireWorkspacePermission`).
- WhatsApp is split in two:
  `.../(integrations)/whatsapps/[id]/layout.tsx` requires membership only
  (`resolveMemberGuardedWorkspace`, which returns `canManage`) so every member
  can open the Meta Business Agent tab, while
  `.../whatsapps/[id]/(admin)/layout.tsx` gates every settings tab on
  `superAdmin`. A new admin-only WhatsApp route must go under `(admin)/`; the
  inventory in `apps/builder/__tests__/channel-route-guards.test.ts` fails if a
  page or route is added directly in `[id]/`.

## Contact data scoping

Contacts have two extra permission dimensions:

- `onlyAssignedContacts` restricts the member to contacts whose conversation is
  assigned to the current user.
- `emailAndPhone` controls whether contact email and phone fields can be read,
  searched, or exported.

Before returning or mutating contact data, resolve a contact permission scope
from `apps/builder/src/features/contacts/permissions.ts`:

```ts
const scope = await resolveContactPermissionScope(workspaceId)
const accessScope = await requireContactPermissionScope(workspaceId)
```

- Use `resolveContactPermissionScope()` when the caller can return a not-found or
  empty result for unauthorized access.
- Use `requireContactPermissionScope()` in mutations and authenticated APIs that
  should raise a domain error when the member cannot access contacts.
- Thread `scope.restrictToAssignedUserId` into database filters through
  `conversation.assignedUserId`.
- If `scope.canViewEmailAndPhone` is false, return `email: null` and
  `phoneNumber: null` using `maskContactEmailAndPhone()`.
- `maskContactEmailAndPhone()` also hides the channel identifier
  (`ContactInbox.sourceId`, set to `""`) of any `contactInboxes` the contact
  carries, for the channels whose id IS a phone number or an email address
  (`CONTACT_INFO_IDENTITY_CHANNELS` in `@chatbotx.io/utils/contact-identifier`:
  WhatsApp, voice, smtp). A payload that lists contact inboxes outside a
  contact object (the conversation list and `findConversation`) calls
  `maskContactInboxIdentifier()` per row, driven by the same permission. Other
  channels' ids (a Messenger PSID, a Telegram id) are not contact info and stay.
  Server-side sending, calling and matching keep reading the real value.
- If `scope.canViewEmailAndPhone` is false, do not include `email` or
  `phoneNumber` keyword search clauses. A member without PII access should not be
  able to infer hidden values through search results.

Existing examples:

- `apps/builder/src/features/contacts/queries/list-contacts.queries.ts` applies
  assigned-contact scoping and removes PII keyword clauses.
- `apps/builder/src/features/contacts/queries/get-contact.query.ts` verifies the
  assigned user before returning a single contact and masks email and phone when
  needed.
- Contact server actions and authenticated contact APIs call
  `requireContactPermissionScope()` before mutating contact-owned data.

## Contact exports

CSV export crosses the builder-worker boundary, so the job payload must carry
the already-resolved permission scope explicitly.

- `apps/builder/src/features/contacts/actions/export-contacts.action.ts`
  resolves the contact permission scope before enqueueing the export job.
- `canExportEmailAndPhone` is required in
  `packages/worker-config/src/queues/default/index.ts`. Do not make it optional
  or default it to true.
- Pass `restrictToAssignedUserId` when the member has assigned-only contact
  access.
- Strip PII fields in the builder before enqueueing and again in the worker with
  `stripContactPIIFields()` from `@chatbotx.io/worker-config/contact-pii`. The
  "Contact ID" column is the first inbox's channel id: the worker blanks it for
  the phone and email channels with `maskContactInboxIdentifier()` when
  `canExportEmailAndPhone` is not true.
- The worker's export filter in
  `apps/worker/src/default/handlers/export-contacts.ts` must mirror the builder
  contact list filter: workspace id, optional keyword and contact filter,
  assigned-user scope, and no email or phone keyword clauses when PII export is
  denied.

Treat an omitted or non-true `canExportEmailAndPhone` value as denied. This keeps
old or malformed jobs from failing open.

## Conversions

The Conversions section (`docs/conversions.md`) has one read rule and several write
rules, all built from the predicates above and the helpers in
`apps/builder/src/features/conversions/lib/{access,caller-scope}.ts`.

| Surface | Rule |
|---|---|
| Layout and pages | `requireConversionsReadAccess`: `analytics`, `conversions` or `superAdmin`; otherwise 404. |
| Private reads (`conversionsAPI`) | `workspaceConversionsReadMiddleware` (403). Reads are not contact-scoped: event items carry only the contact id, name and how it matched. Email and phone are included only when the member's `emailAndPhone` permission allows it, never from client input. |
| Writes (send, retry / resend, test sends, imports, rules, settings) | `conversionsActionClient` (the `conversions` key). `…AllowExpired` variants are only for deleting a rule and stopping an import (invariant 14). |
| Connect, disconnect, dataset, Page-wide test code, custom connection | `superAdmin`. |

Contact reach on writes (`caller-scope.ts`): an event that names a contact goes through
`contactAccessGuardFor` (outside the scope = the same 404 as a missing contact);
retry / resend of a contact-less event and offline sends need only "not limited to
assigned contacts" (`assertNotLimitedToAssignedContacts`); imports match every contact
and need unrestricted reach (`assertFullConversionsScope`); a limited member must name
the customer in a test send (`mayPickSampleContact`); an order number needs `ecommerce`
(`assertMayReportOrders`). The event detail's Retry / Send as new actions are offered only
when the server would accept them (`limitActionsToCallerScope`). These rules belong to
the browser actions and private reads. The public Conversions API is workspace-level:
tokens and MCP OAuth carry no member, so none of them apply, and a mobile member session
gets 403 on every Conversions route (none is in `MOBILE_MEMBER_ROUTES`; no member scope
grants `ads`; pinned in `conversions-public-api.test.ts`). A future allowlisted route would
have to delegate to these same `caller-scope.ts` predicates.

Tests: `apps/builder/__tests__/conversions-caller-scope.test.ts`,
`apps/builder/__tests__/conversions-public-api.test.ts`.

## Workspace-token APIs

Workspace-token APIs authenticate by workspace API token, not by the current
workspace member. Do not assume member-scoped contact permissions apply there.
When adding a workspace-token surface that returns contacts or contact-derived
data, make the intended scope explicit in the API contract and tests.

Tokens carry their own two authorization axes — a `permission` level
(`full` / `read_only`) and a resource-area `scopes` allow-list enforced via
`workspaceTokenAuthAPIForScope("<scope>")`. Managing tokens (create/revoke)
requires the caller to be a workspace `superAdmin`. See
[workspace-api-tokens.md](./workspace-api-tokens.md) for the full model.

## Change checklist

When adding or changing a guarded workspace feature:

1. Add the server-side route/page/layout guard.
2. Update `PERMISSION_NAV` and sidebar filtering if the feature appears in main
   navigation (Automation's child sections: `automation-menu.ts`).
3. For contact data, resolve and thread `ContactPermissionScope` through every
   query, mutation, API, and worker job that can read or write contacts.
4. Mask or remove contact email and phone everywhere `emailAndPhone` is denied,
   including search filters and export fields.
5. Add or update tests for fail-closed behavior, `superAdmin` bypass,
   assigned-only scoping, and PII masking.

Useful tests:

- `apps/builder/__tests__/section-permission-action-clients.test.ts`
- `apps/builder/__tests__/workspace-permission-middleware.test.ts`
- `packages/business/__tests__/workspace-member-permissions.test.ts`
- `apps/builder/__tests__/workspace-permission-routes.test.ts`
- `apps/builder/__tests__/require-workspace-permission.test.ts`
- `apps/builder/__tests__/channel-route-guards.test.ts`
- `apps/builder/__tests__/contacts-route-guards.test.ts`
- `apps/builder/__tests__/contacts-permissions.test.ts`
- `apps/worker/__tests__/export-contacts-where.test.ts`
