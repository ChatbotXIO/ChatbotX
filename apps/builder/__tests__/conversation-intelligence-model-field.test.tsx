import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, test, vi } from "vitest"
import {
  connectedIntelligenceModels,
  ModelPriorityField,
} from "@/features/conversation-intelligence/components/model-priority-field"
import type { IntelligenceModelCatalog } from "@/features/conversation-intelligence/schema/resource"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
const catalog: IntelligenceModelCatalog = [
  {
    key: "aiPlatform",
    name: "aiPlatform",
    config: { kind: "aiPlatform", model: "actual-default" },
    models: [
      { value: "actual-default", label: "Actual Default Model" },
      { value: "another-model", label: "Another Model" },
    ],
    available: true,
    custom: false,
  },
]
let root: Root | undefined
function render(node: ReactNode) {
  const container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() => root?.render(node))
}
afterEach(() => {
  act(() => root?.unmount())
  document.body.replaceChildren()
})
test("legacy empty platform selection displays the real default model label before opening the dropdown", () => {
  render(
    <ModelPriorityField
      catalog={catalog}
      disabled={false}
      onChange={vi.fn()}
      value={[{ kind: "aiPlatform", model: "" }]}
    />,
  )
  expect(document.querySelector('[role="combobox"]')?.textContent).toContain(
    "Actual Default Model",
  )
  expect(document.body.textContent).not.toContain("Workspace default")
  expect(document.body.textContent).not.toContain("__default")
})
test("new settings pick the current default while explicit saved models are preserved", () => {
  expect(connectedIntelligenceModels(catalog, [])).toEqual([
    { kind: "aiPlatform", model: "actual-default" },
  ])
  const saved = [{ kind: "aiPlatform" as const, model: "another-model" }]
  expect(connectedIntelligenceModels(catalog, saved)).toEqual(saved)
  render(
    <ModelPriorityField
      catalog={catalog}
      disabled={false}
      onChange={vi.fn()}
      value={saved}
    />,
  )
  expect(document.querySelector('[role="combobox"]')?.textContent).toContain(
    "Another Model",
  )
})
