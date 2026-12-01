import { createEnv } from "@t3-oss/env-core"
import { z } from "zod"

export const keys = () =>
  createEnv({
    server: {
      NEXT_PUBLIC_EDITION: z
        .enum(["community", "enterprise", "cloud"])
        .default("community"),
      NEXT_PUBLIC_BUILDER_URL: z.url().default("http://localhost:3123"),
      PLATFORM_ADMIN_EMAIL: z.email().optional(),
      LICENSE_KEY: z.string().optional(),
      LICENSE_REFRESH_URL: z
        .url()
        .default("https://chatbotx.io/api/licenses/refresh"),
      LICENSE_REFRESH_ENABLED: z.stringbool().default(true),
      SUPPORT_ACCESS_REQUIRE_CONSENT: z.stringbool().default(true),
      // Kill-switch for platform-managed AI provider keys. Must be flipped on
      // uniformly on builder and worker, only after every replica runs the
      // runtime boundary (docs/ai-billing/ai-platform-providers.md). BYOK never reads it.
      PLATFORM_AI_PROVIDERS_ENABLED: z.stringbool().default(false),
    },
    runtimeEnv: process.env,
  })

export const env = keys()

export const isCommunity = () => keys().NEXT_PUBLIC_EDITION === "community"
export const isEnterprise = () => keys().NEXT_PUBLIC_EDITION === "enterprise"
export const isCloud = () => keys().NEXT_PUBLIC_EDITION === "cloud"
