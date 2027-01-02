import { NextIntlClientProvider } from "next-intl"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

const settings = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
}))

vi.mock(
  "../src/features/conversation-intelligence/hooks/use-intelligence",
  () => ({ useIntelligenceSettings: () => settings.state }),
)

import { IntelligenceSettingsCard } from "../src/features/conversation-intelligence/components/settings-card"

const render = () =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages}>
      <IntelligenceSettingsCard workspaceId="1" />
    </NextIntlClientProvider>,
  )

const t = messages.conversationIntelligence
const STATE_TEXT = />(Enabled|Not enabled)</

describe("IntelligenceSettingsCard (Settings → General)", () => {
  beforeEach(() => {
    settings.state = {}
  })

  test.each([
    true,
    false,
  ])("shows the feature description, not the state, when enabled is %s", (enabled) => {
    settings.state = {
      isPending: false,
      isError: false,
      data: { enabled },
    }
    const html = render()

    expect(html).toContain(t.title)
    expect(html).toContain(t.manage)
    expect(html).toContain(
      "Summarize inbox conversations and track customer issues.",
    )
    expect(html).toContain("/space/1/settings/conversation-intelligence")
    expect(html).not.toMatch(STATE_TEXT)
  })

  test("shows the error and a reload button when the settings fail to load", () => {
    settings.state = {
      isPending: false,
      isError: true,
      refetch: vi.fn(),
    }
    const html = render()

    expect(html).toContain(t.error)
    expect(html).toContain(t.reload)
    expect(html).not.toContain(t.activationHint)
  })
})
