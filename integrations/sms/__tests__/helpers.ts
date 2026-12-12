export const auth = {
  authType: "custom" as const,
  provider: "twilio" as const,
  accountSid: "AC1",
  authTokenEncrypted: JSON.stringify({ ciphertext: "x" }),
  serviceId: "svc-1",
  messagingServiceSid: "MG1",
  phoneNumber: "+15550001111",
  providerNumberId: "PN1",
}

export const makeCtx = (over: Record<string, unknown> = {}) =>
  ({
    storagePrefix: "ws-1",
    auth,
    uploader: { putObject: async () => undefined },
    integrationDetail: { id: "int-1", inboxId: "inbox-1" },
    platform: {
      appUrl: "https://app.test",
      publicRealtimeUrl: "",
      storageUrl: "",
      publishGuestRealtimeEvent: async () => undefined,
    },
    ...over,
  }) as never
