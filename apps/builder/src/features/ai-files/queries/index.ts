"use server"

import { aiFileService } from "@chatbotx.io/business"
import { assertCurrentUserCanAccessChatbot } from "@/lib/auth/utils"
import type { ListAIFilesRequest, ListAIFilesResponse } from "../schema"

export async function listAIFiles(
  input: ListAIFilesRequest,
): Promise<ListAIFilesResponse> {
  await assertCurrentUserCanAccessChatbot(input.workspaceId)

  const [data, embeddingTarget] = await Promise.all([
    aiFileService.listWithEmbeddingStatus({ workspaceId: input.workspaceId }),
    aiFileService.getEmbeddingTarget(input.workspaceId),
  ])
  return { data, embeddingTarget }
}

export async function getAIFile(input: { workspaceId: string; id: string }) {
  await assertCurrentUserCanAccessChatbot(input.workspaceId)
  return await aiFileService.findWithProcessing({
    where: { id: input.id, workspaceId: input.workspaceId },
  })
}
