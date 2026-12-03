// @vitest-environment jsdom

import type { TimeDisplayFormat } from "@chatbotx.io/database/partials"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { ContactAppointmentResource } from "@/features/appointments/schema/resource"
import { ContactAppointmentsList } from "@/features/contacts/components/contact-appointments-list"
import { WorkspaceDisplaySettingsProvider } from "@/features/workspaces/provider/workspace-display-settings-provider"

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({
    dateTime: (value: Date, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("en", { timeZone: "UTC", ...options }).format(
        value,
      ),
  }),
}))

const appointment = {
  id: "a-1",
  scheduleUrl: "https://example.com/a-1",
  status: "scheduled",
  calendarName: "Demo call",
  startAt: "2026-10-20T08:00:00Z",
  inviteeTimezone: "Asia/Ho_Chi_Minh",
} as unknown as ContactAppointmentResource

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
})

describe("ContactAppointmentsList time", () => {
  test.each([
    ["24-hour", "Oct 20, 2026, 15:00"],
    ["12-hour", "Oct 20, 2026, 3:00 PM"],
  ] as const satisfies readonly (readonly [
    TimeDisplayFormat,
    string,
  ])[])("shows the start in the invitee's timezone in the workspace %s format", (timeDisplayFormat, expected) => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root?.render(
        <WorkspaceDisplaySettingsProvider timeDisplayFormat={timeDisplayFormat}>
          <ContactAppointmentsList appointments={[appointment]} />
        </WorkspaceDisplaySettingsProvider>,
      )
    })

    expect(container.textContent?.replaceAll(" ", " ")).toContain(expected)
  })
})
