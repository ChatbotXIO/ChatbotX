// @vitest-environment jsdom

/** Error Logs name the leadconnector provider by the workspace's own name. */

import { errorLogProvidersMatchingLabel } from "@chatbotx.io/utils/error-log"
import type { ReactElement } from "react"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { getColumns } from "@/features/error-logs/error-logs-table-columns"
import { type Mounted, mount } from "./helpers/google-ads-ui"

describe("error log table: type column", () => {
  let ui: Mounted
  beforeEach(() => {
    ui = mount()
  })
  afterEach(() => ui.unmount())

  const renderType = (action: string, leadConnectorName?: string) => {
    const column = getColumns({
      t: ((key: string) => key) as never,
      setRowAction: () => undefined,
      leadConnectorName,
    }).find((item) => item.id === "action")
    const Cell = column?.cell as (props: { row: unknown }) => ReactElement
    ui.render(<Cell row={{ original: { action } }} />)
    return ui.container.textContent
  }

  test("shows the custom name on a leadconnector row", () => {
    expect(renderType("leadconnector", "Acme CRM")).toBe("Acme CRM")
  })

  test("shows markup and braces as plain text", () => {
    expect(renderType("leadconnector", "<b>{name}</b>'s")).toBe(
      "<b>{name}</b>'s",
    )
    expect(ui.container.querySelector("b")).toBeNull()
  })

  test("leaves other providers and a table without a name alone", () => {
    expect(renderType("smtp", "Acme CRM")).toBe("Email")
    expect(renderType("leadconnector")).toBe("LeadConnector")
  })
})

describe("searching by the name on screen", () => {
  const overrides = { leadconnector: "Acme CRM" }

  test("the custom name finds the provider", () => {
    expect(errorLogProvidersMatchingLabel("acme", overrides)).toEqual([
      "leadconnector",
    ])
  })

  test("another tenant's name and the replaced name do not", () => {
    expect(errorLogProvidersMatchingLabel("Globex CRM", overrides)).toEqual([])
    expect(errorLogProvidersMatchingLabel("LeadConnector", overrides)).toEqual(
      [],
    )
  })
})
