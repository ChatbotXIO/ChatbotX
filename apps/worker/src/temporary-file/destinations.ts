import {
  createMetaBusinessAgentKnowledgeDestination,
  type TemporaryFileDestinations,
} from "@chatbotx.io/business"
import { uploadKnowledgeFile } from "@chatbotx.io/integration-meta-business-agent/node/file-upload"
import { metaBusinessAgentGateway } from "../lib/meta-business-agent-gateway"

/**
 * Where each purpose's files go. The one place a new feature registers its
 * destination: the map is exhaustive over `TemporaryFilePurpose`.
 */
export const temporaryFileDestinations: TemporaryFileDestinations = {
  metaBusinessAgentKnowledge: createMetaBusinessAgentKnowledgeDestination(
    metaBusinessAgentGateway,
    uploadKnowledgeFile,
  ),
}
