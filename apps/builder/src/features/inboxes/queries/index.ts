import type {
  ListAllConnectedInboxesRequest,
  ListAllConnectedInboxesResponse,
  ListInboxContactCountsResponse,
  ListInboxesResponse,
} from "@chatbotx.io/business"
import { inboxService, type ListInboxesRequest } from "@chatbotx.io/business"

export async function listInboxes(
  input: ListInboxesRequest,
): Promise<ListInboxesResponse> {
  return await inboxService.list(input)
}

export async function listAllConnectedInboxes(
  input: ListAllConnectedInboxesRequest,
): Promise<ListAllConnectedInboxesResponse> {
  return await inboxService.listAllConnectedByWorkspace(input)
}

export async function listInboxContactCounts(
  workspaceId: string,
): Promise<ListInboxContactCountsResponse> {
  return await inboxService.listContactCounts(workspaceId)
}
