import { expect, test, vi } from "vitest"

vi.mock("@/env", () => ({ env: {} }))
vi.mock("@/lib/oauth-broker", () => ({
  getBrokerOrigin: () => "https://broker.example.test",
}))

const { buildMinigamePlayUrl } = await import(
  "@/features/minigames/lib/play-url"
)

test("is the edit page's Copy URL: the short link, with the per-contact code left as a variable", () => {
  expect(buildMinigamePlayUrl("123")).toBe(
    "https://broker.example.test/mg/{{minigame_code:123}}",
  )
})
