# Push notifications

Mobile push delivery via the **Expo Push Service**. A mobile client (Expo/React
Native) registers a device token; the `notification` BullMQ queue/worker sends
push notifications for new inbound messages and conversation assignment.

## Architecture

```
receiveMessage (integration worker)
  → notificationQueue.add(notifyIncomingMessage)
  → notification worker (src/notification/worker.ts)
    → resolveRecipientUserIds
    → deviceTokenService.findByUserIds
    → buildNotificationContent (localized title/body)
    → group tokens by expoProjectId, then chunk
    → expo.sendPushNotificationsAsync
    → prune stale/invalid tokens
```

Conversation assignment (`conversationService.updateAssignment`) enqueues
`notifyConversationAssigned` directly, guarded so the assigning user is never
notified about their own assignment (`assignedUserId !== assignedBy`).

See `docs/request-workflow.md` for the sequence diagram.

## `UserDeviceToken` lifecycle

- **Register** — `PUT /users/me/device-tokens` (`apps/builder/src/features/device-tokens/api/private.ts`).
  Upserts on `token` (globally unique — a token moves between users across
  re-logins on the same device, so it is not scoped per-user at the DB level).
  Requires workspace membership when `workspaceId` is provided (403 otherwise).
- **Unregister** — `DELETE /users/me/device-tokens`. Scoped by both `token`
  and the caller's `userId` — one user cannot delete another's token.
- **Stale-token pruning** — when Expo reports a delivery ticket with
  `details.error === "DeviceNotRegistered"`, or a token fails
  `Expo.isExpoPushToken` format validation, it is deleted via
  `deviceTokenService.deleteByTokens`.

## Several apps on one server

One server can serve several mobile apps, each its own Expo project, and one
recipient may use more than one of them. Expo rejects a request that mixes
projects (`PUSH_TOO_MANY_EXPERIENCE_IDS`), and the SDK's
`chunkPushNotifications` splits by count only.

- The app sends its Expo project id as `expoProjectId` (optional) when it
  registers a token: `PUT /v1/me/device-tokens` on the public API, or the
  session RPC procedure `deviceTokensAPI.registerDeviceTokenAPI`, which is
  served under `/rpc` only and has no REST route. It is stored in `UserDeviceToken.expoProjectId`.
- `deliverPushToUsers` (`apps/worker/src/notification/lib/deliver-push.ts`)
  groups tokens by `expoProjectId` and chunks each group separately. Tokens
  without one (old app builds) form their own group.
- **A second app must send `expoProjectId` from its first release.** A token
  registered without it joins the old-build group, next to tokens of the first
  app, and Expo then rejects that whole request.
- A failed chunk does not stop the others. When only some chunks fail, the
  failed ones are sent once more after about 2 seconds; a chunk that fails again
  is logged as an error with its `expoProjectId` and its notifications are
  dropped. The job is not retried, since that would send the delivered chunks
  twice. When every chunk fails, the job fails and BullMQ retries it.
- Registering a token again updates `expoProjectId`. A registration without the
  field keeps the stored value.
- **Deploy order:** migrate the database, then deploy the builder and the
  notification worker, before releasing a second app that shares the server.

`EXPO_ACCESS_TOKEN` is one value for all projects. With enhanced push security
on, that token needs access to every app's Expo project.

## Recipient resolution

`resolveRecipientUserIds` (`apps/worker/src/notification/handlers/send-push.ts`):

- `notifyConversationAssigned` → the assigned user only.
- `notifyIncomingMessage` → the conversation's assigned user if set, else every
  workspace member (unassigned conversations fan out to the whole workspace —
  noisy for large workspaces but acceptable for v1).
- An optional `excludeUserId` on the job payload filters the acting user out
  of the recipient list — used when a channel's echo/coexist sync can
  round-trip an agent's own outbound reply back as an "incoming" message.
  Optional because most channels have no way to identify the sending user.

- `notifyAiCredit` → the wallet owner only; see "AI credit alerts" below.

## Content localization

`buildNotificationContent` (`apps/worker/src/notification/lib/build-notification-content.ts`)
resolves copy from `apps/worker/src/notification/lib/strings.ts`, keyed by
`Workspace.language`. `resolveLocale` falls back to `en` for any language not
in the string table.

## Env vars

| Var | Purpose |
|-----|---------|
| `EXPO_ACCESS_TOKEN` | Optional. Only needed if Expo's "enhanced push security" is enabled on the project; unauthenticated requests work otherwise. |
| `EXPO_PUSH_ENABLED` | Kill switch, default `true`. Accepts `z.stringbool()` values (`"true"`/`"1"`/`"yes"`/`"on"` vs `"false"`/`"0"`/`"no"`/`"off"`) — unlike FCM, Expo needs no credential to send, so there is no natural "unset = disabled" signal; operators flip this explicitly. |
| `NOTIFICATION_WORKER_CONCURRENCY` | BullMQ worker concurrency, default `10`. |

When disabled, `getExpoClient()` (`apps/worker/src/notification/lib/expo.ts`)
returns `null` and `sendPushForNotificationJob` returns early — the job still
completes successfully, it just sends nothing.

## Composed posts (`postFailed`, `postNeedsReview`)

Two member notification types, toggled in the member settings next to "New
order": `notificationTypes.postFailed` and `notificationTypes.postNeedsReview`.
`announceSettledTarget` (`packages/business/src/social-post/notify.ts`) enqueues
`notifyPostFailed` / `notifyPostNeedsReview` after a target's `failed` /
`needsReview` result is stored; the job id is `social-post-<action>-<targetId>-<attempt>`.
`notifyPostTarget` (`apps/worker/src/notification/handlers/notify-post-target.ts`)
sends to members with the type on and the Posts (`broadcast`) permission, with a
localized title (`strings.ts`) and the destination name and error as the body.
Rows stored before these keys have none, which counts as off. See `docs/posts.md`.

## Publishing connections (`publishConnection`)

A third post-related member notification type. `announcePublishConnectionAttention`
(`packages/business/src/publish-destination/notify-attention.ts`) enqueues
`notifyPublishConnection` when a destination's token is rejected, a TikTok login
needs reauth, a publishing permission is missing, or the destination is paused
by the circuit breaker; `notifyPublishConnection` sends to members with the type
on and the Posts (`broadcast`) permission. See `docs/posts.md`.

## AI credit alerts (`notifyAiCredit`)

The wallet owner is told when a debit takes their AI credit balance (monthly
plus lifetime) from 500 or more to below 500 (`low`), or to zero or less
(`exhausted`). One debit raises one alert at most. Not a member setting: it
always goes to the owner.

- **Trigger:** `settle()` (`packages/business/src/ai-platform/charge-service.ts`)
  calls `announceAiCreditDebit` (`credit-alert.ts`) after the debit committed,
  without waiting for it, so the alert itself never slows or fails a debit. With
  the queue down the alert may be lost. Credit lost without spending (an expired top-up, a
  refund, a lost plan) does not pass through `settle()` and raises no alert.
- **Once per 24 hours:** each owner, alert and channel holds a `SET NX` claim
  (`ai-credit-alert:<alert>:<channel>:<ownerId>`). Push and email are separate
  jobs, so retrying one never repeats the other. The claim is given back only
  when queueing fails or the job's last attempt fails.
- **Rejected AI key (`keyRejected`):** the same job tells the workspace owner
  when a provider rejects the workspace's own key: chat, image, embedding
  (`createOwnKeyFetch`, `packages/ai/src/server/own-key-fetch.ts`) and AI Router
  (`assertDecisionResponseOk`). Its claim is per workspace and key
  (`ai-credit-alert:keyRejected:<channel>:<workspaceId>:<keyId>`). ElevenLabs,
  Seedance, and Muse transcription and segmentation calls are not reported.
  **Deploy order:** upgrade the notification worker before the builder and the
  other workers. An old notification worker words a `keyRejected` job as "AI
  credits have run out".
- **Retries:** 8 attempts with exponential backoff from 30 seconds, about an
  hour in all, so a short SMTP outage, or an Expo outage that fails every chunk,
  does not lose the alert. When only some push chunks fail, those get one
  in-place retry instead of the 8 job attempts.
- **Email sender:** `resolveTenantSmtp` picks the SMTP by the recipient's
  `User.tenantId`. The root tenant uses the platform SMTP. A reseller's customer
  is emailed only through the SMTP credential the reseller entered, under the
  reseller's name, logo and active custom domain; with no such credential or no
  active domain they get the push only. No part of that email falls back to the
  platform's name, logo or address.
