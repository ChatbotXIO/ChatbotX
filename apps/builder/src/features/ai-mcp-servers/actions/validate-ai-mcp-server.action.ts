import { createMCPClient, type MCPClient } from "@ai-sdk/mcp"
import {
  aiMcpServerService,
  assertSafeMcpEndpoint,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { aiMcpServerAuthTypes } from "@chatbotx.io/database/partials"
import { resolveBotFieldVariableText } from "@chatbotx.io/variables/bot-field-variable-resolver"
import { getTranslations } from "next-intl/server"
import type { ValidatePrivateAIMcpServerRequest } from "../schema/action"

export const validateAIMcpServer = async ({
  parsedInput,
}: {
  parsedInput: ValidatePrivateAIMcpServerRequest & { workspaceId: string }
}) => {
  await assertSafeMcpEndpoint(parsedInput.url)

  const stored = parsedInput.id
    ? await aiMcpServerService.findBy({
        where: { id: parsedInput.id, workspaceId: parsedInput.workspaceId },
      })
    : undefined
  const resolved = aiMcpServerService.resolveKeptAuth(stored, parsedInput)
  if (!resolved.ok) {
    const t = await getTranslations()
    const fields =
      resolved.missing === "token"
        ? t("fields.authToken.label")
        : resolved.missing.map(({ header }) => header).join(", ")
    throw new ChatbotXException(
      `${fields}: ${t("validation.form.required")}`,
      "mcpSecretRequired",
      400,
    )
  }
  const { auth } = resolved

  const headers: Record<string, string> = {}
  if (auth.type === aiMcpServerAuthTypes.enum.token) {
    const resolution = await resolveBotFieldVariableText({
      text: auth.token,
      workspaceId: parsedInput.workspaceId,
    })
    if (resolution.status !== "resolved") {
      throw new ChatbotXException(
        "Unable to validate MCP server.",
        "invalidMcpTokenTemplate",
        400,
      )
    }
    headers.Authorization = `Bearer ${resolution.value}`
  } else if (auth.type === aiMcpServerAuthTypes.enum.header) {
    for (const header of auth.headers) {
      headers[header.header] = header.value
    }
  }

  let httpClient: MCPClient | null = null

  try {
    httpClient = await createMCPClient({
      transport: {
        type: "http",
        url: parsedInput.url,
        headers,
        redirect: "error",
      },
    })

    const tools = await httpClient.tools()
    const toolKeys = Object.keys(tools)

    return JSON.parse(
      JSON.stringify(
        Object.fromEntries(toolKeys.map((key) => [key, tools[key]])),
      ),
    )
  } finally {
    if (httpClient) {
      await httpClient.close()
    }
  }
}
