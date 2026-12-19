import { fileURLToPath } from "node:url"
import nextjsConfig from "@chatbotx.io/vitest-config/nextjs"
import { mergeConfig, type ViteUserConfig } from "vitest/config"

const setupBroadcastChannelPath = fileURLToPath(
  new URL("./vitest.setup-broadcast-channel.ts", import.meta.url),
)

const config: ViteUserConfig = mergeConfig(nextjsConfig, {
  test: { setupFiles: [setupBroadcastChannelPath] },
})

export default config
