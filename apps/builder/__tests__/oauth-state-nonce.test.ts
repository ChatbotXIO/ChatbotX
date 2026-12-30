// @vitest-environment node

import { createHash } from "node:crypto"
import { beforeEach, describe, expect, test, vi } from "vitest"

const jar = vi.hoisted(() => {
  type CookieOptions = Record<string, unknown>
  const store = new Map<string, string>()
  const state: { lastSetOptions: CookieOptions | undefined } = {
    lastSetOptions: undefined,
  }
  return {
    store,
    state,
    api: {
      set: (name: string, value: string, options?: CookieOptions) => {
        store.set(name, value)
        state.lastSetOptions = options
      },
      get: (name: string) =>
        store.has(name) ? { name, value: store.get(name) } : undefined,
      delete: (target: string | { name: string }) => {
        store.delete(typeof target === "string" ? target : target.name)
      },
    },
  }
})

vi.mock("next/headers", () => ({ cookies: async () => jar.api }))

const session = vi.hoisted(() => ({ userId: "user-1" as string | null }))
vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserId: async () => session.userId,
}))

const { consumeOAuthNonce, withOAuthNonce } = await import(
  "@/lib/oauth-state-nonce"
)
const { oauthCallbackProviderOf } = await import(
  "@/lib/oauth-callback-provider"
)

const THREADS_CALLBACK_PATH = "/integrations/threads/callback"
/** The state a start sends (the referer is not bound: the callback sanitizes it). */
const STARTED_STATE = {
  workspaceId: "1",
  referer: "https://app.example.com/space/1",
}

/** Starts a round trip and returns its nonce. */
const start = async (
  state: Record<string, string | undefined> = STARTED_STATE,
  callbackPath = THREADS_CALLBACK_PATH,
) => (await withOAuthNonce(callbackPath, state)).nonce

/** The nonces the jar holds (each cookie value is `<nonce>.<binding MAC>`). */
const storedNonces = () =>
  [...jar.store.values()].map((value) => value.split(".")[0])

beforeEach(() => {
  vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-at-least-32-characters-long")
  session.userId = "user-1"
  jar.store.clear()
  jar.state.lastSetOptions = undefined
})

describe("withOAuthNonce", () => {
  test("returns the state with its nonce, stored in a short-lived, httpOnly, same-site cookie scoped to the OAuth routes", async () => {
    const state = await withOAuthNonce(THREADS_CALLBACK_PATH, STARTED_STATE)

    expect(state).toEqual({ ...STARTED_STATE, nonce: state.nonce })
    expect(storedNonces()).toEqual([state.nonce])
    expect(jar.state.lastSetOptions).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      path: "/integrations",
      maxAge: 600,
    })
  })

  test("issues an unguessable, different nonce every time", async () => {
    const first = await start()
    const second = await start()

    expect(first).not.toBe(second)
    expect(first.length).toBeGreaterThanOrEqual(24)
  })
})

describe("oauthCallbackProviderOf", () => {
  test("names a callback path as the integrations route names its type", () => {
    expect(
      oauthCallbackProviderOf("/integrations/instagram-facebook/callback"),
    ).toBe("instagramFacebook")
    expect(oauthCallbackProviderOf("/integrations/messenger/callback")).toBe(
      "messenger",
    )
  })

  test("names a path whose slug is not its type's name", () => {
    expect(oauthCallbackProviderOf("/integrations/crm/callback")).toBe(
      "leadConnector",
    )
  })
})

describe("consumeOAuthNonce", () => {
  test("accepts the nonce that was issued and then forgets it", async () => {
    const nonce = await start()

    await expect(
      consumeOAuthNonce(nonce, "threads", STARTED_STATE),
    ).resolves.toBe(true)
    expect(jar.store.size).toBe(0)
    await expect(
      consumeOAuthNonce(nonce, "threads", STARTED_STATE),
    ).resolves.toBe(false)
  })

  test("two round trips started in one browser both complete, in either order", async () => {
    const first = await start()
    const second = await start()
    const third = await start()

    expect(jar.store.size).toBe(3)
    await expect(
      consumeOAuthNonce(second, "threads", STARTED_STATE),
    ).resolves.toBe(true)
    await expect(
      consumeOAuthNonce(first, "threads", STARTED_STATE),
    ).resolves.toBe(true)
    // Each callback dropped only its own cookie.
    expect(storedNonces()).toEqual([third])
  })

  test("a nonce that differs from every cookie leaves the started round trip intact", async () => {
    const nonce = await start()

    await expect(
      consumeOAuthNonce("not-the-nonce", "threads", STARTED_STATE),
    ).resolves.toBe(false)
    await expect(
      consumeOAuthNonce("A".repeat(nonce.length), "threads", STARTED_STATE),
    ).resolves.toBe(false)
    await expect(
      consumeOAuthNonce(nonce, "threads", STARTED_STATE),
    ).resolves.toBe(true)
  })

  test("rejects when the browser never received the cookie, or the callback carries no nonce", async () => {
    await expect(
      consumeOAuthNonce("B".repeat(32), "threads", STARTED_STATE),
    ).resolves.toBe(false)
    await start()
    await expect(
      consumeOAuthNonce(undefined, "threads", STARTED_STATE),
    ).resolves.toBe(false)
    expect(jar.store.size).toBe(1)
  })
})

describe("the nonce is bound to the state the start sent", () => {
  const META_STATE = {
    workspaceId: "1",
    referer: "https://app.example.com/space/1",
    flow: "metaCapi",
    capiChannel: "messenger",
    capiIntegrationId: "7",
  }

  test.each([
    ["workspaceId", { workspaceId: "2" }],
    ["flow", { flow: "metaCatalog" }],
    ["capiChannel", { capiChannel: "instagram" }],
    ["capiIntegrationId", { capiIntegrationId: "8" }],
    // A single connect turned into a batch one (no integration named).
    ["capiIntegrationId removed", { capiIntegrationId: undefined }],
    ["reconnectIntegrationId", { reconnectIntegrationId: "9" }],
    ["helperChannelId", { helperChannelId: "11" }],
    ["helperInviteId", { helperInviteId: "77" }],
    ["socialProvider", { socialProvider: "tiktok" }],
  ])("a state whose %s changed after the start is refused", async (_field, edit) => {
    const nonce = await start(META_STATE, "/integrations/messenger/callback")

    await expect(
      consumeOAuthNonce(nonce, "messenger", { ...META_STATE, ...edit }),
    ).resolves.toBe(false)
    // The edited state spent the round trip: it cannot be retried as is.
    await expect(
      consumeOAuthNonce(nonce, "messenger", META_STATE),
    ).resolves.toBe(false)
  })

  test("a state brought to another callback route is refused", async () => {
    const nonce = await start(META_STATE, "/integrations/messenger/callback")

    await expect(
      consumeOAuthNonce(nonce, "instagramFacebook", META_STATE),
    ).resolves.toBe(false)
  })

  test("the referer is not bound: the callback sanitizes it", async () => {
    const nonce = await start(META_STATE, "/integrations/messenger/callback")
    const returnedState = {
      ...META_STATE,
      referer: "https://app.example.com/elsewhere",
    }

    await expect(
      consumeOAuthNonce(nonce, "messenger", returnedState),
    ).resolves.toBe(true)
  })

  test("a callback signed in as another user, or signed out, is refused", async () => {
    const first = await start()
    const second = await start()
    session.userId = "user-2"
    await expect(
      consumeOAuthNonce(first, "threads", STARTED_STATE),
    ).resolves.toBe(false)
    session.userId = null
    await expect(
      consumeOAuthNonce(second, "threads", STARTED_STATE),
    ).resolves.toBe(false)
  })

  test("a cookie planted with an unkeyed digest of the same fields is refused", async () => {
    // A sibling host can set a cookie for this domain; without the server's
    // secret it cannot compute the value the callback expects.
    const nonce = "C".repeat(32)
    const boundFields = ["1", "", "", "", "", "", "", ""]
    const unkeyed = createHash("sha256")
      .update(JSON.stringify([nonce, "threads", "user-1", ...boundFields]))
      .digest("base64url")
    jar.store.set(
      `chatbotx_oauth_nonce_${nonce.slice(0, 16)}`,
      `${nonce}.${unkeyed}`,
    )

    await expect(
      consumeOAuthNonce(nonce, "threads", STARTED_STATE),
    ).resolves.toBe(false)
  })
})
