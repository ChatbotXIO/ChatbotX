import { createEnv } from "@t3-oss/env-core"
import { z } from "zod"
import { SAFETY_RULES } from "./server/safety-instructions"

const defaultMcpInstructions = [
  "Use tools for workspace data and actions; users do not need API names.",
  "Call a suitable listed tool directly. Search hidden or unlisted capabilities with search_tools using one action plus one resource in English or supported Vietnamese, Spanish, French, or Chinese; inspect the returned inputSchema before call_tool.",
  "Split workflows into goals. Resolve names through filtered lists, pagination, and counts; use a user-provided stable ID, email, or phone when the schema accepts it. Ask for an observed disambiguator when names match more than once; do not select the first row or fabricate an empty result.",
  "For each requested create, modify, send, schedule, publish, or book action, wait for the result. A plan, schema lookup, validation, or natural-language answer is not completion.",
  ...SAFETY_RULES,
  "Before a change that reaches many contacts or records (bulk edits, deletes, broadcasts), state how many it affects.",
  "Reply to an explicit conversation with messages_create and its conversationId; do not replace it with a contact-level send. Preserve the selected inbox and channel.",
  "For flows, use schemas_flow_spec and capabilities_get when authoring referenced entities; pass the target channel to capabilities_get before authoring a channel-bound FlowSpec, validate the exact spec before a requested publish, and use nullable folder fields as null rather than guessing an ID. Draft-only requests never publish or send.",
  "For broadcasts, resolve content, channel/inbox, audience, and timezone before scheduling. Create a draft, inspect its audience when requested, then schedule only the requested future instant. Missing content requires a question, not reuse of another broadcast. A repeating broadcast needs a repeat rule (frequency, interval, time of day, IANA timezone, start date); preview it before scheduling, and read its skipped or missed slots from the occurrences, not from the broadcast list.",
  "For appointments, when the user supplies a calendar or contact name plus a date, time, and timezone, resolve those names through filtered calendar/contact lists; this is sufficient to continue unless a lookup is empty or ambiguous. A calendar name is never an inbox, agent, team, conversation, or analytics target. Search for appointment calendar listing if it is not listed, select the observed calendar ID, call its availability operation, then book exactly once with the observed calendar/contact IDs and requested instant. A rejected or unavailable booking must not choose another time or retry automatically.",
  "When OAuth or connection output includes a URL, nextAction, or awaiting_selection, present that checkpoint and wait for user completion before reading the resulting connection state.",
  "Never claim success after isError, 403, 404, 422, or a business failure. A 422 may be corrected before a later validation, but never bypass permission or duplicate an applied mutation.",
  "Answer in the user's language. Distinguish created, queued, accepted, and delivered; state actions not performed.",
].join(" ")

const MCP_BASE_PATH_PATTERN = /^(\/[A-Za-z0-9._~-]+)*$/

export const env = createEnv({
  server: {
    CHATBOTX_API_KEY: z.string().trim().default(""),
    CHATBOTX_API_URL: z.url().default("https://app.chatbotx.io/api"),
    CHATBOTX_ALLOW_SELF_SIGNED_CERT: z.enum(["true", "false"]).optional(),
    CHATBOTX_MCP_TRANSPORT: z.enum(["stdio", "sse", "both"]).default("both"),
    CHATBOTX_MCP_HOST: z.string().default("0.0.0.0"),
    CHATBOTX_MCP_PORT: z.coerce.number().int().positive().default(3333),
    // Prefix of every HTTP route: <base>/messages, <base>/sse, <base>/openai,
    // <base>/claude. Empty when the proxy strips the prefix; "/mcp" when it
    // forwards /mcp/* unchanged (production).
    CHATBOTX_MCP_BASE_PATH: z
      .string()
      .regex(
        MCP_BASE_PATH_PATTERN,
        'Use "" or a path such as "/mcp": leading slash, no trailing slash',
      )
      .refine(
        (value) => !value.startsWith("/.well-known"),
        "Must not overlap the OAuth metadata routes under /.well-known",
      )
      .default(""),
    CHATBOTX_MCP_CORS_ORIGIN: z.string().default("*"),
    // Comma-separated Origins allowed on the OpenAI endpoint (plus the public
    // URL origin). A request without an Origin header is allowed.
    CHATBOTX_MCP_ALLOWED_ORIGINS: z
      .string()
      .default("https://chatgpt.com,https://chat.openai.com"),
    // Same rule for the Claude endpoint. Claude's hosted apps and Claude Code
    // connect server-side without an Origin; browsers on claude.ai send one.
    CHATBOTX_MCP_CLAUDE_ALLOWED_ORIGINS: z
      .string()
      .default("https://claude.ai,https://claude.com"),
    // Catalog tools on the Claude endpoint (search, describe and run operations
    // outside its fixed list). "read" serves search, describe and read; "write"
    // adds the separate write and delete tools (default). "off" serves none.
    CHATBOTX_MCP_CLAUDE_CATALOG: z
      .enum(["off", "read", "write"])
      .default("write"),
    // Sessions idle longer than this are closed and evicted (default 30 min).
    CHATBOTX_MCP_SESSION_IDLE_TTL_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(1_800_000),
    // Requests per minute per credential on every MCP route, counted in this
    // process. 0 disables the limit.
    CHATBOTX_MCP_RATE_LIMIT_PER_MINUTE: z.coerce
      .number()
      .int()
      .nonnegative()
      .default(600),
    // Rejected credentials per minute per client IP before that IP is
    // refused without introspecting further tokens. Off (0) by default: it is
    // only safe once CHATBOTX_MCP_TRUSTED_PROXY_HOPS yields the real client.
    CHATBOTX_MCP_AUTH_FAILURE_LIMIT_PER_MINUTE: z.coerce
      .number()
      .int()
      .nonnegative()
      .default(0),
    // Proxies in front of this server that append to X-Forwarded-For. The
    // client IP is read that many entries from the right; 0 uses the socket.
    CHATBOTX_MCP_TRUSTED_PROXY_HOPS: z.coerce
      .number()
      .int()
      .nonnegative()
      .default(0),
    // Accept `?workspace_token=` / `?token=` on the default profile. Tokens in
    // URLs leak into proxy and access logs; "false" accepts header tokens
    // only. The connector profiles never accept them.
    CHATBOTX_MCP_ALLOW_QUERY_TOKEN: z.enum(["true", "false"]).default("true"),
    CHATBOTX_MCP_OAUTH_ENABLED: z.enum(["true", "false"]).default("true"),
    CHATBOTX_MCP_OAUTH_ISSUER: z.url().optional(),
    CHATBOTX_MCP_PUBLIC_URL: z.url().optional(),
    // White-label MCP OAuth: also serve `/mcp/messages` and `/mcp/sse` on
    // reseller custom domains. The origin comes from X-Forwarded-Host/-Proto
    // (set by the proxy); each domain is its own OAuth issuer and resource.
    // The builder remains the authority: a host with no active tenant never
    // verifies a token. Connector profiles stay platform-only.
    CHATBOTX_MCP_MULTI_HOST: z.stringbool().default(false),
    CHATBOTX_MCP_SERVER_NAME: z.string().optional(),
    CHATBOTX_MCP_SERVER_INSTRUCTIONS: z
      .string()
      .default(defaultMcpInstructions),
    // How long the fetched OpenAPI spec (and the tool list derived from it) is
    // trusted before the next `tools/list` call triggers a background
    // re-fetch. Previously loaded once at process boot and never refreshed —
    // a new/changed public endpoint never appeared without restarting the
    // server.
    CHATBOTX_SPEC_TTL_MS: z.coerce.number().int().positive().default(300_000),
    CHATBOTX_HTTP_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(30_000),
  },
  runtimeEnv: process.env,
})
