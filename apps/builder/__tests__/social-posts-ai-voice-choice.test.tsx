// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { WorkspaceSettingsAccessProvider } from "../src/features/workspaces/provider/workspace-settings-access-provider"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  choices: vi.fn(),
  play: vi.fn<(src: string) => void>(),
  profile: vi.fn(),
  update: vi.fn(),
  voices: vi.fn(),
}))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    elevenlabsAPIs: {
      privateListElevenLabsVoicesAPI: {
        queryOptions: ({ input, ...rest }: { input: unknown }) => ({
          ...rest,
          queryFn: () => h.voices(input),
          queryKey: ["el-voices", input],
        }),
      },
    },
    socialPostsAiAPIs: {
      privateGetAiChoicesAPI: {
        key: () => ["ai-choices"],
        queryOptions: ({ input, ...rest }: { input: unknown }) => ({
          ...rest,
          queryFn: () => h.choices(input),
          queryKey: ["ai-choices", input],
        }),
      },
      privateGetPageProfileAPI: {
        queryOptions: ({ input, ...rest }: { input: unknown }) => ({
          ...rest,
          queryFn: () => h.profile(input),
          queryKey: ["page-profile", input],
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

// The dropdown renders each item as a button, so a test picks it by its label.
vi.mock("@chatbotx.io/ui/components/ui/select", async () => {
  const { createContext, useContext } = await import("react")
  type Pick = (value: string) => void
  const PickContext = createContext<Pick>(() => undefined)
  return {
    Select: ({
      children,
      onValueChange,
      value,
    }: {
      children: React.ReactNode
      onValueChange: Pick
      value: string | null
    }) => (
      <PickContext.Provider value={onValueChange}>
        <div data-picker data-value={value ?? ""}>
          {children}
        </div>
      </PickContext.Provider>
    ),
    SelectContent: ({ children }: { children: React.ReactNode }) => children,
    SelectItem: ({
      children,
      value,
    }: {
      children: React.ReactNode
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

const { VoiceChoice } = await import(
  "../src/features/social-posts-ai/components/voice-choice"
)

const W = "ws-1"
const GOOD = "https://storage.googleapis.com/eleven-public/a.mp3"
const voice = (id: string, extra: Record<string, unknown> = {}) => ({
  accent: null,
  gender: null,
  languages: ["vi"],
  name: `Voice ${id}`,
  previewUrl: GOOD,
  voiceId: id,
  ...extra,
})
const group = (integrationId: string, label: string, model: string) => ({
  integrationId,
  label,
  models: [{ label: model, value: model }],
})
const openai = {
  ...group("openai", "OpenAI", "tts-1"),
  voices: [{ label: "alloy", value: "alloy" }],
}
const elevenlabs = group("elevenlabs", "ElevenLabs", "eleven_flash_v2_5")
const choices = (options: unknown[], current: unknown = null) => ({
  image: { current: null, options: [], replaced: null, source: null },
  video: { current: null, options: [], replaced: null, source: null },
  voice: { current, options, replaced: null, source: "default" },
  write: { current: null, options: [], replaced: null, source: null },
})
const currentOpenai = {
  integrationId: "openai",
  label: "OpenAI",
  model: "tts-1",
  modelLabel: "tts-1",
  voice: "alloy",
  voiceName: null,
}

let container: HTMLDivElement
let root: Root
let queryClient: ReturnType<typeof makeQueryClient>

const render = async (
  props: {
    canManageSettings?: boolean
    characters?: number
    destinationId?: string
    value?: string | null
  } = {},
) => {
  const onPick = vi.fn()
  await act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <WorkspaceSettingsAccessProvider
            canManageSettings={props.canManageSettings ?? true}
          >
            <VoiceChoice
              characters={props.characters}
              destinationId={props.destinationId}
              disabled={false}
              language={null}
              onPick={onPick}
              value={props.value ?? null}
              workspaceId={W}
            />
          </WorkspaceSettingsAccessProvider>
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  return onPick
}
/** The choices load first, then the voices of the picker they open: a few ticks. */
const flush = async () => {
  for (let tick = 0; tick < 4; tick++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}
const buttons = () => Array.from(document.body.querySelectorAll("button, a"))
const byText = (text: string) =>
  buttons().find((element) => element.textContent?.trim() === text) as
    | HTMLElement
    | undefined
const byLabel = (label: string) =>
  buttons().find((element) => element.getAttribute("aria-label") === label) as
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
  h.update.mockResolvedValue({ saved: true })
  h.voices.mockResolvedValue({ voices: [voice("a"), voice("b")] })
  vi.stubGlobal(
    "Audio",
    class {
      readonly src: string
      constructor(src: string) {
        this.src = src
      }
      addEventListener() {
        return
      }
      pause() {
        return
      }
      play() {
        h.play(this.src)
        return Promise.resolve()
      }
    },
  )
  queryClient = makeQueryClient()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.innerHTML = ""
  vi.unstubAllGlobals()
})

describe("VoiceChoice with OpenAI only", () => {
  test("looking at the other provider shows no voice as chosen until one of its own is picked", async () => {
    h.choices.mockResolvedValue(choices([openai, elevenlabs], currentOpenai))
    await render({ value: "alloy" })
    await flush()
    const shown = () =>
      document.body.querySelector("[data-picker]")?.getAttribute("data-value")
    expect(shown()).toBe("alloy")

    await click(byText("ElevenLabs"))
    await flush()
    expect(shown()).toBe("")
  })

  test("shows the OpenAI voices, no provider switch and no ElevenLabs call", async () => {
    h.choices.mockResolvedValue(choices([openai], currentOpenai))

    await render()
    await flush()

    expect(byText("alloy")).toBeDefined()
    expect(byText("ElevenLabs")).toBeUndefined()
    expect(h.voices).not.toHaveBeenCalled()
  })
})

describe("VoiceChoice with ElevenLabs", () => {
  const both = () => choices([openai, elevenlabs], currentOpenai)

  test("with both connected the seller first picks who reads, and the voices load only for ElevenLabs", async () => {
    h.choices.mockResolvedValue(both())

    await render()
    await flush()
    expect(byText("OpenAI")?.getAttribute("aria-pressed")).toBe("true")
    expect(h.voices).not.toHaveBeenCalled()

    await click(byText("ElevenLabs"))
    await flush()

    expect(byText("ElevenLabs")?.getAttribute("aria-pressed")).toBe("true")
    expect(h.voices).toHaveBeenCalledWith({
      language: undefined,
      workspaceId: W,
    })
    expect(byText("Voice a")).toBeDefined()
    expect(byText("alloy")).toBeUndefined()
  })

  test("only ElevenLabs connected: its voices show at once, with a skeleton while they load", async () => {
    h.choices.mockResolvedValue(
      choices([elevenlabs], {
        ...currentOpenai,
        integrationId: "elevenlabs",
        voice: "a",
      }),
    )
    h.voices.mockReturnValue(new Promise(() => undefined))

    await render()
    await flush()

    expect(document.body.querySelector("[data-slot=skeleton]")).not.toBeNull()
    expect(document.body.textContent).not.toContain("Voice a")
  })

  test("picking a voice reports it with its name and saves it with the ElevenLabs model", async () => {
    h.choices.mockResolvedValue(
      choices([elevenlabs], {
        ...currentOpenai,
        integrationId: "elevenlabs",
        model: "eleven_flash_v2_5",
      }),
    )

    const onPick = await render()
    await flush()
    await click(byText("Voice b"))
    await flush()

    expect(onPick).toHaveBeenCalledWith({ id: "b", name: "Voice b" })
    expect(h.update).toHaveBeenCalledWith({
      integrationId: "elevenlabs",
      model: "eleven_flash_v2_5",
      task: "voice",
      voice: "b",
      workspaceId: W,
    })
  })

  test("a member who cannot manage the workspace's settings picks the video's voice without saving the workspace's choice", async () => {
    h.choices.mockResolvedValue(
      choices([elevenlabs], {
        ...currentOpenai,
        integrationId: "elevenlabs",
        model: "eleven_flash_v2_5",
      }),
    )

    const onPick = await render({ canManageSettings: false })
    await flush()
    await click(byText("Voice b"))
    await flush()

    expect(onPick).toHaveBeenCalledWith({ id: "b", name: "Voice b" })
    expect(h.update).not.toHaveBeenCalled()
  })

  test("a member who cannot manage the workspace's settings has no provider switch and only the workspace provider's voices", async () => {
    h.choices.mockResolvedValue(both())

    const onPick = await render({ canManageSettings: false })
    await flush()

    expect(byText("ElevenLabs")).toBeUndefined()
    expect(byText("OpenAI")).toBeUndefined()
    expect(h.voices).not.toHaveBeenCalled()
    await click(byText("alloy"))

    expect(onPick).toHaveBeenCalledWith({ id: "alloy", name: "alloy" })
    expect(h.update).not.toHaveBeenCalled()
  })

  test("the filter follows the page's language: on by default, labelled with it, and the seller can show every voice", async () => {
    h.choices.mockResolvedValue(choices([elevenlabs]))
    h.profile.mockResolvedValue({ language: "Thai" })
    h.voices.mockResolvedValue({
      voices: [
        voice("th-1", { languages: ["th"] }),
        voice("vi-1", { languages: ["vi"] }),
      ],
    })

    await render({ destinationId: "d1" })
    await flush()
    expect(h.voices).toHaveBeenCalledWith({ language: "Thai", workspaceId: W })
    expect(byText("Voice th-1")).toBeDefined()
    expect(byText("Voice vi-1")).toBeUndefined()
    expect(byText("Thai voices")?.getAttribute("aria-pressed")).toBe("true")

    await click(byText("Thai voices"))

    expect(byText("Voice vi-1")).toBeDefined()
  })

  test("an unknown page language, or none of the voices reading it, shows all voices and no filter", async () => {
    h.choices.mockResolvedValue(choices([elevenlabs]))
    h.profile.mockResolvedValue({ language: null })
    h.voices.mockResolvedValue({
      voices: [voice("en-1", { languages: ["en"] })],
    })

    await render({ destinationId: "d1" })
    await flush()
    expect(byText("Voice en-1")).toBeDefined()
    expect(document.body.textContent).not.toContain("voices")

    h.profile.mockResolvedValue({ language: "Vietnamese" })
    queryClient.clear()
    await render({ destinationId: "d2" })
    await flush()

    expect(byText("Voice en-1")).toBeDefined()
    expect(byText("Vietnamese voices")).toBeUndefined()
  })

  test("without a destination there is no filter", async () => {
    h.choices.mockResolvedValue(choices([elevenlabs]))
    h.voices.mockResolvedValue({
      voices: [voice("vi-1"), voice("en-1", { languages: ["en"] })],
    })

    await render()
    await flush()

    expect(h.profile).not.toHaveBeenCalled()
    expect(byText("Voice en-1")).toBeDefined()
  })

  test("lists every voice in one dropdown, with no Show more", async () => {
    h.choices.mockResolvedValue(choices([elevenlabs]))
    h.voices.mockResolvedValue({
      voices: Array.from({ length: 15 }, (_, i) => voice(`v${i}`)),
    })

    await render()
    await flush()

    expect(byText("Voice v0")).toBeDefined()
    expect(byText("Voice v14")).toBeDefined()
    expect(document.body.textContent).not.toContain("Show")
  })

  test("the chosen voice has a play button only when it has a preview, and it plays that address", async () => {
    h.choices.mockResolvedValue(choices([elevenlabs]))
    h.voices.mockResolvedValue({
      voices: [voice("a"), voice("b", { previewUrl: null })],
    })

    await render({ value: "b" })
    await flush()
    expect(byLabel("Hear the Voice b voice")).toBeUndefined()

    await render({ value: "a" })
    await flush()
    await click(byLabel("Hear the Voice a voice"))

    expect(h.play).toHaveBeenCalledWith(GOOD)
  })

  test("says how many characters the video reads and who is charged", async () => {
    h.choices.mockResolvedValue(choices([elevenlabs]))

    await render({ characters: 340 })
    await flush()

    expect(document.body.textContent).toContain(
      "ElevenLabs charges per character read, taken from your ElevenLabs plan. This video: about 340 characters.",
    )
  })

  test("a rejected key says so and offers Reconnect; any other failure offers Try again", async () => {
    h.choices.mockResolvedValue(choices([elevenlabs]))
    h.voices.mockRejectedValue(
      new ORPCError("CONFLICT", { status: 409, message: "rejected" }),
    )

    await render()
    await flush()

    expect(document.body.textContent).toContain(
      "ElevenLabs rejected your API key.",
    )
    expect(byText("Reconnect")?.getAttribute("href")).toBe(
      `/space/${W}/settings/integrations/elevenlabs`,
    )
    expect(byText("Try again")).toBeUndefined()

    await act(async () => root.unmount())
    root = createRoot(container)
    queryClient = makeQueryClient()
    h.voices.mockRejectedValue(new Error("down"))

    await render()
    await flush()

    expect(document.body.textContent).toContain(
      "Could not load your ElevenLabs voices.",
    )
    expect(byText("Try again")).toBeDefined()
    expect(byText("Reconnect")).toBeUndefined()
  })
})
