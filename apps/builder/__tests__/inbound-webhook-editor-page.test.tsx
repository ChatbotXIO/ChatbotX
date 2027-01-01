// @vitest-environment node

import type { ReactElement } from "react"
import { expect, test, vi } from "vitest"

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("notFound")
  }),
}))
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}))
vi.mock("@/lib/auth/require-workspace-permission", () => ({
  requireWorkspacePermission: vi.fn(),
}))
vi.mock("@/features/inbound-webhooks/queries", () => ({
  findInboundWebhookForEditor: vi.fn(async () => ({
    id: "5",
    name: "Orders",
  })),
}))
vi.mock(
  "@/features/inbound-webhooks/components/inbound-webhook-editor",
  () => ({
    InboundWebhookEditor: () => null,
  }),
)
vi.mock("@/features/templates/components/locked-editor-guard", () => ({
  LockedEditorGuard: () => null,
}))
vi.mock("@/components/app-breadcrumb", () => ({ AppBreadcrumb: () => null }))

const { default: EditorPage } = await import(
  "../src/app/space/[workspaceId]/inbound-webhooks/[id]/page"
)

test("the breadcrumb starts at Webhooks and keeps the inbound list", async () => {
  const page = (await EditorPage({
    params: Promise.resolve({ workspaceId: "1", id: "5" }),
  })) as ReactElement<{ children: ReactElement<{ items: unknown }>[] }>

  expect(page.props.children[0].props.items).toEqual([
    { label: "webhooks.title", href: "/space/1/webhooks" },
    { label: "inboundWebhooks.title", href: "/space/1/inbound-webhooks" },
    { label: "Orders", href: "" },
  ])
})
