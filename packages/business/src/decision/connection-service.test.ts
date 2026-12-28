import { decisionRepository } from "@chatbotx.io/database/repositories"
import type { DecisionConnectionModel } from "@chatbotx.io/database/types"
import { type EncryptedData, encryptUtils } from "@chatbotx.io/encryption"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { userQuotaService } from "../user-quota/service"
import { decisionConnectionService } from "./connection-service"

// The real one looks the address up in DNS.
vi.mock("./compatible-url", () => ({
  normalizeCompatibleEndpoint: async (endpoint: string) => endpoint,
}))

const encryptedCredential = {
  iv: "0".repeat(24),
  tag: "0".repeat(32),
  text: "encrypted",
  v: 1,
} satisfies EncryptedData

const connection = {
  createdAt: new Date(),
  credential: encryptedCredential,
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

const compatibleConnection = {
  ...connection,
  endpoint: "https://example.com/v1",
  providerKind: "systemOneCompatible",
} satisfies DecisionConnectionModel

beforeEach(() => {
  vi.spyOn(userQuotaService, "isOwnAiKeyBlockedInWorkspace").mockResolvedValue(
    false,
  )
})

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

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ credential: undefined, id: "10" }),
    )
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

  describe("when the owner's plan blocks own AI keys", () => {
    const blockedError = { code: "ownAiKeyBlocked", httpStatusCode: 403 }
    const unchanged = {
      defaultModel: "model-a",
      endpoint: "https://example.com/v1",
      id: "10",
      modelCatalog: ["model-a"],
      name: "Decision",
      providerKind: "systemOneCompatible" as const,
      workspaceId: "1",
    }

    const stub = () => {
      vi.spyOn(
        decisionRepository,
        "findConnectionByIdForWorkspace",
      ).mockResolvedValue(compatibleConnection)
      vi.spyOn(encryptUtils, "encryptObject").mockResolvedValue(
        encryptedCredential,
      )
      return {
        create: vi
          .spyOn(decisionRepository, "createConnection")
          .mockResolvedValue(compatibleConnection),
        update: vi
          .spyOn(decisionRepository, "updateConnectionForWorkspace")
          .mockResolvedValue(compatibleConnection),
      }
    }

    beforeEach(() => {
      vi.spyOn(
        userQuotaService,
        "isOwnAiKeyBlockedInWorkspace",
      ).mockImplementation(async (workspaceId) => workspaceId === "1")
    })

    test("refuses a new connection", async () => {
      const { create } = stub()
      await expect(
        decisionConnectionService.create({
          credential: "secret",
          modelCatalog: ["model-a"],
          name: "Decision",
          providerKind: "typesafe",
          workspaceId: "1",
        }),
      ).rejects.toMatchObject(blockedError)
      expect(create).not.toHaveBeenCalled()
    })

    test.each([
      ["replacing the key", { credential: "new-secret" }],
      ["a new endpoint", { endpoint: "https://example.com/v2" }],
    ])("refuses %s", async (_label, change) => {
      const { update } = stub()
      await expect(
        decisionConnectionService.update({ ...unchanged, ...change }),
      ).rejects.toMatchObject(blockedError)
      expect(update).not.toHaveBeenCalled()
    })

    test("refuses a new provider kind that has the same empty endpoint", async () => {
      const { update } = stub()
      vi.spyOn(
        decisionRepository,
        "findConnectionByIdForWorkspace",
      ).mockResolvedValue(connection)
      await expect(
        decisionConnectionService.update({
          ...unchanged,
          endpoint: null,
          providerKind: "openrouterDecision",
        }),
      ).rejects.toMatchObject(blockedError)
      expect(update).not.toHaveBeenCalled()
    })

    test.each([
      ["renaming", { name: "Renamed" }],
      [
        "changing the models",
        { defaultModel: "model-b", modelCatalog: ["model-b"] },
      ],
      ["a blank key, which keeps the stored one", { credential: "  " }],
    ])("still allows %s", async (_label, change) => {
      const { update } = stub()
      await decisionConnectionService.update({ ...unchanged, ...change })
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          credential: undefined,
          endpoint: unchanged.endpoint,
        }),
      )
    })

    test.each([true, false])("still allows setEnabled(%s)", async (enabled) => {
      const { update } = stub()
      await decisionConnectionService.setEnabled({
        enabled,
        id: "10",
        workspaceId: "1",
      })
      expect(update).toHaveBeenCalledOnce()
    })
  })
})
