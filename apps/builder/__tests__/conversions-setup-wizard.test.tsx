// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  query: {
    value: {
      isPending: false,
      isError: false,
      data: undefined as unknown,
      refetch: vi.fn(),
    },
  },
  invalidate: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useConversionDestination: () => mocks.query.value,
  useInvalidateConversions: () => mocks.invalidate,
}))
vi.mock("@/features/conversions/components/wizard-connect-step", () => ({
  ConnectStep: () => <div data-testid="step-connect" />,
}))
vi.mock("@/features/conversions/components/wizard-rules-step", () => ({
  RulesStep: () => <div data-testid="step-whenToSend" />,
}))
vi.mock("@/features/conversions/components/wizard-test-step", () => ({
  TestStep: () => <div data-testid="step-testSend" />,
}))
vi.mock("@/features/conversions/components/wizard-status-steps", () => ({
  LiveStep: () => <div data-testid="step-live" />,
  ReceivingStep: () => <div data-testid="step-receiving" />,
}))

const { SetupWizard } = await import(
  "@/features/conversions/components/setup-wizard"
)

const KEYS = ["connect", "whenToSend", "testSend", "live", "receiving"] as const
const metaDestination = (
  stage: (typeof KEYS)[number] | null,
  statuses: Partial<Record<(typeof KEYS)[number], string>>,
) => ({
  destinationKey: "meta:messenger:1",
  channel: "messenger",
  name: "Shop A",
  setup: {
    classification: "setupNotFinished",
    stage,
    steps: KEYS.map((key) => ({
      key,
      status: statuses[key] ?? "done",
      required: key !== "testSend",
      reasonCode: null,
      fixAction: null,
    })),
  },
})

const whatsapp = {
  settings: null,
  oauthCallbackUrl: "",
  coexistIntegrationIds: [],
}

describe("SetupWizard", () => {
  let container: HTMLDivElement
  let root: Root
  const onStepChange = vi.fn()
  const onClose = vi.fn()

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = (step: (typeof KEYS)[number] | null) => {
    act(() => {
      root.render(
        <SetupWizard
          destinationKey="meta:messenger:1"
          onClose={onClose}
          onEditConnection={vi.fn()}
          onStepChange={onStepChange}
          step={step}
          whatsapp={whatsapp}
        />,
      )
    })
  }
  const shown = () =>
    KEYS.filter((key) => document.querySelector(`[data-testid="step-${key}"]`))

  test("opens at the first unfinished step the server derived", () => {
    mocks.query.value.data = metaDestination("whenToSend", {
      whenToSend: "actionNeeded",
      live: "blocked",
    })
    render(null)
    expect(shown()).toEqual(["whenToSend"])
  })

  test("a step named by the link wins, and every step is reachable from the stepper", () => {
    mocks.query.value.data = metaDestination("whenToSend", {
      whenToSend: "actionNeeded",
    })
    render("receiving")
    expect(shown()).toEqual(["receiving"])

    const stepperButtons = document.querySelectorAll("ol button")
    expect(stepperButtons).toHaveLength(5)
    act(() => (stepperButtons[0] as HTMLButtonElement).click())
    expect(onStepChange).toHaveBeenCalledWith("connect")
  })

  test("the steps are a vertical list beside the content, each with its status, and a dropdown on a phone", () => {
    mocks.query.value.data = metaDestination("whenToSend", {
      whenToSend: "actionNeeded",
    })
    render(null)

    const list = document.querySelector("ol") as HTMLElement
    expect(list.className).toContain("flex-col")
    expect(list.className).toContain("sm:flex")
    const rows = Array.from(list.querySelectorAll("li button"))
    expect(rows.map((row) => row.textContent)).toEqual([
      "1. actions.connectconversions.drawer.stepStatus.done",
      "2. conversions.wizard.steps.whenToSendconversions.drawer.stepStatus.actionNeeded",
      "3. conversions.wizard.steps.testSendconversions.drawer.stepStatus.done",
      "4. conversions.wizard.steps.liveconversions.drawer.stepStatus.done",
      "5. conversions.wizard.steps.receivingconversions.drawer.stepStatus.done",
    ])
    for (const label of Array.from(list.querySelectorAll("button span"))) {
      expect(label.className).not.toContain("truncate")
    }
    expect(
      document.querySelector('[aria-label="conversions.wizard.title"]'),
    ).not.toBeNull()
  })

  test("the footer moves one step back or forward, has no Back on the first step, and closes on the last", () => {
    mocks.query.value.data = metaDestination(null, {})
    const footerButton = (label: string) =>
      Array.from(document.querySelectorAll("button")).find(
        (button) => button.textContent === label,
      )

    render("connect")
    expect(footerButton("actions.back")).toBeUndefined()
    act(() => footerButton("actions.next")?.click())
    expect(onStepChange).toHaveBeenLastCalledWith("whenToSend")

    render("testSend")
    act(() => footerButton("actions.back")?.click())
    expect(onStepChange).toHaveBeenLastCalledWith("whenToSend")

    render("receiving")
    expect(footerButton("actions.next")).toBeUndefined()
    act(() => footerButton("conversions.rule.dialog.done")?.click())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test("a recommended step that is not done does not look like one that needs action", () => {
    mocks.query.value.data = metaDestination("whenToSend", {
      whenToSend: "actionNeeded",
      testSend: "actionNeeded",
    })
    render(null)

    const items = document.querySelectorAll("ol li button")
    const iconOf = (index: number) =>
      items[index]?.querySelector("span")?.className ?? ""
    // Required step (When to send): the amber warning; recommended step (Test send): neutral.
    expect(iconOf(1)).toContain("bg-amber-500")
    expect(iconOf(2)).toContain("bg-muted")
    expect(iconOf(2)).not.toContain("bg-amber-500")
  })

  test("after the state reloads (OAuth return) it lands on the new first unfinished step, never a guess", () => {
    mocks.query.value.data = metaDestination("connect", {
      connect: "actionNeeded",
    })
    render(null)
    expect(shown()).toEqual(["connect"])

    // The connect succeeded: the refetched state now stops at step 2.
    mocks.query.value.data = metaDestination("whenToSend", {
      whenToSend: "actionNeeded",
    })
    render(null)
    expect(shown()).toEqual(["whenToSend"])
  })

  test("a blocked step explains it instead of showing its form", () => {
    mocks.query.value.data = metaDestination("connect", {
      connect: "actionNeeded",
      whenToSend: "blocked",
    })
    render("whenToSend")
    expect(shown()).toEqual([])
    expect(document.body.textContent).toContain("conversions.wizard.blocked")
  })

  test("shows a skeleton only while loading and an error with Retry when the read fails", () => {
    mocks.query.value = {
      isPending: true,
      isError: false,
      data: undefined,
      refetch: vi.fn(),
    }
    render(null)
    expect(document.body.textContent).not.toContain(
      "conversions.error.loadFailed",
    )

    const refetch = vi.fn()
    mocks.query.value = {
      isPending: false,
      isError: true,
      data: undefined,
      refetch,
    }
    render(null)
    expect(document.body.textContent).toContain("conversions.error.loadFailed")
    const retry = Array.from(document.querySelectorAll("button")).find(
      (candidate) => candidate.textContent?.includes("actions.retry"),
    )
    act(() => retry?.click())
    expect(refetch).toHaveBeenCalled()
  })
})
