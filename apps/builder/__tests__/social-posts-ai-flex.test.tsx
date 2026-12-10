import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { aiTextToSpeechVoiceTypes } from "@chatbotx.io/flow-config"
import { POST_STUDIO_CAROUSEL_KINDS } from "@chatbotx.io/utils/post-studio-catalog"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import en from "../messages/en.json"
import vi_ from "../messages/vi.json"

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
      children: React.ReactNode
      onValueChange: Pick
    }) => (
      <PickContext.Provider value={onValueChange}>
        <div data-picker>{children}</div>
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
        <button data-option={value} onClick={() => pick(value)} type="button">
          {children}
        </button>
      )
    },
    SelectTrigger: () => null,
    SelectValue: () => null,
  }
})

const { VoicePicker } = await import(
  "../src/features/social-posts-ai/components/voice-picker"
)
const { VOICE_PREVIEWS_COMMITTED } = await import(
  "../src/features/social-posts-ai/lib/voice-previews"
)
const { createMediaRequest, suggestCarouselFields } = await import(
  "../src/features/social-posts-ai/schema"
)

const VOICES_DIR = join(import.meta.dirname, "../public/post-studio/voices")

let container: HTMLDivElement
let root: Root

const renderPicker = (
  props: Partial<React.ComponentProps<typeof VoicePicker>> = {},
) =>
  act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={en}>
        <VoicePicker
          disabled={false}
          onPick={props.onPick ?? vi.fn()}
          value={props.value ?? null}
          withPreview={props.withPreview}
        />
      </NextIntlClientProvider>,
    )
  })

const buttons = () => Array.from(container.querySelectorAll("button"))
const buttonNamed = (name: string) =>
  buttons().find(
    (button) =>
      button.textContent === name || button.getAttribute("aria-label") === name,
  )

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("carousel catalog", () => {
  test("the API accepts exactly the catalog's kinds", () => {
    expect([...suggestCarouselFields.shape.kind.unwrap().options]).toEqual(
      POST_STUDIO_CAROUSEL_KINDS.map((kind) => kind.id),
    )
  })

  test.each(
    POST_STUDIO_CAROUSEL_KINDS.map((kind) => kind.id),
  )("kind %s has a name and a hint in English and Vietnamese", (id) => {
    for (const messages of [en, vi_]) {
      const kinds = messages.socialPostsAi.carousel.kinds as Record<
        string,
        string
      >
      expect(kinds[id]).toBeTruthy()
      expect(kinds[`${id}Hint`]).toBeTruthy()
    }
  })
})

describe("voice picker", () => {
  const options = () =>
    Array.from(container.querySelectorAll("[data-option]")).map((option) =>
      option.getAttribute("data-option"),
    )

  test("lists exactly the text-to-speech voices", () => {
    renderPicker()

    expect(options()).toEqual([...aiTextToSpeechVoiceTypes.options])
  })

  test("picking a voice reports it", () => {
    const onPick = vi.fn()
    renderPicker({ onPick, value: "nova" })

    act(() => buttonNamed("cedar")?.click())

    expect(onPick).toHaveBeenCalledWith("cedar")
  })

  test("with the previews committed the chosen voice has a play button, without them none", () => {
    renderPicker({ value: "alloy", withPreview: true })
    expect(buttonNamed("Hear the alloy voice")).toBeTruthy()

    renderPicker({ value: "alloy", withPreview: false })
    expect(buttonNamed("Hear the alloy voice")).toBeUndefined()
    expect(buttonNamed("echo")).toBeTruthy()
  })
})

describe("voice in createMedia", () => {
  const video = {
    kind: "video",
    scenes: [{ text: "a" }, { text: "b" }, { text: "c" }],
    voice: true,
  }

  test("a voice of the list is accepted and sent through", () => {
    const parsed = createMediaRequest.parse({ ...video, voiceName: "marin" })

    expect(parsed).toMatchObject({ voiceName: "marin" })
  })

  test("an ElevenLabs voice id is accepted too (the provider that reads decides if it fits), an empty or over-long one is not", () => {
    expect(
      createMediaRequest.parse({ ...video, voiceName: "21m00Tcm4TlvDq8ikWAM" }),
    ).toMatchObject({ voiceName: "21m00Tcm4TlvDq8ikWAM" })
    for (const voiceName of ["", "x".repeat(65)]) {
      expect(
        createMediaRequest.safeParse({ ...video, voiceName }).success,
      ).toBe(false)
    }
  })

  test("without a voice the workspace's saved one is used", () => {
    expect(createMediaRequest.parse(video)).not.toHaveProperty("voiceName")
  })
})

describe("voice preview files", () => {
  const voices = aiTextToSpeechVoiceTypes.options
  const existing = voices.filter((voice) =>
    existsSync(join(VOICES_DIR, `${voice}.mp3`)),
  )

  // `VOICE_PREVIEWS_COMMITTED` is false until `scripts/make-post-voice-previews.mts`
  // has been run by hand (it calls the development team's paid OpenAI key, not
  // yet approved): then no file may exist, and when it is true every one must.
  test.skipIf(VOICE_PREVIEWS_COMMITTED)(
    "while the flag is false no preview file exists",
    () => {
      expect(existing).toEqual([])
    },
  )

  test.skipIf(!VOICE_PREVIEWS_COMMITTED)(
    "when the flag is true every voice has its file, under 100 KB",
    () => {
      expect(existing).toEqual([...voices])
      for (const voice of existing) {
        const bytes = readFileSync(join(VOICES_DIR, `${voice}.mp3`)).byteLength
        expect(bytes).toBeGreaterThan(0)
        expect(bytes).toBeLessThan(100 * 1024)
      }
    },
  )
})
