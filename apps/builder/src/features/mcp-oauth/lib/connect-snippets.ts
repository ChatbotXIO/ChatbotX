type McpConnectSnippetInput = {
  builderUrl: string
  mcpUrl: string
}

export type McpConnectSnippets = {
  streamableUrl: string
  sseUrl: string
  claudeAi: string
  claudeCode: string
  claudeDesktop: string
  cursor: string
  chatgpt: string
  openclawInstall: string
  openclawLogin: string
  hermes: string
  stdio: string
}

export const buildMcpConnectSnippets = ({
  builderUrl,
  mcpUrl,
}: McpConnectSnippetInput): McpConnectSnippets => {
  // No workspace id: the user picks the workspace on the OAuth consent
  // screen, so one URL serves every account. Every client set up by hand gets
  // the default endpoint, the only one that reaches the full tool catalog; the
  // `/openai` and `/claude` profiles belong to the directory plugins.
  const streamableUrl = `${mcpUrl}/messages`
  const sseUrl = `${mcpUrl}/sse`
  const httpConfig = JSON.stringify(
    {
      mcpServers: {
        mcp: {
          type: "http",
          url: streamableUrl,
        },
      },
    },
    null,
    2,
  )

  return {
    streamableUrl,
    sseUrl,
    claudeAi: streamableUrl,
    claudeCode: `claude mcp add mcp -t http -s user "${streamableUrl}"`,
    claudeDesktop: httpConfig,
    cursor: httpConfig,
    chatgpt: streamableUrl,
    openclawInstall: "openclaw plugins install clawhub:@chatbotx/chatbotx",
    openclawLogin: "openclaw mcp login chatbotx",
    // Hermes Agent: ~/.hermes/config.yaml; `auth: oauth` runs the browser flow.
    hermes: [
      "mcp_servers:",
      "  mcp:",
      `    url: "${streamableUrl}"`,
      "    auth: oauth",
    ].join("\n"),
    stdio: `CHATBOTX_API_URL=${builderUrl}/api CHATBOTX_API_KEY=<workspace-token> npx -y chatbotx-mcp`,
  }
}
