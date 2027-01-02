import { NextIntlClientProvider } from "next-intl"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

const state = vi.hoisted(() => ({ enabled: true }))

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: { enabled: state.enabled } }),
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "1" }))

import { NeedsAttentionChip } from "../src/features/conversation-intelligence/components/needs-attention-chip"

const render = (needsAttention?: true) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages}>
      <NeedsAttentionChip
        filters={needsAttention ? { needsAttention } : {}}
        onChange={() => undefined}
      />
    </NextIntlClientProvider>,
  )

describe("NeedsAttentionChip", () => {
  test("is an icon-only toolbar item with the label as its name and no count badge", () => {
    const html = render()

    expect(html).toContain('data-testid="ai-insights-icon"')
    expect(html).toContain('aria-label="Needs Attention"')
    expect(html).not.toContain("</span>")
  })

  test("renders nothing while the feature is off, unless its filter is still applied", () => {
    state.enabled = false
    expect(render()).toBe("")
    const html = render(true)
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain('aria-label="Needs Attention"')
    state.enabled = true
  })
})
