# Messenger Pages connected with a System User token

A Facebook Page can be connected by pasting a Meta **System User** token instead of using Facebook Login. Meta never refreshes such a Page token, so these Pages are marked `loginType: "systemUser"` in their auth metadata and are handled as manual-token channels (shared UI in `apps/builder/src/features/channel-connect/`).

- Public API: `messengerChannels.connectWithSystemUserToken` (`POST /v1/messenger-channels/system-user/connect`) and `messengerChannels.updateSystemUserToken` (`POST /v1/messenger-channels/{id}/system-user-token`, with `dryRun`). The builder uses the same functions, plus private helpers for the token check and the Page picker.
- Code: `integrations/messenger/src/apis/system-user.ts`, `packages/connections/src/meta-token-match.ts`, `messenger-system-user.ts` (token update) and `messenger-system-user-connect.ts` (preview, connect and the picker session: the same functions for the builder and the public API), `apps/builder/src/features/integration-messenger/` (`lib/system-user-connect.ts` is the wiring, `lib/own-meta-app.ts`).

## Matching the token to an app

Only the token is pasted. It is inspected with `debug_token` against each candidate app, in this order: the platform's Messenger app, then the workspace owner's own Meta app. The app that Meta says issued the token is the one the Pages bind to; an app that matches none is refused with `metaTokenForAnotherApp` naming it. An account that holds no app at all (no platform Messenger credential, no own app) gets the same refusal, so the owner can add the token's app as the first one; a token Meta cannot read is `metaTokenInvalid`, an outage `connectionProviderUnavailable`.

## The owner's own app

When the token belongs to an app ChatbotX does not hold and the person is the workspace owner on the cloud edition, that app is saved automatically as the owner's own Messenger credential:

- It is saved by its app id alone, **with no App Secret** (as WhatsApp's manual connect does). Its auth is stored with the explicit `noClientSecret: true` marker; `authValueSchema` rejects an empty secret without it, so no other OAuth2 channel is loosened. Token health checks for such an auth probe the token itself instead of `debug_token`.
- A verify token is generated on first save. Only the owner sees it, and it is masked by default with a reveal button.
- Its webhook is `/integrations/messenger/webhook/c/<credentialId>` on the tenant's origin (the white-label reseller's domain when there is one). Because there is no secret, the route **accepts unsigned POSTs**. It only delivers events to that owner's Pages of that app, so a forged body cannot reach anyone else's Pages.
- The builder's token check and the public `connectWithSystemUserToken` apply the same rule (`canManageOwnMetaApp`): the app is added only when the call acts as the workspace owner on the cloud edition (the builder session, an owner's account API token or MCP connection). A workspace API token acts as no one (any super admin can mint one), so it never adds an app and gets `metaTokenForAnotherApp`. The public response never carries the verify token.
- Members who are not the owner, and self-hosted installs, never see or change it.

## Token lifecycle

There is no automatic refresh. When a token is revoked or expires, the Page reports the problem in its health view and the person uses **Update token** (or `updateSystemUserToken`), which replaces the token on every Page the new token reaches, after the same app and System User identity checks. A dry run reports what would change without writing.
