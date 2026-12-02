import {
  type AiPlatformRouterProvider,
  aiPlatformRouterProviders,
  type DecisionCredentialSource,
  type DecisionProviderKind,
} from "@chatbotx.io/database/partials"
import { decisionRepository } from "@chatbotx.io/database/repositories"
import type {
  DecisionConnectionModel,
  DecisionProfileModel,
} from "@chatbotx.io/database/types"
import { type EncryptedData, encryptUtils } from "@chatbotx.io/encryption"
import { distributedStore } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  admitPlatformCall,
  aiPlatformCredentialService,
  aiPlatformUnavailableException,
  isRequestNotSentError,
} from "../ai-platform-credential"
import { BaseService } from "../base.service"
import { ChatbotXException, notFoundException } from "../errors"
import { normalizeCompatibleEndpoint } from "./compatible-url"
import {
  type DecisionConformanceResult,
  runConformanceProbe,
} from "./conformance"
import {
  type DecisionConnectionSafe,
  type DecisionCredential,
  decisionConnectionSafeSchema,
  decisionCredentialSchema,
} from "./contracts"
import {
  DecisionTransportResponseError,
  postDecisionRequest,
} from "./transport"

const encryptedCredentialSchema = z.object({ apiKey: z.string() }).strict()

export type { DecisionConformanceResult } from "./conformance"

const CONNECTION_TEST_THROTTLE_SECONDS = 30

const aadForConnection = (workspaceId: string, connectionId: string): string =>
  `decision-connection:${workspaceId}:${connectionId}`

const uniqueModels = (models: string[]): string[] => [
  ...new Set(models.map((model) => model.trim()).filter(Boolean)),
]

const toSafeConnection = (
  connection: DecisionConnectionModel,
): DecisionConnectionSafe =>
  decisionConnectionSafeSchema.parse({
    credentialConfigured: true,
    credentialSource: connection.credentialSource,
    defaultModel: connection.defaultModel,
    endpoint: connection.endpoint,
    id: connection.id,
    lastTest: {
      status: connection.lastTestStatus,
      testedAt: connection.lastTestedAt,
    },
    modelCatalog: connection.modelCatalog,
    name: connection.name,
    providerKind: connection.providerKind,
    status: connection.status,
  })

export type SaveDecisionConnectionInput = {
  acceptedPlatformKey?: boolean
  credential?: string
  credentialSource?: "workspace" | "platform"
  defaultModel?: string | null
  endpoint?: string | null
  modelCatalog: string[]
  name: string
  providerKind: "systemOneCompatible" | "typesafe" | "openrouterDecision"
  workspaceId: string
}

class DecisionConnectionService extends BaseService {
  listSafe(workspaceId: string): Promise<DecisionConnectionSafe[]> {
    return decisionRepository
      .listConnectionsByWorkspaceId(workspaceId)
      .then((connections) => connections.map(toSafeConnection))
  }

  async create(
    input: SaveDecisionConnectionInput,
  ): Promise<DecisionConnectionSafe> {
    const modelCatalog = uniqueModels(input.modelCatalog)
    this.assertModelConfig({
      defaultModel: input.defaultModel,
      modelCatalog,
    })
    const credentialSource = input.credentialSource ?? "workspace"
    const platformProvider =
      credentialSource === "platform"
        ? this.requirePlatformProvider(input.providerKind)
        : null
    const endpoint = await this.resolveEndpoint({
      ...input,
      providerKind: platformProvider ? "typesafe" : input.providerKind,
    })
    const id = createId()
    if (platformProvider) {
      await aiPlatformCredentialService.acceptPlatformRouterConnection({
        workspaceId: input.workspaceId,
        providerKind: platformProvider,
        acceptedPlatformKey: input.acceptedPlatformKey,
      })
      await this.assertPlatformModelCatalog({
        workspaceId: input.workspaceId,
        providerKind: platformProvider,
        modelCatalog,
      })
    }
    const fields = {
      defaultModel: input.defaultModel ?? null,
      endpoint,
      id,
      modelCatalog,
      name: input.name.trim(),
      providerKind: input.providerKind,
      workspaceId: input.workspaceId,
    }
    if (platformProvider) {
      const created = await decisionRepository.createConnection({
        ...fields,
        credential: null,
        credentialSource: "platform",
      })
      await aiPlatformCredentialService.recordPlatformOptIn({
        credentialKind: "router",
        provider: platformProvider,
        workspaceId: input.workspaceId,
      })
      return toSafeConnection(created)
    }

    const credential = await this.encryptCredential({
      connectionId: id,
      credential: input.credential,
      workspaceId: input.workspaceId,
    })
    const created = await decisionRepository.createConnection({
      ...fields,
      credential,
      credentialSource: "workspace",
    })
    return toSafeConnection(created)
  }

  /**
   * On the platform key every catalog model must be enabled for
   * `routerEvaluation` on the credential serving the workspace (the runtime
   * gate still refuses any other model per request).
   */
  private async assertPlatformModelCatalog(input: {
    workspaceId: string
    providerKind: AiPlatformRouterProvider
    modelCatalog: string[]
  }): Promise<void> {
    for (const model of input.modelCatalog) {
      await aiPlatformCredentialService.assertPlatformModelAllowed({
        workspaceId: input.workspaceId,
        provider: input.providerKind,
        model,
        capability: "routerEvaluation",
      })
    }
  }

  async update(
    input: Omit<SaveDecisionConnectionInput, "credential"> & {
      credential?: string
      id: string
    },
  ): Promise<DecisionConnectionSafe> {
    const existing = await decisionRepository.findConnectionByIdForWorkspace({
      id: input.id,
      workspaceId: input.workspaceId,
    })
    if (!existing) {
      throw notFoundException("Decision connection not found")
    }
    const modelCatalog = uniqueModels(input.modelCatalog)
    this.assertModelConfig({
      defaultModel: input.defaultModel,
      modelCatalog,
    })
    const credentialSource = input.credentialSource ?? existing.credentialSource
    const platformProvider =
      credentialSource === "platform"
        ? this.requirePlatformProvider(input.providerKind)
        : null
    const switchedToPlatform =
      platformProvider !== null && existing.credentialSource !== "platform"
    const endpoint = await this.resolveEndpoint({
      ...input,
      providerKind: platformProvider ? "typesafe" : input.providerKind,
    })
    if (
      existing.credentialSource === "platform" &&
      credentialSource === "platform" &&
      (input.providerKind !== existing.providerKind || endpoint !== null)
    ) {
      throw new ChatbotXException(
        "A platform AI Router connection has a fixed provider and endpoint",
        "aiPlatformProviderKindLocked",
        422,
      )
    }
    if (platformProvider && switchedToPlatform) {
      await aiPlatformCredentialService.acceptPlatformRouterConnection({
        workspaceId: input.workspaceId,
        providerKind: platformProvider,
        acceptedPlatformKey: input.acceptedPlatformKey,
      })
    }
    if (platformProvider) {
      await this.assertPlatformModelCatalog({
        workspaceId: input.workspaceId,
        providerKind: platformProvider,
        modelCatalog,
      })
    }
    // Every credential change rides in the one UPDATE below, so a failure on
    // the rest of the edit (a duplicate name, say) cannot leave the connection
    // half-switched, with its own key already dropped.
    let credentialChange: {
      credential?: EncryptedData | null
      credentialSource?: DecisionCredentialSource
    } = {}
    if (credentialSource === "platform") {
      if (existing.credentialSource !== "platform") {
        credentialChange = { credential: null, credentialSource }
      }
    } else if (existing.credentialSource === "platform") {
      credentialChange = {
        credential: await this.encryptCredential({
          connectionId: input.id,
          credential: input.credential,
          workspaceId: input.workspaceId,
        }),
        credentialSource,
      }
    } else if (input.credential?.trim()) {
      credentialChange = {
        credential: await this.encryptCredential({
          connectionId: input.id,
          credential: input.credential,
          workspaceId: input.workspaceId,
        }),
      }
    }
    const updated = await decisionRepository.updateConnectionForWorkspace({
      ...credentialChange,
      defaultModel: input.defaultModel ?? null,
      endpoint,
      id: input.id,
      modelCatalog,
      name: input.name.trim(),
      providerKind: input.providerKind,
      workspaceId: input.workspaceId,
    })
    if (!updated) {
      throw notFoundException("Decision connection not found")
    }
    if (platformProvider && switchedToPlatform) {
      await aiPlatformCredentialService.recordPlatformOptIn({
        credentialKind: "router",
        provider: platformProvider,
        workspaceId: input.workspaceId,
      })
    }
    return toSafeConnection(updated)
  }

  async setEnabled(input: {
    enabled: boolean
    id: string
    workspaceId: string
  }): Promise<DecisionConnectionSafe> {
    const connection = await decisionRepository.updateConnectionForWorkspace({
      id: input.id,
      status: input.enabled ? "enabled" : "disabled",
      workspaceId: input.workspaceId,
    })
    if (!connection) {
      throw notFoundException("Decision connection not found")
    }
    return toSafeConnection(connection)
  }

  async test(input: {
    id: string
    workspaceId: string
  }): Promise<DecisionConformanceResult> {
    const connection =
      await decisionRepository.findConnectionByIdForWorkspace(input)
    if (!connection) {
      throw notFoundException("Decision connection not found")
    }
    const acquired = await distributedStore.setNumberIfNotExists(
      `decision:connection-test:${input.workspaceId}:${input.id}`,
      1,
      CONNECTION_TEST_THROTTLE_SECONDS,
    )
    if (!acquired) {
      throw new ChatbotXException(
        "Decision connection test is already running or was run recently",
        "decisionConnectionTestThrottled",
        429,
      )
    }
    const model = connection.defaultModel ?? connection.modelCatalog[0]
    if (!model) {
      throw new ChatbotXException(
        "Decision connection has no model",
        "invalidDecisionModel",
      )
    }
    const result = await runConformanceProbe({
      model,
      post: (body) => this.postDecision({ connection, body, call: { model } }),
    })
    await decisionRepository.updateConnectionForWorkspace({
      id: input.id,
      lastTestStatus: result.status,
      lastTestedAt: new Date(),
      workspaceId: input.workspaceId,
    })
    return result
  }

  /**
   * `call.model` is the model the body asks for: on the platform key the
   * request is admitted (and later charged) as `routerEvaluation` of it.
   */
  async postDecision(input: {
    body: object
    connection: DecisionConnectionModel
    call: { model: string }
  }) {
    if (input.connection.credentialSource === "platform") {
      const providerKind = this.requirePlatformProvider(
        input.connection.providerKind,
      )
      const resolved =
        await aiPlatformCredentialService.resolvePlatformRouterGrant({
          workspaceId: input.connection.workspaceId,
          providerKind,
        })
      if (!resolved.ok) {
        throw aiPlatformUnavailableException(resolved.reason)
      }
      const admission = await admitPlatformCall(resolved.grant, {
        model: input.call.model,
        capability: "routerEvaluation",
      })
      let response: Awaited<ReturnType<typeof postDecisionRequest>>
      try {
        response = await postDecisionRequest({
          authorization: resolved.grant.apiKey,
          body: input.body,
          endpoint: null,
          providerKind,
        })
      } catch (error) {
        // The charge is ended from what is known, and a write failure never
        // replaces this error. A failure before the request left (DNS,
        // refused connect, TLS) was never served, so it is refunded.
        if (error instanceof DecisionTransportResponseError) {
          await (error.status >= 300
            ? admission.release()
            : admission.settle("succeeded"))
        } else if (isRequestNotSentError(error)) {
          await admission.release()
        } else {
          await admission.settle("unknown")
        }
        throw error
      }
      await (response.status >= 300
        ? admission.release()
        : admission.settle("succeeded"))
      return response
    }
    const credential = await this.decryptCredential({
      connection: input.connection,
    })
    return await postDecisionRequest({
      authorization: credential.apiKey,
      body: input.body,
      endpoint: input.connection.endpoint,
      providerKind: input.connection.providerKind,
    })
  }

  /**
   * Encrypts the workspace's own provider key. A missing or blank key is a 422
   * the caller can act on, not the ZodError the schema parse would throw.
   */
  private async encryptCredential(input: {
    connectionId: string
    credential: string | undefined
    workspaceId: string
  }): Promise<EncryptedData> {
    if (!input.credential?.trim()) {
      throw new ChatbotXException(
        "An API key is required",
        "aiApiKeyRequired",
        422,
      )
    }
    return await encryptUtils.encryptObject(
      decisionCredentialSchema.parse({ apiKey: input.credential }),
      aadForConnection(input.workspaceId, input.connectionId),
    )
  }

  private async decryptCredential(input: {
    connection: DecisionConnectionModel
  }): Promise<DecisionCredential> {
    if (!input.connection.credential) {
      throw new Error("Decision connection has no workspace credential")
    }
    return await encryptUtils.decryptObject(
      input.connection.credential,
      encryptedCredentialSchema,
      aadForConnection(input.connection.workspaceId, input.connection.id),
    )
  }

  private requirePlatformProvider(
    providerKind: DecisionProviderKind,
  ): AiPlatformRouterProvider {
    // OpenRouter Decision has no platform key — a workspace uses its own.
    const parsed = aiPlatformRouterProviders.safeParse(providerKind)
    if (!parsed.success) {
      throw aiPlatformUnavailableException("notConfigured")
    }
    return parsed.data
  }

  assertProfileConnectionOperational(input: {
    connection: DecisionConnectionModel | null
    profile: DecisionProfileModel
    workspaceId: string
  }): void {
    const { connection, profile, workspaceId } = input
    if (
      !connection ||
      connection.workspaceId !== workspaceId ||
      connection.id !== profile.connectionId ||
      connection.status !== "enabled" ||
      !connection.modelCatalog.includes(profile.model)
    ) {
      throw new ChatbotXException(
        "Decision revision has no enabled compatible connection",
        "invalidDecisionReference",
      )
    }
  }

  private assertModelConfig(input: {
    defaultModel?: string | null
    modelCatalog: string[]
  }): void {
    if (input.modelCatalog.length === 0) {
      throw new ChatbotXException(
        "Decision connection must have at least one model",
        "invalidDecisionModel",
      )
    }
    if (
      input.defaultModel &&
      !input.modelCatalog.includes(input.defaultModel.trim())
    ) {
      throw new ChatbotXException(
        "Default decision model must be in the connection catalog",
        "invalidDecisionModel",
      )
    }
  }

  private async resolveEndpoint(input: {
    endpoint?: string | null
    providerKind: "systemOneCompatible" | "typesafe" | "openrouterDecision"
  }): Promise<string | null> {
    if (
      input.providerKind === "typesafe" ||
      input.providerKind === "openrouterDecision"
    ) {
      return null
    }
    if (!input.endpoint) {
      throw new ChatbotXException(
        "System One Compatible requires an endpoint",
        "invalidDecisionEndpoint",
      )
    }
    return await normalizeCompatibleEndpoint(input.endpoint)
  }
}

export const decisionConnectionService = new DecisionConnectionService()
