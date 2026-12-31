# Zalo OA webhook

How ChatbotX checks that a Zalo OA webhook event comes from Zalo. Code: `integrations/zalo/src/handlers/webhook.ts`, `_webhookSecretProof` in `packages/business/src/platform-credential/service.ts`, form in `apps/builder/src/features/platform-credentials/zalo`.

## Setup

1. Save the App ID and App Secret in the Zalo credential. The OA Secret Key can stay empty.
2. In Zalo Developers, open the app, then Webhook, and save the webhook URL the card shows. Zalo sends a test event and needs a 200.
3. Zalo now shows the **OA Secret Key** on that page. Paste it into the credential.
4. Message the OA, then reload the page: the key shows "Verified".

After you press Reset next to the key in Zalo, save the new key here at once. Until then every event of a verified credential is dropped, and Zalo does not send it again.

## Signature

`X-ZEvent-Signature: mac=sha256(appId + rawBody + timestamp + OA Secret Key)`. The key is stored encrypted and never sent to the browser. An event with the wrong App ID gets 400.

A key is verified after one real event matched it. From then on every event needs a valid signature: one without it is acked with 200, dropped and logged. A mistyped key is never verified, so it never loses messages. `follow` and `unfollow` always need a valid signature, because they award points.
Saving a different key or App ID starts over. The drop decision reads the stored state, not the cached flag, because the cache can lag.

A credential saved by the old form ("Webhook Verify Token") often holds a made-up value. It counts as not entered and the card asks for the key again. Leaving the OA Secret Key blank when you save such a credential clears the old value.

### Why not earlier

Enforcing only after the key is verified is a product decision, not an oversight. Reviewers: do not change it to enforce as soon as a key is saved, or after a deadline.

- Many installs saved a made-up value while the field was called "Webhook Verify Token", and any admin can mistype the key.
- Zalo needs a 200 and never resends an acked event, so enforcing with a wrong key would silently lose every customer message.
- One real event is enough to verify the key, so with the right key enforcement starts at the next message.

### Event age

A signed event whose `timestamp` is more than 12 hours old is acked with 200, dropped and logged. Zalo delivers a failed event again, unchanged, after 30 seconds, 5, 15 and 30 minutes and 1 hour, so its late deliveries stay well within the limit. The message upsert looks back 24 hours for a known id, so keep the limit well below that: the rest is room for a queue backlog. An old event does not verify the key, and an event without a readable `timestamp` is kept.

## Add a notice for another integration

A notice is computed from the stored row, so it needs no table or dismiss state.

1. Add a rule for the type to `credentialNoticeRules` in `packages/database/src/partials/credential.ts`.
2. Add the type to the label map in `credential-notices.tsx` and to `cardsWithNotice` in `manage-platform-credentials.tsx`. The compiler fails until both are done.
3. For a new kind of notice, add it to `credentialNotices`, a `platformCredentials.notices.<kind>` message in every locale, and a case in `credential-notices.tsx`.

## Release note

> **Zalo OA webhook.** Applies to every install, and every reseller with its own Zalo app, that saved a Zalo credential before this release. Open Credentials, enter the OA Secret Key of the Zalo app again (Zalo Developers > your app > Webhook), send a message to the OA, then reload: the card shows "Verified". Nothing breaks before you do this: messages keep working. If "Pending" stays after you message the OA, check the logs for `Zalo webhook signature is not valid` with reason `mismatch` (the key is wrong) before you replace the key.

## Logs

Search for `Zalo webhook signature is not valid`. `reason` is `missingSecret`, `missingSignature` or `mismatch`; `isDropped` says whether the event was lost.

`Zalo webhook event is too old` is a signed event past the age limit. If it shows up on normal traffic, check the server clock first.
