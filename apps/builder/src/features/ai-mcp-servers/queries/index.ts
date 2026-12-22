import { aiMcpServerService } from "@chatbotx.io/business"
import type { AIMcpServerAuth } from "@chatbotx.io/database/partials"
import { assertCurrentUserCanAccessChatbot } from "@/lib/auth/utils"
import type {
  ListAIMcpServersRequest,
  ListAIMcpServersResponse,
} from "../schema/action"
import type { AIMcpServerResource } from "../schema/resource"

const redactAuth = (auth: AIMcpServerAuth): AIMcpServerResource["auth"] =>
  auth.type === "header"
    ? {
        type: auth.type,
        headers: auth.headers.map(({ header }) => ({ header })),
      }
    : { type: auth.type }

export async function listAIMcpServers(
  input: ListAIMcpServersRequest,
): Promise<ListAIMcpServersResponse & { pageCount: number }> {
  await assertCurrentUserCanAccessChatbot(input.workspaceId)

  const { data, pageCount } = await aiMcpServerService.listAIMcpServers(input)

  return {
    data: data.map((row) => ({ ...row, auth: redactAuth(row.auth) })),
    pageCount,
  }
}
