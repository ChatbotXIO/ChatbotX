# Account deletion

A user confirms account deletion by typing `DELETE` in the builder or by sending `{ "confirmation": "DELETE" }` to `DELETE /v1/me` with a mobile bearer token.

The request is idempotent. It schedules every owned workspace for its existing 24-hour deletion window, removes the user's memberships, ends web sessions, deletes mobile refresh and device tokens, revokes OAuth and Better Auth account tokens, and clears the encrypted provider-authorization backup (`User.connectionAuthorizations`) in the same transaction, including on a repeated request. A reseller tenant owner can self-delete too, and deleting the reseller deletes every sub-account of its tenant:

1. The request suspends the owner's `Tenant` inside the request transaction (`tenantRepository.setStatusByOwner(…, "suspended", tx)`, re-run on repeated requests; caches are busted after commit), so sub-accounts lose sign-in immediately.
2. The `purgeDeletedUsers` sweep first calls `userService.requestTenantSubAccountDeletions` (batch of 100). It finds users of a tenant whose owner has a deletion request and who have none themselves (`userRepository.listTenantSubAccountsAwaitingDeletion`), and schedules each through the same path as a self-request with the owner as actor. One failing user is logged and skipped. Sub-accounts then follow the normal 24-hour purge.
3. The owner is purged last. While the tenant still has sub-accounts or workspaces, `purgeDeletedUser` postpones the owner by one hour and returns `pending`. When none remain, one transaction re-locks the owner, deletes the owner's `Account` rows, deletes the `Tenant` (custom domains, help items and template-store rows cascade), then deletes the user. If the user delete does not apply, the whole transaction rolls back. After commit, the tenant, owner, help-item and custom-domain caches are busted (`tenantService.invalidateDeletedTenant`, best effort).

## Billing on cloud

Billing lives in the enterprise control plane (separate database, no foreign key to `User`), so deleting the user alone would leave the Stripe subscription charging, the platform `Subscription` row counted as active, and webhooks skipped. On cloud (`NEXT_PUBLIC_EDITION=cloud`), and on an Enterprise deployment that bills its users:

1. After the request commits, `userService` enqueues `closeBillingForDeletedUser { userId }` on the BullMQ `quota` queue (best effort; a failed enqueue never fails the request). The job id is `closeBilling-<userId>` and it is removed on finish, so each user has at most one pending job while the hourly purge retry can still enqueue again. Sub-accounts get the same job when the sweep schedules them.
2. The enterprise quota-worker cancels the user's subscription **immediately, without refund** (Stripe: final invoice for un-invoiced metered usage, no proration; lifetime and manual grants: ended locally), and, only on a job with `purgeDue: true`, then calls `userService.markBillingClosed`. The request-time job cancels but never stamps: the stamp is kept once written, so stamping early would let a subscription created during the grace period (late checkout, admin grant, redemption) survive the purge. The purge gate sends `purgeDue: true`, and that run cancels anything created since, then stamps. The flag is explicit because the gate postpones `scheduledDeletionAt` right after enqueuing, so the worker cannot infer "due" from it. The OSS side never skips the step from `UserQuota.planStatus`: it is a synced copy that can be stale, and a trial can be a Stripe `trialing` subscription with a card attached. Every user, free or paid, is therefore purged one worker run after the purge is due. `userService.markBillingClosed` stamps `User.billingClosedAt` (first stamp kept, only on a user who asked for deletion).
3. `purgeDeletedUser` checks the stamp last, after every other gate (owned workspaces, reseller dependents, reference drain) has passed and immediately before the final delete, so nothing created while those gates postpone the purge escapes the cancel. While it is missing, it re-enqueues the job with `purgeDue: true`, postpones the user one hour and returns `pending`. The usage counters (`UserQuota`) and a reseller's Stripe key (`Credential`) cascade with the user, so billing must close before the purge. Because a reseller owner is purged after all sub-accounts, their subscriptions on the reseller's Stripe account are canceled while the key still exists.

**Deploy order:** the enterprise quota-worker must have a handler for `closeBillingForDeletedUser` first. Deploy it before (or with) this OSS change. Until then cloud purges stay pending, which is safe. On Enterprise the gate applies while the license carries `billing`, and, once it no longer does, to users whose `UserQuota.planStatus` is set (the billing worker published a plan, so a subscription may still be charging). The worker must keep running for those deletions to finish. Other editions skip the gate.

`User.deletionRequestedAt` and `User.scheduledDeletionAt` make the request durable. The schedule worker processes a bounded batch of due users every 30 minutes. It drains 5,000 user references at a time (conversation assignees, audit authors, note authors, and participants) in short transactions before deleting the user. If the drain needs more time, the worker records the user as pending and retries. On failure, it postpones the next attempt one hour. If a canceled owned workspace is discovered, it is rescheduled and deletion remains pending.

The mobile browser handoff consumes its code once within 60 seconds, creates a normal browser session, and redirects to `/account/delete`. The browser session's cookie cache lasts at most five minutes. It redirects a missing, expired, reused, or pending-deletion account to the appropriate sign-in or requested-deletion page without creating a session.

Contact notes remain after a user is deleted, including notes in other workspaces; their `createdById` is set to `null`.

Pending-deletion users cannot create web sessions or receive mobile access/refresh tokens. Existing mobile access tokens are rejected by the mobile principal resolver.

Do not run `db:migrate` automatically. Apply the generated account-deletion migration only after explicit approval.

A reseller can also schedule deletion of a single sub-account (`userService.requestSubAccountDeletion({ actorId, userId })`, same lifecycle, with the reseller as actor). The service enforces the scope: the actor must own a tenant (403 otherwise), the user must belong to it (404 otherwise, checked on the locked row), and self-removal is refused. `userService.getSubAccountRemovalOverview({ actorId, userId })` applies the same checks and returns the sample and total of the sub-account's workspaces for the confirmation dialog.

A platform admin can schedule deletion of one root-tenant user (`userService.requestUserDeletionByAdmin({ actorId, userId })`, same lifecycle, with the admin recorded as the requester). The service does not check that `actorId` is a platform admin: the caller must authorize it first. The caller must also run the call inside `withAuditContext` from `@chatbotx.io/business/audit`: that import also registers the audit recorder, without which the workspace audit records are dropped, and the context supplies the request's IP, user agent and source. These are refused with nothing changed:

| Target | Status | Code |
|---|---|---|
| The actor themself | 403 | `forbidden` |
| No such user, or a user of another tenant (a reseller's sub-account) | 404 | `notFound` |
| Owner of a reseller tenant | 409 | `accountOwnsTenant` |
| Platform admin | 409 | `accountIsPlatformAdmin` |
| User already pending deletion (a repeat would not record the new requester) | 409 | `accountDeletionPending` |

All but the first are checked under the user row lock, in the request transaction. They hold at request time only: a `Tenant` or `PlatformAdmin` row added after the request commits does not stop the deletion, and the purge removes it with the user.
