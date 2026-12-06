import { vi } from "vitest"

export const INBOX_ID = "inbox-1"
export const APP_URL = "https://app.test"

export const makeStore = () => {
  const deliver =
    vi.fn<
      (
        callId: string,
        item: unknown,
        conversationId: string | null,
      ) => Promise<"play" | "queued" | "missing" | "held">
    >()
  return {
    findActiveCallId:
      vi.fn<(inboxId: string, sourceId: string) => Promise<string | null>>(),
    /** Outcome per item; `deliverItem` reports it as the store would. */
    deliver,
    deliverItem: vi.fn(
      async (
        callId: string,
        item: unknown,
        conversationId: string | null,
        now?: number,
      ) => {
        const outcome = await deliver(callId, item, conversationId)
        if (outcome === "play") {
          return { outcome, played: [item] }
        }
        if (outcome === "held") {
          return { outcome, heldSince: now ?? 0 }
        }
        return { outcome }
      },
    ),
    flushHeld: vi.fn(async () => ({ outcome: "none" as const })),
    requeueFront: vi.fn(async () => undefined),
    markInterrupted: vi.fn(async () => undefined),
    end: vi.fn(async () => undefined),
    setDtmfCollect: vi.fn(async () => true),
  }
}

export const makeLink = () => ({ push: vi.fn(async () => undefined) })

export const makeCtx = () =>
  ({
    storagePrefix: "ws-1",
    auth: {
      authType: "custom",
      provider: "twilio",
      accountSid: "AC1",
      authTokenEncrypted: JSON.stringify({ ciphertext: "x" }),
    },
    integrationDetail: { id: "int-1", inboxId: INBOX_ID },
    platform: {
      appUrl: APP_URL,
      publicRealtimeUrl: "",
      storageUrl: "",
      publishGuestRealtimeEvent: async () => undefined,
    },
  }) as never

export const contact = { id: "ci-1", sourceId: "+15551234567" }

export const makeAudioCodesCtx = () =>
  ({
    storagePrefix: "ws-1",
    auth: { authType: "custom", provider: "audiocodes" },
    integrationDetail: { id: "int-1", inboxId: INBOX_ID },
    platform: {
      appUrl: APP_URL,
      publicRealtimeUrl: "",
      storageUrl: "",
      publishGuestRealtimeEvent: async () => undefined,
    },
  }) as never
