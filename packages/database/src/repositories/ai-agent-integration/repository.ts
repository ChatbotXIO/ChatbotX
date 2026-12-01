import { type DatabaseClient, db, eq } from "../../client"
import type { AiPlatformAgentProvider } from "../../partials/platform-ai-credential"
import {
  integrationClaudeModel,
  integrationDeepseekModel,
  integrationGeminiModel,
  integrationMuseModel,
  integrationOpenaiModel,
} from "../../schema"

// A function, not a module-level map: evaluated per call so importing the
// repositories barrel never touches these tables at load time.
const tableFor = (provider: AiPlatformAgentProvider) => {
  switch (provider) {
    case "claude":
      return integrationClaudeModel
    case "deepseek":
      return integrationDeepseekModel
    case "gemini":
      return integrationGeminiModel
    case "muse":
      return integrationMuseModel
    case "openai":
      return integrationOpenaiModel
    default:
      throw new Error(`Unknown AI Agent provider: ${provider satisfies never}`)
  }
}

/** The stored model and auth of a workspace's (singleton) AI Agent integration. */
export type StoredAgentIntegration = { model: string; auth: unknown }

/**
 * Read-only view of the workspace-singleton AI Agent integration rows, for
 * the platform-key model gates (which model a switch to the platform key
 * runs, and whether a provider runs on it).
 */
class AiAgentIntegrationRepository {
  async findForWorkspace(props: {
    workspaceId: string
    provider: AiPlatformAgentProvider
    tx?: DatabaseClient
  }): Promise<StoredAgentIntegration | undefined> {
    const { workspaceId, provider, tx = db } = props
    const table = tableFor(provider)
    const [row] = await tx
      .select({ model: table.model, auth: table.auth })
      .from(table)
      .where(eq(table.workspaceId, workspaceId))
      .limit(1)
    return row
  }
}

export const aiAgentIntegrationRepository = new AiAgentIntegrationRepository()
