import { describeDatabaseError } from "@chatbotx.io/database/client"

const transientCodes = new Set([
  "53300", // too many connections
  "57P01",
  "57P02",
  "57P03",
  "40001",
  "40P01",
  "55P03",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
])

export class RetryableReplyReadError extends Error {}

// Only mark reads that precede any provider, tool or Flow dispatch. The same
// error after dispatch is ambiguous and replaying the job can send twice.
export function rethrowReplyReadError(error: unknown): never {
  const { code } = describeDatabaseError(error)
  if (code && (code.startsWith("08") || transientCodes.has(code))) {
    throw new RetryableReplyReadError(`Reply lookup failed (${code})`, {
      cause: error,
    })
  }
  throw error
}
