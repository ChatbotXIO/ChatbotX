// @vitest-environment jsdom

import { Form } from "@chatbotx.io/ui/components/ui/form"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { useForm } from "react-hook-form"
import { describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({
  useFormatter: () => ({ dateTime: () => "" }),
  useLocale: () => "en",
  useTranslations: () => (key: string) => key,
}))

import { BotFieldValueInput } from "@/features/bot-fields/account-field-value-input"
import {
  useTimeDisplayFormat,
  WorkspaceDisplaySettingsProvider,
} from "@/features/workspaces/provider/workspace-display-settings-provider"

const STORED = "2026-11-10 14:05"

function Host({ withWorkspaceFormat }: { withWorkspaceFormat: boolean }) {
  const { datePickerProps } = useTimeDisplayFormat()
  const form = useForm({ defaultValues: { value: STORED } })
  return (
    <Form {...form}>
      <BotFieldValueInput
        datePickerProps={withWorkspaceFormat ? datePickerProps : undefined}
        type="datetime"
      />
    </Form>
  )
}

function mount(node: React.ReactNode) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  act(() => root.render(node))
  return { container, unmount: () => act(() => root.unmount()) }
}

describe("BotFieldValueInput datetime", () => {
  test("shows a 12-hour display when the Inbox passes the workspace format", () => {
    const { container, unmount } = mount(
      <WorkspaceDisplaySettingsProvider timeDisplayFormat="12-hour">
        <Host withWorkspaceFormat />
      </WorkspaceDisplaySettingsProvider>,
    )
    expect(container.textContent).toContain("2026-11-10 2:05 PM")
    unmount()
  })

  test.each([
    ["no datePickerProps", false, "12-hour"],
    ["a 24-hour workspace", true, "24-hour"],
  ] as const)("keeps today's yyyy-MM-dd HH:mm display with %s", (_label, withWorkspaceFormat, timeDisplayFormat) => {
    const { container, unmount } = mount(
      <WorkspaceDisplaySettingsProvider timeDisplayFormat={timeDisplayFormat}>
        <Host withWorkspaceFormat={withWorkspaceFormat} />
      </WorkspaceDisplaySettingsProvider>,
    )
    expect(container.textContent).toContain(STORED)
    unmount()
  })
})
