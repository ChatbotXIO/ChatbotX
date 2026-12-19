import type { AiPlatformScopeKind } from "../schema/action"

/** Base path of the AI Platform screen of each scope. */
export const aiPlatformBasePath = {
  platform: "/admin/ai-platform",
  reseller: "/manage/ai-platform",
} as const satisfies Record<AiPlatformScopeKind, string>

export const aiPlatformSubPages = ["providers", "usage"] as const
export type AiPlatformSubPage = (typeof aiPlatformSubPages)[number]
