// @vitest-environment node
import { describe, expect, test, vi } from "vitest"

const SECRET_FIELD = /apiKey|secret/

vi.mock("@chatbotx.io/business", () => ({
  aiPlatformCredentialService: {
    listSettings: async ({ userId }: { userId: string | undefined }) => [
      ...["openai", "gemini", "claude", "deepseek", "muse"].map((provider) => ({
        kind: "agent",
        provider,
        configured: provider === "openai" && userId === undefined,
        enabled: provider === "openai" && userId === undefined,
        updatedAt: null,
        modelCount: 0,
      })),
      ...["typesafe"].map((provider) => ({
        kind: "router",
        provider,
        configured: false,
        enabled: false,
        updatedAt: null,
        modelCount: 0,
      })),
    ],
    getPolicy: async () => ({
      configured: true,
      rows: [
        { model: "gpt-5.4-mini", capability: "chat", deductionMessages: 2 },
      ],
    }),
  },
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock(
  "../src/features/ai-providers/ai-provider/ai-provider-settings",
  () => ({
    AiProviderSettings() {
      return null
    },
  }),
)
vi.mock("../src/features/ai-providers/ai-router/ai-router-settings", () => ({
  AiRouterSettings() {
    return null
  },
}))

const { ManageAiProviders } = await import(
  "../src/features/ai-providers/manage-ai-providers"
)

type Element = { props: { children?: unknown }; type: unknown }
const collect = (node: unknown, out: Element[] = []): Element[] => {
  if (Array.isArray(node)) {
    for (const child of node) {
      collect(child, out)
    }
  } else if (node && typeof node === "object" && "props" in node) {
    out.push(node as Element)
    collect((node as Element).props.children, out)
  }
  return out
}

describe("ManageAiProviders", () => {
  test("renders five agent cards and one router card without any key", async () => {
    const tree = await ManageAiProviders({ userId: undefined })
    const elements = collect(tree)
    const cards = elements.filter(
      (element) =>
        typeof element.type === "function" &&
        ["AiProviderSettings", "AiRouterSettings"].includes(
          (element.type as { name: string }).name,
        ),
    )
    const agent = cards.filter(
      (card) => (card.type as { name: string }).name === "AiProviderSettings",
    )
    const router = cards.filter(
      (card) => (card.type as { name: string }).name === "AiRouterSettings",
    )
    expect(
      agent.map((card) => (card.props as { provider: string }).provider),
    ).toEqual(["openai", "gemini", "claude", "deepseek", "muse"])
    expect(
      router.map(
        (card) => (card.props as { providerKind: string }).providerKind,
      ),
    ).toEqual(["typesafe"])
    expect(agent[0]?.props).toMatchObject({
      title: "aiProviders.openai",
      view: {
        configured: true,
        enabled: true,
      },
    })
    expect(JSON.stringify(cards.map((card) => card.props))).not.toMatch(
      SECRET_FIELD,
    )
  })

  test.each([
    [undefined, "platform"],
    ["reseller-1", "user"],
  ] as const)("userId %s passes scope %s to every card", async (userId, scope) => {
    const cards = collect(await ManageAiProviders({ userId })).filter(
      (element) =>
        typeof element.type === "function" &&
        ["AiProviderSettings", "AiRouterSettings"].includes(
          (element.type as { name: string }).name,
        ),
    )
    expect(cards).toHaveLength(6)
    for (const card of cards) {
      expect(card.props).toMatchObject({ scope })
    }
  })
})
