import { sql } from "drizzle-orm"

// PostgreSQL 18 RETURNING exposes the row before the write. Keep no-op
// updates visible to callers, but only wake Insights for actual source changes.
export const wasIntelligenceSource = sql<boolean>`old."deletedAt" IS NULL
  AND old."sendError" IS NULL AND old.type = 'message'
  AND old."messageType" IN ('incoming', 'outgoing')
  AND old."senderType" IN ('contact', 'user', 'bot')
  AND coalesce(old.text, '') ~ '[^[:space:]]'`
