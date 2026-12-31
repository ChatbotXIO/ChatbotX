# Mobile app authentication

The native mobile app signs in through the better-auth plugin `mobileAuth()`
(`packages/auth/src/mobile-auth.ts`). No browser session is ever kept: the app
holds a 10-minute access JWT (audience `<builder>/api`) and a rotating,
hashed-at-rest refresh token.

`POST /api/auth/mobile/token` takes one of four grants and always answers with
the same `MobileTokenResponse`:

| `grantType`     | Used for                                                       |
| --------------- | -------------------------------------------------------------- |
| `password`      | Email + password                                               |
| `exchange_code` | End of the browser social flow (Google/Facebook) or of `/mobile/discover`, PKCE |
| `refresh_token` | Rotating a refresh token                                       |
| `id_token`      | Native provider sign-in (today: Sign in with Apple on iOS)     |

## Shared white-label app

One app serves every reseller, so at sign-in it does not know the domain yet. It
sends the email and password to the platform host once, then works only with the
origin it gets back. Enable it with `MOBILE_SHARED_APP_ENABLED=true` (off by
default; the endpoint answers 404 when off, and on every host other than
`NEXT_PUBLIC_BUILDER_URL`).

```http
POST <platform>/api/auth/mobile/discover
Content-Type: application/json

{
  "email": "agent@example.com",
  "password": "<password>",
  "codeChallenge": "<base64url(SHA-256(codeVerifier))>",
  "deviceId": "<optional install id>"
}
```

`200` lists the whitelabels whose password matches:

```json
{
  "accounts": [
    {
      "domain": "app.reseller.com",
      "origin": "https://app.reseller.com",
      "name": "Reseller",
      "logoLightUrl": null,
      "logoDarkUrl": null,
      "policyUrl": null,
      "termsOfServiceUrl": null,
      "code": "<one-time code>"
    }
  ]
}
```

- `name` is the domain when the reseller set no brand name. A logo or legal link
  that is not set is `null`; the app shows its own default.
- `code` lives 5 minutes (a social login code: 60 seconds) and works once. Redeem it
  with `POST <origin>/api/auth/mobile/token`, `grantType: "exchange_code"` and the
  `codeVerifier`. Codes of the whitelabels the user did not pick just expire.
- A code is refused with `401 INVALID_EXCHANGE_CODE` when, since it was issued, the
  password changed, or the whitelabel's tenant or domain stopped being active.

| Status | `code`                      | Meaning                                                        |
| ------ | --------------------------- | -------------------------------------------------------------- |
| 400    | `INVALID_EMAIL`, `PASSWORD_TOO_LONG`, (validation) | Malformed request                       |
| 401    | `INVALID_EMAIL_OR_PASSWORD` | No match, whatever the reason (unknown email, suspended tenant, platform-only account) |
| 403    | `EMAIL_NOT_VERIFIED`        | The password is right, but no matching account is verified     |
| 404    | `NOT_FOUND`                 | Disabled, or not the platform host (a malformed body still gets 400) |
| 429    | `TOO_MANY_REQUESTS`, or none | Per-email limit, or per-IP limit (no `code`); see [Rate limiting](#rate-limiting) |

At most ten accounts per email are checked, verified ones first. See
[tenancy.md](../tenancy.md#shared-mobile-app-sign-in-without-a-domain) for which
accounts count.

### Forgot password

`POST <platform>/api/mobile/password-reset` with `{ "email": "agent@example.com" }`
mails a reset link from each whitelabel the email has an account in (at most ten,
verified accounts first), with that whitelabel's domain, brand and SMTP (none is sent
for one without SMTP). It also sets a first password for an account that only used
Google or Facebook. The answer is always `200 { "success": true }`, sent before the
accounts are looked up. `400 INVALID_EMAIL`, `404 NOT_FOUND` when
`MOBILE_SHARED_APP_ENABLED` is off or the host is not the platform's (whatever the
body), `429 TOO_MANY_REQUESTS` with `Retry-After` over 3 requests per email or 20 per
IP in 15 minutes, or 10 per email in 24 hours.

### Workspaces

On a white-label domain `GET /v1/me/workspaces` lists only that tenant's workspaces,
and `POST /v1/me/workspaces/default` creates one when that list is empty and
the user has an account in that tenant or owns it. On the platform host both see every
workspace of the user.

## Sign in with Apple (iOS)

App Store guideline 4.8 requires it once the app offers Google/Facebook login.
The flow is native: `ASAuthorizationAppleIDProvider` returns an `identityToken`
(a JWT signed by Apple, `aud` = the app's bundle ID) and the server only
verifies it. There is no redirect and no client secret (.p8 key).

### Configuration

```bash
# Comma-separated iOS bundle IDs; each white-label brand has its own.
APPLE_APP_BUNDLE_IDS=com.example.brand-a,com.example.brand-b
```

Unset (or blank) disables the grant: the endpoint answers
`404 PROVIDER_NOT_ENABLED`. The Apple provider is registered on the default
auth instance only. It is deliberately not part of `SOCIAL_PROVIDERS`, so there
is no per-tenant credential, no web button and no callback relay for Apple.

### Request

```http
POST /api/auth/mobile/token
Content-Type: application/json

{
  "grantType": "id_token",
  "provider": "apple",
  "idToken": "<ASAuthorizationAppleIDCredential.identityToken>",
  "nonce": "<raw nonce>",
  "user": { "name": { "firstName": "Ada", "lastName": "Lovelace" } },
  "deviceId": "<optional install id>"
}
```

- **`nonce`**: **required**. Generate a random string, send `SHA256(nonce)` to
  Apple in the authorization request and the **raw** `nonce` here. The server
  accepts the token only when its `nonce` claim equals the SHA-256 hex
  (lowercase) of the raw `nonce` sent here; a token carrying the raw nonce is
  rejected with `INVALID_ID_TOKEN`.
- **`user.name`**: Apple returns the name only on the very first authorization
  for an app. Send it in that same call; it cannot be fetched later.
- **`deviceId`**: optional; generated when omitted, as for the other grants.

### Response

`200` with the same body as the `password` grant (`tokenType`, `accessToken`,
`expiresIn`, `expiresAt`, `refreshToken`, `refreshTokenExpiresAt`, `deviceId`,
`mustChangePassword`). Store it the same way.

| Status | `code`                | Meaning                                                         |
| ------ | --------------------- | --------------------------------------------------------------- |
| 400    | (validation)          | Missing/empty `nonce`, unsupported `provider`, or bad `idToken` |
| 401    | `INVALID_ID_TOKEN`    | Bad signature, issuer, audience, expiry or nonce; no email/sub  |
| 401    | `OAUTH_LINK_ERROR`    | Account could not be linked or created, including blocked signup |
| 404    | `PROVIDER_NOT_ENABLED`| `APPLE_APP_BUNDLE_IDS` is not configured                        |

### What the server does

`authenticateWithIdToken` mirrors the id-token branch of better-auth's
`signInSocial`:

1. `verifyProviderIdToken` checks the signature against Apple's JWKS, the
   issuer (`https://appleid.apple.com`), `aud` in `APPLE_APP_BUNDLE_IDS`, an
   age of at most one hour, and the nonce.
2. `provider.getUserInfo` reads the profile (email, name, `email_verified`,
   which Apple sends as a boolean or the string `"true"`).
3. `handleOAuthUserInfo` creates or links the user, so everything a web social
   sign-in gets applies: account linking (`apple` is a trusted provider), the
   signup gate, `claimUnverifiedAccountBeforeLink`, the bootstrap `UserQuota`
   row and tenant stamping. The tenant comes from the `x-domain` header, as for
   every other `/api/auth/*` call.
4. The browser session that call creates is deleted again, then a refresh token
   is issued and the token response is built.

Placeholder accounts (an unverified local user with the same email) can be
claimed by Apple only when the identity token attests `email_verified`
(`packages/auth/src/claim-unverified-account.ts`). That removes the
placeholder's earlier logins and sessions, as for Google.

### Rate limiting

The builder-level password throttle (`password-grant-rate-limit.ts`) allows 5
attempts per email across the `password` grant and `/mobile/discover` together: both
count in one bucket, so using the two paths does not add guesses. It lets `id_token`
through untouched because the grant carries no password, and `/mobile/discover`
where it answers 404. Over the limit it answers `429` with `code:
"TOO_MANY_REQUESTS"` and `Retry-After`. The better-auth rate limit
on `/mobile/token` and `/mobile/discover` (3 requests per 10 seconds per IP, counted
per path) still applies; its `429` body has only a `message`, no `code`.

### Not covered

- **Web Sign in with Apple** and per-tenant Apple credentials. They would need a
  Services ID and a .p8 key, and could be added later through
  `platformCredentialService` like Google.
- **Token revocation on account deletion.** App Store guideline 5.1.1(v)
  expects the app to revoke the Apple token via `appleid.apple.com/auth/revoke`
  when a user deletes their account. That needs the .p8 key and the
  `authorizationCode`, so it is a follow-up if the app offers account deletion.
