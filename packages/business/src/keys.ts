import { createEnv } from "@t3-oss/env-core"
import { z } from "zod"

/** The license refresh URL's last segment; its sibling actions replace it. */
export const LICENSE_REFRESH_URL_SUFFIX = /\/refresh\/?$/

export const keys = () =>
  createEnv({
    server: {
      NEXT_PUBLIC_EDITION: z
        .enum(["community", "enterprise", "cloud"])
        .default("community"),
      NEXT_PUBLIC_BUILDER_URL: z.url().default("http://localhost:3123"),
      PLATFORM_ADMIN_EMAIL: z.email().optional(),
      LICENSE_KEY: z.string().optional(),
      // The vendor's other license actions sit beside it (`…/redeem`), so it
      // must end in `/refresh`.
      LICENSE_REFRESH_URL: z
        .url()
        .regex(LICENSE_REFRESH_URL_SUFFIX, "must end in /refresh")
        .default("https://app.chatbotx.io/portal/api/licenses/refresh"),
      LICENSE_REFRESH_ENABLED: z.stringbool().default(true),
      SUPPORT_ACCESS_REQUIRE_CONSENT: z.stringbool().default(true),
    },
    runtimeEnv: process.env,
  })

export const env = keys()

export const isCommunity = () => keys().NEXT_PUBLIC_EDITION === "community"
export const isEnterprise = () => keys().NEXT_PUBLIC_EDITION === "enterprise"
export const isCloud = () => keys().NEXT_PUBLIC_EDITION === "cloud"
