// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("../src/features/integration-seedance/seedance-connect-dialog", () => ({
  SeedanceConnectDialog: () => <button type="button">connect</button>,
}))
vi.mock(
  "../src/features/integration-seedance/seedance-disconnect-dialog",
  () => ({
    SeedanceDisconnectDialog: () => <button type="button">disconnect</button>,
  }),
)
vi.mock(
  "../src/features/integration-elevenlabs/elevenlabs-connect-dialog",
  () => ({
    ElevenLabsConnectDialog: () => <button type="button">connect</button>,
  }),
)
vi.mock(
  "../src/features/integration-elevenlabs/elevenlabs-disconnect-dialog",
  () => ({
    ElevenLabsDisconnectDialog: () => <button type="button">disconnect</button>,
  }),
)

const { SeedanceConnect } = await import(
  "../src/features/integration-seedance/seedance-connect"
)
const { ElevenLabsConnect } = await import(
  "../src/features/integration-elevenlabs/elevenlabs-connect"
)

let container: HTMLDivElement
let root: Root

const render = async (card: "elevenlabs" | "seedance", connected: boolean) => {
  const promises = Promise.resolve([{ connected }] as [{ connected: boolean }])
  await act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        {card === "seedance" ? (
          <SeedanceConnect promises={promises} />
        ) : (
          <ElevenLabsConnect promises={promises} />
        )}
      </NextIntlClientProvider>,
    )
  })
  // The card reads its data with `use`, which suspends until the promise settles.
  await act(async () => {
    await promises
  })
}
const buttons = () =>
  Array.from(document.body.querySelectorAll("button")).map(
    (element) => element.textContent,
  )

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.innerHTML = ""
})

describe.each(["seedance", "elevenlabs"] as const)("%s card", (card) => {
  test("connected: only Disconnect, no settings (they live in Posts AI in use)", async () => {
    await render(card, true)

    expect(buttons()).toEqual(["disconnect"])
    expect(
      document.body.querySelector("input, select, [role=switch]"),
    ).toBeNull()
  })

  test("not connected: only Connect", async () => {
    await render(card, false)

    expect(buttons()).toEqual(["connect"])
  })
})
