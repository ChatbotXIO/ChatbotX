import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { FormProvider, useForm } from "react-hook-form"
import { afterEach, describe, expect, test, vi } from "vitest"
import { AdsAttentionConditionSummary } from "@/features/webhooks/ads-attention-condition-summary"
import { updateWebhookRequest } from "@/features/webhooks/schema/update-webhook-schema"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ list: (items: string[]) => items.join(" + ") }),
}))

const SELECTED = {
  events: ["opened"],
  networkScope: "selected",
  networks: ["meta"],
  accountScope: "selected",
  accounts: [{ network: "meta", adAccountId: "act_1" }],
  kindScope: "all",
  kinds: [],
}

let root: Root | null = null
let container: HTMLDivElement | null = null

function WithForm({
  value,
  children,
}: {
  value: unknown
  children: ReactNode
}) {
  const form = useForm({
    defaultValues: { conditions: [{ type: "adsAttention", value }] },
  })
  return <FormProvider {...form}>{children}</FormProvider>
}

const render = async (value: unknown) => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await act(() => {
    root?.render(
      <WithForm value={value}>
        <AdsAttentionConditionSummary parentName="conditions.0" />
      </WithForm>,
    )
  })
  return container
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
})

describe("the adsAttention condition card", () => {
  test("shows every filter, read only", async () => {
    const view = await render(SELECTED)
    const text = view.textContent ?? ""
    expect(text).toContain("webhooks.adsAttention.events.opened")
    expect(text).toContain("webhooks.adsAttention.networks.meta act_1")
    expect(text).toContain("webhooks.adsAttention.kinds.all")
    expect(text).toContain("webhooks.adsAttention.readOnly")
    expect(view.querySelector("input, select, textarea")).toBeNull()
  })

  test("says so when the stored value cannot be read", async () => {
    const view = await render({ events: [] })
    expect(view.textContent).toBe("webhooks.adsAttention.invalid")
  })

  test("an unrelated edit saves the condition unchanged", () => {
    const parsed = updateWebhookRequest.parse({
      url: "https://example.com/hook",
      conditions: [
        { id: "11", type: "adsAttention", value: SELECTED },
        {
          type: "messages",
          value: { events: ["received"], inboxScope: "all", inboxIds: [] },
        },
      ],
    })
    expect(parsed.conditions[0]).toEqual({
      id: "11",
      type: "adsAttention",
      value: SELECTED,
    })
  })
})
