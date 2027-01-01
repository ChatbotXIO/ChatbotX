// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, type ComponentType } from "react"
import { createRoot, type Root } from "react-dom/client"
import { FormProvider, useForm } from "react-hook-form"
import { afterEach, describe, expect, test, vi } from "vitest"
import CountCharacters from "@/features/flows/react-flow/steps/count-characters/editor"
import EvaluateDecision from "@/features/flows/react-flow/steps/evaluate-decision/editor"
import ExternalRequest from "@/features/flows/react-flow/steps/external-request/editor"
import FormatDate from "@/features/flows/react-flow/steps/format-date/editor"
import GenerateCode from "@/features/flows/react-flow/steps/generate-code/editor"
import GetDataFromJson from "@/features/flows/react-flow/steps/get-data-from-json/editor"
import GetUserData from "@/features/flows/react-flow/steps/get-user-data/editor"
import Make from "@/features/flows/react-flow/steps/make/editor"
import TriggerN8n from "@/features/flows/react-flow/steps/trigger-n8n/editor"
import ZaloFindUser from "@/features/flows/react-flow/steps/zalo-personal-find-user/editor"
import ZaloFriendRequest from "@/features/flows/react-flow/steps/zalo-personal-friend-request/editor"

// Server actions reach server-only modules that cannot load in jsdom.
vi.mock("@/features/custom-fields/actions/create-custom-field.action", () => ({
  createCustomFieldAction: {},
}))

vi.mock("@/features/flows/actions/test-external-request-action", () => ({
  testExternalRequestAction: { bind: () => vi.fn() },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

// Only the trigger is under test; the dialog bodies need their own providers.
vi.mock("@chatbotx.io/ui/components/ui/dialog", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  DialogContent: () => <div data-testid="dialog-body" />,
}))

vi.mock("@/components/tiptap/tiptap-editor-field", () => ({
  TiptapEditorField: () => null,
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

describe.each<[string, ComponentType<{ parentName: string }>]>([
  ["count characters", CountCharacters],
  ["evaluate decision", EvaluateDecision],
  ["external request", ExternalRequest],
  ["format date", FormatDate],
  ["generate code", GenerateCode],
  ["get data from JSON", GetDataFromJson],
  ["get user data", GetUserData],
  ["make", Make],
  ["trigger n8n", TriggerN8n],
  ["Zalo find user", ZaloFindUser],
  ["Zalo friend request", ZaloFriendRequest],
])("%s step editor", (_name, Editor) => {
  let container: HTMLDivElement
  let root: Root

  function Harness() {
    const form = useForm({ defaultValues: { steps: [{}] } })
    return (
      <QueryClientProvider client={new QueryClient()}>
        <FormProvider {...form}>
          <Editor parentName="steps.0" />
        </FormProvider>
      </QueryClientProvider>
    )
  }

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.restoreAllMocks()
  })

  test("opens its dialog from a native button", async () => {
    const consoleError = vi.spyOn(console, "error")
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    await act(() => {
      root.render(<Harness />)
      return Promise.resolve()
    })

    const trigger = container.querySelector<HTMLElement>(
      '[aria-haspopup="dialog"]',
    )
    expect(trigger?.tagName).toBe("BUTTON")
    await act(() => {
      trigger?.click()
      return Promise.resolve()
    })

    expect(document.querySelector('[data-testid="dialog-body"]')).not.toBeNull()
    expect(consoleError).not.toHaveBeenCalledWith(
      expect.stringContaining("native <button>"),
    )
  })
})
