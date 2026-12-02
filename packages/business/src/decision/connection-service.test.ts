import { decisionRepository } from "@chatbotx.io/database/repositories"
import type { DecisionConnectionModel } from "@chatbotx.io/database/types"
import { type EncryptedData, encryptUtils } from "@chatbotx.io/encryption"
import { afterEach, describe, expect, test, vi } from "vitest"
import { aiPlatformCredentialService } from "../ai-platform-credential"

const transport = vi.hoisted(() => ({ postDecisionRequest: vi.fn() }))
vi.mock("./transport", () => transport)

const { runDecisionConformanceTest } = await import("./conformance")
const { decisionConnectionService } = await import("./connection-service")

const encryptedCredential = {
  iv: "0".repeat(24),
  tag: "0".repeat(32),
  text: "encrypted",
  v: 1,
} satisfies EncryptedData

const connection = {
  createdAt: new Date(),
  credential: encryptedCredential,
  credentialSource: "workspace",
  defaultModel: "model-a",
  endpoint: null,
  id: "10",
  lastTestStatus: null,
  lastTestedAt: null,
  modelCatalog: ["model-a"],
  name: "Decision",
  providerKind: "typesafe",
  status: "enabled",
  updatedAt: new Date(),
  workspaceId: "1",
} satisfies DecisionConnectionModel

afterEach(() => vi.restoreAllMocks())

describe("DecisionConnectionService", () => {
  test("normalizes a catalog and encrypts credentials before persisting", async () => {
    vi.spyOn(encryptUtils, "encryptObject").mockResolvedValue(
      encryptedCredential,
    )
    const create = vi
      .spyOn(decisionRepository, "createConnection")
      .mockResolvedValue(connection)

    await expect(
      decisionConnectionService.create({
        credential: "secret",
        defaultModel: "model-a",
        modelCatalog: [" model-a ", "model-a", "model-b"],
        name: " Decision ",
        providerKind: "typesafe",
        workspaceId: "1",
      }),
    ).resolves.toMatchObject({ modelCatalog: ["model-a"] })

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        credential: encryptedCredential,
        modelCatalog: ["model-a", "model-b"],
        name: "Decision",
      }),
    )
  })

  test("stores no credential after opting a connection into the platform key", async () => {
    vi.spyOn(
      aiPlatformCredentialService,
      "acceptPlatformRouterConnection",
    ).mockResolvedValue()
    vi.spyOn(
      aiPlatformCredentialService,
      "assertPlatformModelAllowed",
    ).mockResolvedValue()
    const recordPlatformOptIn = vi
      .spyOn(aiPlatformCredentialService, "recordPlatformOptIn")
      .mockResolvedValue()
    const create = vi
      .spyOn(decisionRepository, "createConnection")
      .mockResolvedValue({
        ...connection,
        credential: null,
        credentialSource: "platform",
      })

    await decisionConnectionService.create({
      acceptedPlatformKey: true,
      credentialSource: "platform",
      defaultModel: "model-a",
      modelCatalog: ["model-a"],
      name: "Platform Decision",
      providerKind: "typesafe",
      workspaceId: "1",
    })

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        credential: null,
        credentialSource: "platform",
        endpoint: null,
        providerKind: "typesafe",
      }),
    )
    expect(recordPlatformOptIn).toHaveBeenCalledWith(
      expect.objectContaining({
        credentialKind: "router",
        provider: "typesafe",
      }),
    )
  })

  test("refuses a platform catalog model the platform key has not enabled", async () => {
    vi.spyOn(
      aiPlatformCredentialService,
      "acceptPlatformRouterConnection",
    ).mockResolvedValue()
    const gate = vi
      .spyOn(aiPlatformCredentialService, "assertPlatformModelAllowed")
      .mockImplementation(({ model }) =>
        model === "model-b"
          ? Promise.reject(new Error("model not enabled"))
          : Promise.resolve(),
      )
    const create = vi.spyOn(decisionRepository, "createConnection")

    await expect(
      decisionConnectionService.create({
        acceptedPlatformKey: true,
        credentialSource: "platform",
        defaultModel: "model-a",
        modelCatalog: ["model-a", "model-b"],
        name: "Platform Decision",
        providerKind: "typesafe",
        workspaceId: "1",
      }),
    ).rejects.toThrow("model not enabled")
    expect(gate).toHaveBeenCalledWith(
      expect.objectContaining({
        capability: "routerEvaluation",
        provider: "typesafe",
      }),
    )
    expect(create).not.toHaveBeenCalled()
  })

  test("keeps the encrypted credential when an edit omits it", async () => {
    vi.spyOn(
      decisionRepository,
      "findConnectionByIdForWorkspace",
    ).mockResolvedValue(connection)
    const update = vi
      .spyOn(decisionRepository, "updateConnectionForWorkspace")
      .mockResolvedValue(connection)

    await decisionConnectionService.update({
      defaultModel: "model-a",
      id: "10",
      modelCatalog: ["model-a"],
      name: "Decision",
      providerKind: "typesafe",
      workspaceId: "1",
    })

    expect(update).toHaveBeenCalledWith(expect.objectContaining({ id: "10" }))
    expect(update.mock.calls[0][0]).not.toHaveProperty("credential")
    expect(update.mock.calls[0][0]).not.toHaveProperty("credentialSource")
  })

  test("rejects a workspace-key create without a key as a 422, not a ZodError", async () => {
    const create = vi.spyOn(decisionRepository, "createConnection")

    await expect(
      decisionConnectionService.create({
        modelCatalog: ["model-a"],
        name: "Decision",
        providerKind: "typesafe",
        workspaceId: "1",
      }),
    ).rejects.toMatchObject({ code: "aiApiKeyRequired", httpStatusCode: 422 })
    await expect(
      decisionConnectionService.create({
        credential: "   ",
        credentialSource: "workspace",
        modelCatalog: ["model-a"],
        name: "Decision",
        providerKind: "typesafe",
        workspaceId: "1",
      }),
    ).rejects.toMatchObject({ code: "aiApiKeyRequired", httpStatusCode: 422 })
    expect(create).not.toHaveBeenCalled()
  })

  test("rejects switching a platform connection to its own key without a key", async () => {
    vi.spyOn(
      decisionRepository,
      "findConnectionByIdForWorkspace",
    ).mockResolvedValue({
      ...connection,
      credential: null,
      credentialSource: "platform",
    })
    const update = vi.spyOn(decisionRepository, "updateConnectionForWorkspace")

    await expect(
      decisionConnectionService.update({
        credentialSource: "workspace",
        id: "10",
        modelCatalog: ["model-a"],
        name: "Decision",
        providerKind: "typesafe",
        workspaceId: "1",
      }),
    ).rejects.toMatchObject({ code: "aiApiKeyRequired", httpStatusCode: 422 })
    expect(update).not.toHaveBeenCalled()
  })

  test("switches a connection to the platform key in one write that also carries the rename", async () => {
    vi.spyOn(
      decisionRepository,
      "findConnectionByIdForWorkspace",
    ).mockResolvedValue(connection)
    vi.spyOn(
      aiPlatformCredentialService,
      "acceptPlatformRouterConnection",
    ).mockResolvedValue()
    vi.spyOn(
      aiPlatformCredentialService,
      "assertPlatformModelAllowed",
    ).mockResolvedValue()
    vi.spyOn(
      aiPlatformCredentialService,
      "recordPlatformOptIn",
    ).mockResolvedValue()
    const update = vi
      .spyOn(decisionRepository, "updateConnectionForWorkspace")
      .mockResolvedValue({
        ...connection,
        credential: null,
        credentialSource: "platform",
        name: "Renamed",
      })

    await decisionConnectionService.update({
      acceptedPlatformKey: true,
      credentialSource: "platform",
      id: "10",
      modelCatalog: ["model-a"],
      name: "Renamed",
      providerKind: "typesafe",
      workspaceId: "1",
    })

    // One statement: a failing rename (duplicate name) cannot leave the own
    // key already dropped.
    expect(update).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        credential: null,
        credentialSource: "platform",
        name: "Renamed",
      }),
    )
  })

  test("keeps the own key when the combined switch-and-rename write fails", async () => {
    vi.spyOn(
      decisionRepository,
      "findConnectionByIdForWorkspace",
    ).mockResolvedValue(connection)
    vi.spyOn(
      aiPlatformCredentialService,
      "acceptPlatformRouterConnection",
    ).mockResolvedValue()
    vi.spyOn(
      aiPlatformCredentialService,
      "assertPlatformModelAllowed",
    ).mockResolvedValue()
    const recordPlatformOptIn = vi.spyOn(
      aiPlatformCredentialService,
      "recordPlatformOptIn",
    )
    const update = vi
      .spyOn(decisionRepository, "updateConnectionForWorkspace")
      .mockRejectedValue(new Error("duplicate name"))

    await expect(
      decisionConnectionService.update({
        acceptedPlatformKey: true,
        credentialSource: "platform",
        id: "10",
        modelCatalog: ["model-a"],
        name: "Taken",
        providerKind: "typesafe",
        workspaceId: "1",
      }),
    ).rejects.toThrow("duplicate name")
    expect(update).toHaveBeenCalledTimes(1)
    expect(recordPlatformOptIn).not.toHaveBeenCalled()
  })

  test("rejects a default model outside the normalized catalog", async () => {
    await expect(
      decisionConnectionService.create({
        credential: "secret",
        defaultModel: "missing",
        modelCatalog: ["model-a"],
        name: "Decision",
        providerKind: "typesafe",
        workspaceId: "1",
      }),
    ).rejects.toMatchObject({ code: "invalidDecisionModel" })
  })

  test("requires an endpoint only for compatible providers", async () => {
    await expect(
      decisionConnectionService.create({
        credential: "secret",
        modelCatalog: ["model-a"],
        name: "Decision",
        providerKind: "systemOneCompatible",
        workspaceId: "1",
      }),
    ).rejects.toMatchObject({ code: "invalidDecisionEndpoint" })
  })

  test("runDecisionConformanceTest needs no DecisionConnection row", async () => {
    const find = vi.spyOn(decisionRepository, "findConnectionByIdForWorkspace")
    const update = vi.spyOn(decisionRepository, "updateConnectionForWorkspace")
    transport.postDecisionRequest.mockResolvedValue({
      body: JSON.stringify({ bogus: true }),
      status: 200,
    })

    const result = await runDecisionConformanceTest({
      authorization: "key",
      endpoint: null,
      model: "model-a",
      providerKind: "openrouterDecision",
    })

    expect(result).toMatchObject({ model: "model-a", status: "failed" })
    expect(transport.postDecisionRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        authorization: "key",
        endpoint: null,
        providerKind: "openrouterDecision",
      }),
    )
    expect(find).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  test("runDecisionConformanceTest resolves failed on a transport error", async () => {
    transport.postDecisionRequest.mockRejectedValue(new Error("down"))
    await expect(
      runDecisionConformanceTest({
        authorization: "key",
        endpoint: null,
        model: "model-a",
        providerKind: "typesafe",
      }),
    ).resolves.toMatchObject({ status: "failed", code: "failed" })
  })
})
