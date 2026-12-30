import { describe, expect, test } from "vitest"
import {
  credentialPublicSchemas,
  credentialSchemas,
  credentialTypes,
} from "../src/partials/credential"
import { integrationTypes } from "../src/partials/integration"

const credential = { clientId: "app-id-suffix", clientSecret: "secret" }

describe("leadConnector credential", () => {
  test("is registered as an integration type and a credential type", () => {
    expect(integrationTypes.options).toContain("leadConnector")
    expect(credentialTypes.options).toContain("leadConnector")
  })

  test("stores the client id and secret", () => {
    expect(credentialSchemas.leadConnector.parse(credential)).toEqual(
      credential,
    )
  })

  test("exposes the client id publicly but never the secret", () => {
    const parsed = credentialPublicSchemas.leadConnector.parse(credential)

    expect(parsed).toEqual({ clientId: credential.clientId })
    expect(parsed).not.toHaveProperty("clientSecret")
  })
})
