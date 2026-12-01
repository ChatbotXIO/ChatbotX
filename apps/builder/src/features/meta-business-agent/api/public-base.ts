export const BASE = "/v1/inboxes/{inboxId}/meta-business-agent"
export const tags = ["Integrations"]

/** The inbox a public procedure acts on: the token's workspace and the input's inbox. */
export const refFrom = (
  context: { workspace: { id: string } },
  input: { inboxId: string },
) => ({ workspaceId: context.workspace.id, inboxId: input.inboxId })
