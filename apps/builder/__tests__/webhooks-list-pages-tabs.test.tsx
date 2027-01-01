// @vitest-environment node

import type { ReactElement } from "react"
import { expect, test, vi } from "vitest"

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}))
vi.mock("@/lib/auth/require-workspace-permission", () => ({
  resolveGuardedWorkspaceId: vi.fn(async () => "1"),
}))
vi.mock("@/features/webhooks/queries", () => ({
  getWebhooks: vi.fn(async () => ({ data: [] })),
}))
vi.mock("@/features/webhooks/webhooks-table", () => ({
  WebhooksTable: () => null,
}))
vi.mock("@/features/folders/shared-folder-slot", () => ({
  default: () => null,
}))
vi.mock("@/features/inbound-webhooks/queries", () => ({
  listInboundWebhooks: vi.fn(async () => ({ data: [] })),
}))
vi.mock(
  "@/features/inbound-webhooks/components/inbound-webhooks-table",
  () => ({ InboundWebhooksTable: () => null }),
)

const { WebhooksTabs } = await import("@/features/webhooks/webhooks-tabs")
const { default: OutboundWebhooksPage } = await import(
  "../src/app/space/[workspaceId]/(has-folder)/webhooks/page"
)
const { default: InboundWebhooksPage } = await import(
  "../src/app/space/[workspaceId]/inbound-webhooks/page"
)

type PageElement = ReactElement<{
  children: ReactElement<{ active?: string }>[]
}>

const pageProps = {
  params: Promise.resolve({ workspaceId: "1" }),
  searchParams: Promise.resolve({}),
}

// AppTab's pending skeleton hides only the siblings after the strip, so the
// strip must come first on both pages.
test.each([
  ["outbound", OutboundWebhooksPage],
  ["inbound", InboundWebhooksPage],
])("the %s list opens with the Webhooks tabs on its own tab", async (active, Page) => {
  const page = (await Page(pageProps)) as PageElement
  const [strip, content] = page.props.children

  expect(strip.type).toBe(WebhooksTabs)
  expect(strip.props.active).toBe(active)
  expect(content).toBeDefined()
})
