# Instagram integration

ChatbotX supports two authentication modes through the same `instagram`
provider:

- **Instagram Login** (legacy/direct): leave the Unified Login configuration
  ID empty. ChatbotX uses `instagram.com/oauth/authorize` and the existing
  Instagram token refresh flow.
- **Meta Unified Login**: set the optional Unified Login configuration ID.
  ChatbotX uses Facebook Login for Business, discovers
  `assigned_instagram_accounts`, and lets the user select one or more returned
  professional accounts.

Existing direct-login credentials keep their previous behavior when the new
field is empty.

## Moving an existing installation to Unified Login

Channels connected before the switch keep working on the old Instagram app:

- **Reconnect** of a channel connected by direct Instagram Login keeps that
  login and uses the Instagram App ID and secret stored on the channel itself,
  so its existing Meta app needs no change. A Unified Login channel, or a
  direct one with no stored app, reconnects through Unified Login.
- **Webhooks** of those channels are still signed by the old Instagram app.
  Enter its secret in the optional **Instagram Login app** group;
  ChatbotX accepts a webhook signed by either secret. Leaving the secret blank
  on a later save keeps the stored value; clearing the Unified Login
  configuration drops the whole group.

## Offering both logins

With a Unified Login configuration ID set, the optional **Instagram Login app**
group (`legacyClientId` + `legacyClientSecret`) keeps the old Instagram app
available for new connections too. When both are filled, the Add Instagram
dialog offers three options:

| Option | Login | App used |
| --- | --- | --- |
| Connect with Meta Business | `unified` (Facebook Login for Business) | Meta App ID / secret |
| Login with Instagram | `direct` (`instagram.com/oauth`) | Instagram Login app |
| Instagram via Facebook Page | `instagram-facebook` credential | Page token |

Without the Instagram Login app only Unified Login is offered; without a
configuration ID only direct Instagram Login is. The chosen login travels as
`?login=direct|unified` to `/channels/instagram` and as `config.loginType` on
the public `connections.create`. The OAuth callback recovers it from the
session's stored authorize URL (`facebook.com` = unified, `instagram.com` =
direct), so no database column is needed. Asking for a login the platform does
not offer fails with `instagramLoginUnavailable`.

## Meta Unified Login setup

In **Admin → Platform credentials → Instagram**, configure:

- Meta App ID and App Secret;
- webhook verify token;
- Graph API version; and
- Unified Login Configuration ID (`config_id`).

Configure the Meta login with this callback URL:

```text
https://<chatbotx-host>/integrations/instagram/callback
```

Configure the Instagram webhook object with:

```text
https://<chatbotx-host>/integrations/instagram/webhook
```

Subscribe the app-level webhook to the fields used by the installation,
including `messages`, `messaging_postbacks`, `message_reactions`, `comments`,
and `live_comments`. ChatbotX separately registers those fields on each
selected account through `subscribed_apps`; both levels are required.

The Unified Login configuration must issue a **Business Integration System
User token**, not a user access token. ChatbotX deliberately does not pass this
token to the legacy `ig_refresh_token` endpoint. Configure a non-expiring
system-user token for this implementation. Expiring system-user tokens require
rotation support that this integration does not currently implement; if such a
token expires, reconnect the account after updating the Meta configuration.

The required permissions depend on the enabled features and include
`instagram_business_basic`, `instagram_business_manage_messages`, and
`instagram_business_manage_comments`. Live use outside app-role accounts may
also require App Review, Advanced Access, and Business verification.

## Agent/API connection behavior

`connections.create` returns an OAuth URL. After the person completes Meta's
dialog, a session with exactly one selectable Instagram account completes
automatically. A session with multiple selectable accounts moves to
`awaiting_selection`; call `connectSessions.get` and then
`connectSessions.connectTargets` with the chosen target IDs.
