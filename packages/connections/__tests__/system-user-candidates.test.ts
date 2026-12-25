// @vitest-environment node

import { encryptUtils } from "@chatbotx.io/encryption"
import { buildSystemUserCandidates } from "@chatbotx.io/integration-messenger"
import { describe, expect, test } from "vitest"
import { encryptedCandidatesSchema } from "../src/internal"

describe("System User candidates through the stored-candidate schema (real encryption)", () => {
  test("loginType and systemUserId survive the encrypt, decrypt and parse the picker's connect reads", async () => {
    const candidates = buildSystemUserCandidates({
      credential: {
        clientId: "app-1",
        clientSecret: "secret",
        verifyToken: "verify-1",
        version: "v23.0",
      },
      redirectUrl: "https://app.example.test/callback",
      systemUserId: "su-1",
      pages: [
        {
          id: "p-1",
          name: "Page 1",
          access_token: "page-token-1",
          tasks: ["MESSAGING"],
          isConnectable: true,
        },
      ],
    })

    const encrypted = await encryptUtils.encryptObject(
      candidates,
      "connect-session:s-1",
    )
    const [stored] = await encryptUtils.decryptObject(
      encrypted,
      encryptedCandidatesSchema,
      "connect-session:s-1",
    )

    expect(stored?.auth).toMatchObject({
      authType: "oauth2",
      tokens: { accessToken: "page-token-1" },
      metadata: {
        pageId: "p-1",
        pageName: "Page 1",
        version: "v23.0",
        loginType: "systemUser",
        systemUserId: "su-1",
      },
    })
  })
})
