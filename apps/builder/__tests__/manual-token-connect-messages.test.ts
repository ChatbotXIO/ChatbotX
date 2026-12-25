import { describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

vi.mock("@/lib/orpc/orpc", () => ({ client: {} }))
vi.mock("@/lib/orpc/query", () => ({ orpc: {} }))

const { MANUAL_TOKEN_MESSAGE_KEYS } = await import(
  "../src/features/channel-connect/lib/manual-token-connect"
)
const { CONNECT_CHANNEL_REGISTRY } = await import(
  "../src/features/channel-connect/lib/registry"
)

const textAt = (path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      messages,
    )

describe("manual token connect messages", () => {
  const channels = Object.entries(CONNECT_CHANNEL_REGISTRY).flatMap(
    ([channel, entry]) =>
      "manualTokenConnect" in entry
        ? [[channel, entry.manualTokenConnect] as const]
        : [],
  )

  test.each(
    channels,
  )("%s provides every message key the shared components read", (_channel, config) => {
    const missing = MANUAL_TOKEN_MESSAGE_KEYS.filter(
      (key) => typeof textAt(`${config.messagesPrefix}.${key}`) !== "string",
    )

    expect(missing).toEqual([])
  })

  test.each(
    channels,
  )("%s names guide and group keys that exist", (_c, config) => {
    const keys = [
      config.guide.titleKey,
      ...config.guide.steps.map((step) => step.messageKey),
      ...config.scopes.groups.map((group) => group.titleKey),
      ...Object.values(config.scopes.featureKeys),
    ]

    expect(keys.filter((key) => typeof textAt(key) !== "string")).toEqual([])
  })
})
