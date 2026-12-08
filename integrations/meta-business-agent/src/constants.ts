export const API_URL = "https://api.facebook.com"
export const API_VERSION = "2.0.0"
export const REQUEST_TIMEOUT_MS = 15_000
/** Meta stops a connector tool call after 30 s; leave room for the response. */
export const RUN_TOOL_TIMEOUT_MS = 35_000
/**
 * `agent_test` runs the whole agent pipeline synchronously (the reference states no
 * time limit). Live, a plain reply took 11-14 s and every turn that called store
 * tools passed 15 s. A turn is one model pass plus tool calls of up to 30 s each, so
 * 75 s covers two sequential tool calls and still ends before Cloudflare's 100 s
 * proxy limit in front of the builder.
 */
export const AGENT_TEST_TIMEOUT_MS = 75_000
/** A knowledge file is streamed up to 100 MB; this bounds the whole upload. */
export const FILE_UPLOAD_TIMEOUT_MS = 600_000
/** Meta's limit for one knowledge file. */
export const MAX_KNOWLEDGE_FILE_BYTES = 100_000_000
/** The file types Meta documents for a knowledge file; csv and xlsx depend on Meta's own extraction. */
export const KNOWLEDGE_FILE_EXTENSIONS = [
  "pdf",
  "doc",
  "docx",
  "png",
  "jpg",
  "jpeg",
] as const
