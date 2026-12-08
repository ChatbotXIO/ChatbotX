# WhatsApp connect transport

The old embedded signup opened a popup and relayed the authorization code with
`window.opener.postMessage`. On Android Chrome, Meta can open the callback in a
new tab whose opener is not the ChatbotX tab, so the code never reaches the
connect form. The builder now starts the dialog in the same tab and completes
it on the server.

## Flow

1. Connect, reconnect and Conversions API (CAPI) navigate to
   `/channels/create/whatsapp/start` in the current tab. The server checks the
   actor and workspace access, resolves the credential owner, and creates a
   `ConnectSession` with purpose `connect`, `whatsapp_reconnect` or `capi`.
   It freezes the intent, return path, `originHost` and `platformOwnerId`.
   Starting another WhatsApp attempt cancels that actor's pending WhatsApp
   sessions in the same workspace; other actors' sessions are left alone.
   If the start fails before Meta (owner blocked, missing settings, session
   cap, workspace plan limit), every flow goes back to its own page with `connectError=`, which shows
   the reason as a toast: connect returns to the WhatsApp card with its
   `connectExisting` choice and, before a workspace exists, a template share
   page's `fromTemplate=1`.
2. The session has a single-use nonce (only its hash is stored), and Meta's
   `state` is `{sessionId}.{nonce}`. The dialog uses the credential's
   `config_id`, v4 `extras`, and `featureType` for coexist onboarding. Reconnect
   and CAPI request `auth_type=rerequest`; CAPI uses its own config ID.
3. Meta returns to `/integrations/whatsapp/callback` on the credential's
   registered origin: the broker for inherited credentials or the custom
   domain for a tenant-owned credential. If needed, the callback relays the
   request to the stored `originHost` after validating the target.
4. The callback checks the actor, atomically claims the unexpired session
   (`claimCompletion`: the claim gets a 30-minute deadline and is never
   released back to `pending`), rechecks the `superAdmin`
   permission the start route required, and calls the existing connect,
   reconnect or CAPI core. The core resolves the
   credential using the frozen `platformOwnerId` and exchanges the code on the
   server using the credential's registered `redirect_uri`. Workspace access is
   checked again. Completion stores the client-safe outcome in
   `ConnectSession.providerResult`; the WhatsApp signup session still owns any
   subsequent number picker. Failures can also store a safe result.
5. The callback redirects to the flow's return page with
   `connectSession={id}`. A duplicate callback (a reload while the code is
   exchanged) cannot claim the session; it waits up to 30 seconds for the
   claiming request to settle, then redirects the same way. A return page
   restores nothing while the session is still `authorized`, so a reload shows
   the real result once it lands. The page loads the recent result scoped to the actor
   and workspace, and the existing client handler applies it once per mount and
   removes the parameter. Connect restores the normal picker or post-connect
   stages; CAPI restores its toast and refreshes the destination data.
   CAPI returns to the Conversions page it started from, as the Messenger and
   Instagram connects return to the page URL: the button sends the page query
   as `returnQuery`, and the start route keeps only the flow's allow-listed
   parameters (`destination`, `step`, `edit`, `classification`, `q`, each at
   most 200 characters). The wizard or Edit dialog reopens over the same
   drawer or table; a success moves the wizard to the first unfinished step,
   a failure only reloads the data. A failed
   completion shows the same message the old in-page action showed: a
   client-facing error's own message, otherwise the generic one.

The transport does not change coexist logic, number selection, connect outcomes,
permission and quota gates, manual System-User-token connect, or the encrypted
user authorization backup.

## Security and lifetime

The new OAuth transport never sends the provider access token to the browser;
the authorization code appears in the callback URL and is exchanged server-side,
not passed to the client handler. The nonce is single-use and the pending
session expires after 10 minutes. The start and completion paths bind the actor
and workspace and recheck access; result retrieval is actor- and workspace-scoped
and limited to results created within 24 hours. WhatsApp sessions are hidden
from generic Connection session endpoints. The public purpose enum is unchanged;
`capi` and `whatsapp_reconnect` are internal session purposes.

## Legacy popup relay

The callback still accepts base64-JSON state for dialogs opened before deploy.
It serves the old relay page, validates the destination origin and posts the
result to `window.opener`. If there is no opener or posting throws, it shows
“Return to ChatbotX and try again.” Remove this compatibility path only after at
least one session TTL (10 minutes) past the last deployment serving the old
builder, allowing in-flight dialogs to expire.

For removal, in `apps/builder/src/app/integrations/whatsapp/callback/route.ts`
delete the legacy branch after `CONNECT_SESSION_STATE_PATTERN` dispatch, the
`relayHtml` function, its escaping helpers/constants and relay response headers,
and imports used solely by that branch; reject non-session state instead. In
`libs/embedded-signup.ts`, remove `decodeOAuthState` and the relay outcome
types and helpers once their remaining callers and tests are removed or
updated. Also remove the legacy `libs/oauth-relay.ts` and its tests
when no callers remain; check references before deleting shared symbols.

## Deployment and rollback

Apply the `20261208123644_whatsapp_connect_session` migration **before** new
builder code serves traffic. It adds nullable JSONB
`ConnectSession.providerResult` and adds `capi` and `whatsapp_reconnect` to the
purpose check constraint.

On rollback, keep the schema additions while new-code sessions may still be in
flight. An old builder cannot complete the new session-state callback, so let
those sessions expire or restart them after rollback. Before reverting a purpose
constraint or dropping `providerResult`, account for existing rows using the new
purposes and the loss of stored results; do not remove the schema while new
builder instances are running.

## Troubleshooting

- **Callback never reached:** check the proxy access log for a request to
  `/integrations/whatsapp/callback` on the registered credential origin. If
  absent, investigate the Meta dialog, registered redirect URI and routing.
- **Callback reached but failed:** inspect the workspace's `ConnectSession`
  `status` and `errorCode`, and correlate its ID with the two log messages from
  `session-callback.ts`: warn `Failed to claim WhatsApp authorization` and error
  `WhatsApp callback failed`. A denied dialog is cancelled; provider errors or
  a missing code can fail without either log line. Invalid state can return 404 before a claim; an expired or already claimed
  session cannot be claimed, and an actor mismatch fails the pending session.
- **Connected but UI not refreshed:** inspect the session result and browser
  URL. The client must receive an eligible recent result to remove
  `connectSession` and run its handler. For reconnect, check the purpose mismatch
  above; refresh the settings page to reload the actual channel state. For CAPI,
  check the destinations page and its conversion-query invalidation.

## Tests

Relevant coverage includes `apps/builder/__tests__/whatsapp-connect-session-start.test.ts`,
`whatsapp-connect-session-callback.test.ts`, `whatsapp-connect-navigation.test.ts`,
`whatsapp-connect-card.test.tsx`, `whatsapp-connect-result-schema.test.ts`,
`whatsapp-embedded-signup.test.ts`, `whatsapp-oauth-callback-outcome.test.ts`,
`whatsapp-oauth-relay.test.ts`, `whatsapp-reconnect-restore.test.tsx`,
`whatsapp-capi-page-restore.test.tsx` and `whatsapp-capi-result.test.tsx` in the
same directory. Session and actor isolation are covered by
`packages/business/src/connect-session/__tests__/service.test.ts`,
`packages/database/__tests__/connect-session-cancel-pending.test.ts` and
`packages/database/__tests__/integration/connect-session-isolation.test.ts`.
