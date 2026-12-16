// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { WorkspaceSettingsAccessProvider } from "../src/features/workspaces/provider/workspace-settings-access-provider"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  get: vi.fn(),
  toastError: vi.fn(),
  update: vi.fn(),
}))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    elevenlabsAPIs: {
      privateListElevenLabsVoicesAPI: { key: () => ["voices"] },
    },
    socialPostsAiAPIs: {
      privateGetAiChoicesAPI: {
        key: () => ["ai-choices"],
        queryOptions: ({ input, ...rest }: { input: unknown }) => ({
          ...rest,
          queryFn: () => h.get(input),
          queryKey: ["ai-choices", input],
        }),
      },
      privateGetStatusAPI: { key: () => ["ai-status"] },
      privateUpdateAiChoicesAPI: {
        mutationOptions: (options: Record<string, unknown>) => ({
          ...options,
          mutationFn: (input: unknown) => h.update(input),
        }),
      },
    },
  },
}))
vi.mock("sonner", () => ({ toast: { error: h.toastError } }))
// The account's voices need their own query; this file is about the choices.
vi.mock(
  "../src/features/social-posts-ai/components/elevenlabs-voice-picker",
  () => ({ ElevenLabsVoicePicker: () => null }),
)
// The dropdown renders each item as a button, so a test picks it by its label.
vi.mock("@chatbotx.io/ui/components/ui/select", async () => {
  const { createContext, useContext } = await import("react")
  type Pick = (value: string) => void
  const PickContext = createContext<Pick>(() => undefined)
  return {
    Select: ({
      children,
      onValueChange,
    }: {
      children: ReactNode
      onValueChange: Pick
    }) => (
      <PickContext.Provider value={onValueChange}>
        {children}
      </PickContext.Provider>
    ),
    SelectContent: ({ children }: { children: ReactNode }) => children,
    SelectItem: ({
      children,
      value,
    }: {
      children: ReactNode
      value: string
    }) => {
      const pick = useContext(PickContext)
      return (
        <button onClick={() => pick(value)} type="button">
          {children}
        </button>
      )
    },
    SelectTrigger: () => null,
    SelectValue: () => null,
  }
})

const { AiInUseLine } = await import(
  "../src/features/social-posts-ai/components/ai-in-use-line"
)
const { AiInUseSheet } = await import(
  "../src/features/social-posts-ai/components/ai-in-use-sheet"
)

const W = "ws-1"
const STORAGE_KEY = `composer-ai-model:${W}`
const model = (value: string, label = value) => ({ label, value })
const view = (label: string, modelLabel: string, integrationId = "openai") => ({
  integrationId,
  label,
  model: modelLabel.toLowerCase(),
  modelLabel,
  voice: null,
})
const state = (overrides: Record<string, unknown> = {}) => ({
  current: null,
  options: [],
  replaced: null,
  source: null,
  ...overrides,
})
const choices = (overrides: Record<string, unknown> = {}) => ({
  image: state({
    current: view("Gemini", "Gemini 3.1 Flash Image", "gemini"),
    options: [
      {
        integrationId: "gemini",
        label: "Gemini",
        models: [model("g-image", "Gemini 3.1 Flash Image")],
      },
      {
        integrationId: "openai",
        label: "OpenAI",
        models: [model("gpt-image-2", "GPT Image 2")],
      },
    ],
    source: "default",
  }),
  video: state(),
  voice: state({
    current: {
      ...view("OpenAI", "GPT-4o mini TTS"),
      model: "tts",
      voice: "nova",
    },
    options: [
      {
        integrationId: "openai",
        label: "OpenAI",
        models: [model("tts", "GPT-4o mini TTS")],
        voices: [model("alloy", "alloy"), model("nova", "nova")],
      },
    ],
    source: "default",
  }),
  write: state({
    current: view("OpenAI", "GPT-6 Luna"),
    options: [
      {
        integrationId: "openai",
        label: "OpenAI",
        models: [
          model("gpt-6-luna", "GPT-6 Luna"),
          model("gpt-6-sol", "GPT-6 Sol"),
        ],
      },
      {
        integrationId: "claude",
        label: "Claude",
        models: [model("sonnet", "Claude Sonnet")],
      },
    ],
    source: "default",
  }),
  ...overrides,
})

let container: HTMLDivElement
let root: Root
let queryClient: ReturnType<typeof makeQueryClient>
/** The member may change the workspace's AI (the `superAdmin` permission). */
let canManageSettings = true

const render = async (ui: React.ReactNode) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <WorkspaceSettingsAccessProvider
            canManageSettings={canManageSettings}
          >
            {ui}
          </WorkspaceSettingsAccessProvider>
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
}
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const buttons = () => Array.from(document.body.querySelectorAll("button, a"))
const byText = (text: string) =>
  buttons().find((element) => element.textContent?.trim() === text) as
    | HTMLElement
    | undefined
const click = async (element: HTMLElement | undefined) => {
  await act(async () => element?.click())
}

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
  window.localStorage.clear()
  h.get.mockResolvedValue(choices())
  h.update.mockResolvedValue({ saved: true })
  queryClient = makeQueryClient()
  canManageSettings = true
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.innerHTML = ""
})

describe("AiInUseSheet", () => {
  test("has a row for each of the four jobs; a job nothing can do says Not connected and offers Connect", async () => {
    await render(<AiInUseSheet onOpenChange={vi.fn()} open workspaceId={W} />)
    await flush()

    const text = document.body.textContent ?? ""
    for (const label of [
      "Write posts",
      "Draw images",
      "Voice-over in videos",
      "Shoot video",
    ]) {
      expect(text).toContain(label)
    }
    expect(text).toContain("Not connected")
    expect(text).toContain("needs Seedance")
    // Video connects on Seedance's own page, not the folded Integrations list.
    expect(byText("Connect")?.getAttribute("href")).toBe(
      `/space/${W}/settings/integrations/seedance`,
    )
    expect(text).toContain("voice Nova")
  })

  test("shows only the skeleton while the choices load, never Not connected", async () => {
    h.get.mockReturnValue(new Promise(() => undefined))

    await render(<AiInUseSheet onOpenChange={vi.fn()} open workspaceId={W} />)

    expect(document.body.textContent).not.toContain("Not connected")
    expect(document.body.querySelector("[data-slot=skeleton]")).not.toBeNull()
  })

  test("Change opens that job's providers and models; choosing a model saves it and refreshes the choices", async () => {
    await render(<AiInUseSheet onOpenChange={vi.fn()} open workspaceId={W} />)
    await flush()
    const rows = document.body.querySelectorAll("button")
    const changeButtons = Array.from(rows).filter(
      (button) => button.textContent === "Change",
    )

    await click(changeButtons[1])
    await click(byText("OpenAI"))
    const callsBefore = h.get.mock.calls.length
    await click(byText("GPT Image 2"))
    await flush()

    expect(document.body.textContent).toContain("Choose the AI: Draw images")
    expect(h.update).toHaveBeenCalledWith({
      integrationId: "openai",
      model: "gpt-image-2",
      task: "image",
      voice: undefined,
      workspaceId: W,
    })
    expect(h.get.mock.calls.length).toBeGreaterThan(callsBefore)
  })

  test("choosing a voice keeps the model in use", async () => {
    await render(<AiInUseSheet onOpenChange={vi.fn()} open workspaceId={W} />)
    await flush()
    const changeButtons = Array.from(
      document.body.querySelectorAll("button"),
    ).filter((button) => button.textContent === "Change")

    await click(changeButtons[2])
    await click(byText("Alloy"))

    expect(h.update).toHaveBeenCalledWith({
      integrationId: "openai",
      model: "tts",
      task: "voice",
      voice: "alloy",
      workspaceId: W,
    })
  })

  test("picking the model shown by default saves it as the choice", async () => {
    await render(<AiInUseSheet onOpenChange={vi.fn()} open workspaceId={W} />)
    await flush()

    await click(byText("GPT-6 Luna"))

    expect(h.update).toHaveBeenCalledWith({
      integrationId: "openai",
      model: "gpt-6-luna",
      task: "write",
      voice: undefined,
      workspaceId: W,
    })
  })

  test("Done closes it", async () => {
    const onOpenChange = vi.fn()
    await render(
      <AiInUseSheet onOpenChange={onOpenChange} open workspaceId={W} />,
    )
    await flush()

    await click(byText("Done"))

    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

const SEEDANCE_20 = "dreamina-seedance-2-0-260128"
const SEEDANCE_25_FLASH = "dreamina-seedance-2-5-flash-261115"
const seedanceOptions = [
  {
    integrationId: "seedance",
    label: "Seedance",
    models: [model(SEEDANCE_20), model(SEEDANCE_25_FLASH)],
  },
]
const videoState = (settings: { resolution: string; watermark: boolean }) =>
  state({
    current: {
      ...view("Seedance", SEEDANCE_20, "seedance"),
      model: SEEDANCE_20,
      ...settings,
    },
    options: seedanceOptions,
    source: "default",
  })

describe("AiInUsePanel: video", () => {
  beforeEach(() => {
    // jsdom has no PointerEvent, which the Switch reads on click.
    window.PointerEvent ??= MouseEvent as unknown as typeof PointerEvent
  })

  test("a connected Seedance is the video AI in use, with its resolution, not Not connected", async () => {
    h.get.mockResolvedValue(
      choices({ video: videoState({ resolution: "720p", watermark: false }) }),
    )

    await render(<AiInUseSheet onOpenChange={vi.fn()} open workspaceId={W} />)
    await flush()

    const text = document.body.textContent ?? ""
    expect(text).toContain(`Seedance · ${SEEDANCE_20} · 720p`)
    expect(text).not.toContain("Not connected")
  })

  test("shows the resolutions of the model and saves a resolution with the model and watermark", async () => {
    h.get.mockResolvedValue(
      choices({ video: videoState({ resolution: "720p", watermark: false }) }),
    )

    await render(
      <AiInUseSheet onOpenChange={vi.fn()} open task="video" workspaceId={W} />,
    )
    await flush()
    await click(byText("1080p"))

    expect(h.update).toHaveBeenCalledWith({
      integrationId: "seedance",
      model: SEEDANCE_20,
      resolution: "1080p",
      task: "video",
      watermark: false,
      workspaceId: W,
    })
  })

  test("the watermark switch saves the watermark and keeps the resolution", async () => {
    h.get.mockResolvedValue(
      choices({ video: videoState({ resolution: "480p", watermark: false }) }),
    )

    await render(
      <AiInUseSheet onOpenChange={vi.fn()} open task="video" workspaceId={W} />,
    )
    await flush()
    await click(
      document.body.querySelector<HTMLElement>("[role=switch]") ?? undefined,
    )

    expect(h.update).toHaveBeenCalledWith({
      integrationId: "seedance",
      model: SEEDANCE_20,
      resolution: "480p",
      task: "video",
      watermark: true,
      workspaceId: W,
    })
  })

  test("a model that lacks the resolution in use saves the default resolution with it", async () => {
    h.get.mockResolvedValue(
      choices({ video: videoState({ resolution: "1080p", watermark: true }) }),
    )

    await render(
      <AiInUseSheet onOpenChange={vi.fn()} open task="video" workspaceId={W} />,
    )
    await flush()
    await click(byText(SEEDANCE_25_FLASH))

    expect(h.update).toHaveBeenCalledWith({
      integrationId: "seedance",
      model: SEEDANCE_25_FLASH,
      resolution: "480p",
      task: "video",
      watermark: true,
      workspaceId: W,
    })
  })
})

describe("AiInUsePanel: ElevenLabs voice", () => {
  const elevenLabs = state({
    current: {
      ...view("ElevenLabs", "eleven_flash_v2_5", "elevenlabs"),
      model: "eleven_flash_v2_5",
      voice: "vi-voice",
      voiceName: "Linh",
    },
    options: [
      {
        integrationId: "elevenlabs",
        label: "ElevenLabs",
        models: [model("eleven_flash_v2_5"), model("eleven_v3")],
      },
    ],
    source: "saved",
  })

  test("the speech model is a choice here and keeps the voice in use", async () => {
    h.get.mockResolvedValue(choices({ voice: elevenLabs }))

    await render(
      <AiInUseSheet onOpenChange={vi.fn()} open task="voice" workspaceId={W} />,
    )
    await flush()
    await click(byText("More natural"))

    expect(h.update).toHaveBeenCalledWith({
      integrationId: "elevenlabs",
      model: "eleven_v3",
      task: "voice",
      voice: "vi-voice",
      workspaceId: W,
    })
  })
})

describe("AiInUseLine", () => {
  test("says which AI is in use and opens the sheet from Change AI", async () => {
    await render(<AiInUseLine task="write" workspaceId={W} />)
    await flush()

    expect(container.textContent).toContain("In use: OpenAI · GPT-6 Luna")
    expect(document.body.textContent).not.toContain("AI settings")

    await click(byText("Change AI"))

    expect(document.body.textContent).toContain("AI settings")
  })

  test("Change AI on the image line opens the sheet on the image job, not on Write posts", async () => {
    await render(<AiInUseLine task="image" workspaceId={W} />)
    await flush()

    await click(byText("Change AI"))
    await flush()

    expect(document.body.textContent).toContain("Choose the AI: Draw images")
    expect(document.body.textContent).not.toContain(
      "Choose the AI: Write posts",
    )
  })

  test("a job nothing can do shows Not connected", async () => {
    await render(<AiInUseLine task="video" workspaceId={W} />)
    await flush()

    expect(container.textContent).toContain("Not connected")
    expect(container.textContent).not.toContain("In use:")
  })

  test("a replaced choice says so, with the AI now used", async () => {
    h.get.mockResolvedValue(
      choices({
        write: state({
          current: view("Claude", "Claude Sonnet", "claude"),
          options: [],
          replaced: view("OpenAI", "GPT-6 Luna"),
          source: "default",
        }),
      }),
    )

    await render(<AiInUseLine task="write" workspaceId={W} />)
    await flush()

    expect(container.textContent).toContain(
      "The AI you chose is no longer available. Claude · Claude Sonnet is used instead.",
    )
  })

  test("shows a skeleton, not the not-connected text, while loading", async () => {
    h.get.mockReturnValue(new Promise(() => undefined))

    await render(<AiInUseLine task="write" workspaceId={W} />)

    expect(container.textContent).not.toContain("Not connected")
    expect(container.querySelector("[data-slot=skeleton]")).not.toBeNull()
  })

  test("a failed load says so and offers Try again", async () => {
    h.get.mockRejectedValue(new Error("boom"))

    await render(<AiInUseLine task="write" workspaceId={W} />)
    await flush()

    expect(container.textContent).toContain("Failed to load data")
    expect(byText("Try again")).toBeDefined()
  })
})

describe("the choice an older version kept in the browser", () => {
  const remember = (value: unknown) =>
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value))

  test("is uploaded once, only when the server has no write choice, then removed", async () => {
    remember({ integrationId: "claude", model: "sonnet" })

    await render(<AiInUseLine task="write" workspaceId={W} />)
    await flush()
    await flush()

    expect(h.update).toHaveBeenCalledTimes(1)
    expect(h.update).toHaveBeenCalledWith({
      integrationId: "claude",
      model: "sonnet",
      onlyIfUnset: true,
      task: "write",
      workspaceId: W,
    })
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  test("is not uploaded when the server already has a saved choice (it is just removed)", async () => {
    remember({ integrationId: "claude", model: "sonnet" })
    h.get.mockResolvedValue(
      choices({ write: { ...choices().write, source: "saved" } }),
    )

    await render(<AiInUseLine task="write" workspaceId={W} />)
    await flush()

    expect(h.update).not.toHaveBeenCalled()
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  test("is ignored when it names an integration that no longer exists", async () => {
    remember({ integrationId: "deepseek", model: "flash" })

    await render(<AiInUseLine task="write" workspaceId={W} />)
    await flush()

    expect(h.update).not.toHaveBeenCalled()
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  test("a lost connection keeps it for the next visit, silently", async () => {
    remember({ integrationId: "claude", model: "sonnet" })
    h.update.mockRejectedValue(new TypeError("network"))

    await render(<AiInUseLine task="write" workspaceId={W} />)
    await flush()
    await flush()

    expect(window.localStorage.getItem(STORAGE_KEY)).not.toBeNull()
    expect(h.toastError).not.toHaveBeenCalled()
  })
})

describe("a member who cannot manage the workspace's settings", () => {
  beforeEach(() => {
    canManageSettings = false
  })

  test("sees the AI in use, read-only: no Change, no editor, and why", async () => {
    await render(<AiInUseSheet onOpenChange={vi.fn()} open workspaceId={W} />)
    await flush()

    expect(document.body.textContent).toContain("OpenAI")
    expect(byText("Change")).toBeUndefined()
    expect(document.body.textContent).not.toContain("Choose the AI")
    expect(document.body.textContent).toContain(
      "Only a workspace admin can change the AI settings.",
    )
  })

  test("the line shows the AI in use without Change AI", async () => {
    await render(<AiInUseLine task="write" workspaceId={W} />)
    await flush()

    expect(container.textContent).toContain("In use: OpenAI · GPT-6 Luna")
    expect(byText("Change AI")).toBeUndefined()
  })

  test("never moves the browser's old choice (the server would refuse it) and keeps it", async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ integrationId: "claude", model: "sonnet" }),
    )

    await render(<AiInUseLine task="write" workspaceId={W} />)
    await flush()
    await flush()

    expect(h.update).not.toHaveBeenCalled()
    expect(window.localStorage.getItem(STORAGE_KEY)).not.toBeNull()
  })
})
