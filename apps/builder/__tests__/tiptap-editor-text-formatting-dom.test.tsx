// @vitest-environment jsdom

import "./helpers/tiptap-jsdom-shims"
import {
  Sheet,
  SheetContent,
  SheetTitle,
} from "@chatbotx.io/ui/components/ui/sheet"
import type { Editor } from "@tiptap/react"
import { act } from "react"
import { renderToString } from "react-dom/server"
import { FormProvider, useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { applyTextFormat } from "@/components/tiptap/extensions/text-formatting"
import { TiptapEditor } from "@/components/tiptap/tiptap-editor"
import { TiptapEditorField } from "@/components/tiptap/tiptap-editor-field"
import { type Mounted, mount, translate } from "./helpers/google-ads-ui"
import { settle, unmountEditors } from "./helpers/tiptap-jsdom"

vi.mock("next-intl", () => ({
  useTranslations: () => translate,
  useFormatter: () => ({ list: (items: string[]) => items.join("+") }),
}))
vi.mock("@/components/tiptap/use-prompt-variable-options", () => ({
  usePromptVariableOptions: () => [
    { label: "First name", value: "first_name", group: "Fields" },
  ],
}))

let host: Mounted

beforeEach(() => {
  host = mount()
})

afterEach(async () => {
  await unmountEditors(host.unmount)
  document.body.innerHTML = ""
})

const editorOf = () => {
  const dom = document.querySelector<HTMLElement & { editor?: Editor }>(
    ".tiptap",
  )
  if (!dom?.editor) {
    throw new Error("editor not mounted")
  }
  return dom.editor
}

const sourceOf = () => editorOf().getText({ blockSeparator: "\n" })

const selectAll = async () => {
  await act(() => {
    editorOf().commands.selectAll()
    return Promise.resolve()
  })
}

const button = (label: string) =>
  host.container.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  )

const click = async (element: Element | null) => {
  await act(async () =>
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
  )
  await settle()
}

describe("TiptapEditor hydration", () => {
  test("loads the value without emitting a change", async () => {
    const onChange = vi.fn()
    host.render(<TiptapEditor initValue="hello" onChange={onChange} />)
    await settle()

    expect(sourceOf()).toBe("hello")
    expect(onChange).not.toHaveBeenCalled()
  })

  test("an empty value clears the editor to one blank line", async () => {
    host.render(<TiptapEditor initValue="" />)
    await settle()

    expect(sourceOf()).toBe("")
    expect(editorOf().state.doc.childCount).toBe(1)
    expect(editorOf().state.doc.textContent).toBe("")
  })

  test("a new value replaces the content, an empty one clears it", async () => {
    host.render(<TiptapEditor initValue="first" />)
    await settle()
    host.render(<TiptapEditor initValue="second" />)
    await settle()
    expect(sourceOf()).toBe("second")

    host.render(<TiptapEditor initValue="" />)
    await settle()
    expect(sourceOf()).toBe("")
  })

  test("keeps blank lines and normalizes CRLF and non-breaking spaces", async () => {
    host.render(<TiptapEditor initValue={"a\r\n\r\nb c"} />)
    await settle()

    expect(sourceOf()).toBe("a\n\nb c")
    expect(editorOf().state.doc.childCount).toBe(3)
  })

  test("leaves the form pristine on mount", async () => {
    let isDirty = true
    const Host = () => {
      const form = useForm({ defaultValues: { text: "hello\n\nworld" } })
      isDirty = form.formState.isDirty
      return (
        <FormProvider {...form}>
          <TiptapEditorField name="text" showEmojiPicker={false} />
        </FormProvider>
      )
    }
    host.render(<Host />)
    await settle()
    await settle()

    expect(sourceOf()).toBe("hello\n\nworld")
    expect(isDirty).toBe(false)
  })

  test("upgrades variable tokens to chips without emitting or changing the text", async () => {
    const onChange = vi.fn()
    host.render(
      <TiptapEditor initValue="hi {{first_name}}" onChange={onChange} />,
    )
    await settle()
    await settle()

    expect(host.container.querySelector('[data-type="mention"]')).not.toBeNull()
    expect(sourceOf()).toBe("hi {{first_name}}")
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe("TiptapEditor text formatting", () => {
  test("formats with the toolbar and reports pressed state at the caret", async () => {
    const onChange = vi.fn()
    host.render(
      <TiptapEditor
        channel="whatsapp"
        initValue="hello"
        onChange={onChange}
        textFormatting
      />,
    )
    await settle()
    const bold = button("textFormatting.styles.bold")
    expect(bold?.getAttribute("aria-pressed")).toBe("false")

    await selectAll()
    await click(bold)

    expect(sourceOf()).toBe("*hello*")
    expect(onChange).toHaveBeenLastCalledWith("*hello*")
    expect(bold?.getAttribute("aria-pressed")).toBe("true")
    expect(
      button("textFormatting.styles.italic")?.getAttribute("aria-pressed"),
    ).toBe("false")
  })

  test("keeps the editor focused when a toolbar button is pressed with the mouse", async () => {
    host.render(<TiptapEditor channel="whatsapp" textFormatting />)
    await settle()
    const event = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    })

    await act(() => {
      button("textFormatting.styles.bold")?.dispatchEvent(event)
      return Promise.resolve()
    })

    expect(event.defaultPrevented).toBe(true)
  })

  test("counts raw characters, markers included", async () => {
    const Host = () => {
      const form = useForm({ defaultValues: { text: "hi" } })
      return (
        <FormProvider {...form}>
          <TiptapEditorField
            channel="whatsapp"
            maxLength={100}
            name="text"
            showEmojiPicker={false}
            textFormatting
          />
        </FormProvider>
      )
    }
    host.render(<Host />)
    await settle()
    const counter = () =>
      host.container.querySelector('[data-slot="character-counter"]')
        ?.textContent
    expect(counter()).toBe("2/100")

    await selectAll()
    await click(button("textFormatting.styles.bold"))

    expect(counter()).toBe("4/100")
  })

  test("the overflow menu applies a line style and opens the guide", async () => {
    host.render(
      <TiptapEditor channel="whatsapp" initValue="a" textFormatting />,
    )
    await settle()

    await click(button("textFormatting.moreStyles"))
    const quote = Array.from(
      document.querySelectorAll('[role="menuitemcheckbox"]'),
    ).find((item) => item.textContent?.includes("textFormatting.styles.quote"))
    expect(quote).toBeDefined()
    await click(quote ?? null)
    expect(sourceOf()).toBe("> a")

    await click(button("textFormatting.moreStyles"))
    const guide = Array.from(
      document.querySelectorAll('[role="menuitem"]'),
    ).find((item) => item.textContent?.includes("textFormatting.guide.title"))
    await click(guide ?? null)

    const popup = document.querySelector('[data-slot="popover-content"]')
    expect(popup?.textContent).toContain("*textFormatting.guide.sample*")
    expect(popup?.textContent).toContain("> textFormatting.guide.sample")
    expect(popup?.textContent).toContain("```textFormatting.guide.sample```")
  })

  test.each([
    [
      "messenger",
      "textFormatting.notes.some:fields.messenger.label,textFormatting.styles.bold+textFormatting.styles.italic+textFormatting.styles.strikethrough",
    ],
    ["tiktok", "textFormatting.notes.none:fields.tiktok.label"],
  ])("shows a one-line note for %s", async (channel, expected) => {
    host.render(<TiptapEditor channel={channel} textFormatting />)
    await settle()

    expect(
      host.container.querySelector('[data-slot="text-format-note"]')
        ?.textContent,
    ).toBe(expected)
  })

  test.each([
    "whatsapp",
    "omnichannel",
    undefined,
  ])("shows no note for %s", async (channel) => {
    host.render(<TiptapEditor channel={channel} textFormatting />)
    await settle()

    expect(
      host.container.querySelector('[data-slot="text-format-note"]'),
    ).toBeNull()
  })

  test("the bar floats under the editor and takes no layout space", async () => {
    host.render(<TiptapEditor channel="messenger" textFormatting />)
    await settle()

    const [editor, bar] = Array.from(
      host.container.firstElementChild?.children ?? [],
    )
    expect(host.container.firstElementChild?.children).toHaveLength(2)
    expect(editor?.contains(editorOf().view.dom)).toBe(true)
    expect(bar?.getAttribute("data-slot")).toBe("text-format-bar")
    expect(bar?.classList.contains("absolute")).toBe(true)
    expect(bar?.classList.contains("translate-y-full")).toBe(true)
    expect(bar?.querySelector('[role="toolbar"]')).not.toBeNull()
    expect(bar?.querySelector('[data-slot="text-format-note"]')).not.toBeNull()
  })

  test("a style the channel does not render is muted but still works", async () => {
    host.render(
      <TiptapEditor channel="messenger" initValue="a" textFormatting />,
    )
    await settle()

    const code = button("textFormatting.styles.inlineCode")
    expect(code?.classList.contains("opacity-40")).toBe(true)
    expect(
      button("textFormatting.styles.strikethrough")?.classList.contains(
        "opacity-40",
      ),
    ).toBe(false)

    await selectAll()
    await click(code)
    expect(sourceOf()).toBe("`a`")
  })

  test("shows the bar only while the editor is focused", async () => {
    host.render(<TiptapEditor channel="whatsapp" textFormatting />)
    await settle()
    const bar = () =>
      host.container.querySelector('[data-slot="text-format-bar"]')
    expect(bar()?.className).toContain("opacity-0")

    await act(() => {
      editorOf().commands.focus()
      return Promise.resolve()
    })
    await settle()

    expect(bar()?.className).toContain("opacity-100")
    expect(bar()?.className).not.toContain("opacity-0")
  })

  // The hidden bar overlaps what sits under the editor (a step's buttons and
  // its add button); it must not swallow their clicks.
  test("lets clicks through the bar while it is hidden", async () => {
    host.render(<TiptapEditor channel="messenger" textFormatting />)
    await settle()
    const bar = () =>
      host.container.querySelector('[data-slot="text-format-bar"]')
    expect(bar()?.className).toContain("pointer-events-none")

    await act(() => {
      editorOf().commands.focus()
      return Promise.resolve()
    })
    await settle()
    expect(bar()?.className).not.toContain("pointer-events-none")

    await act(() => {
      editorOf().commands.blur()
      return Promise.resolve()
    })
    await settle()
    expect(bar()?.className).toContain("pointer-events-none")

    // A trigger that takes focus blurs the editor; the bar stays clickable.
    await act(() => {
      bar()?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus()
      return Promise.resolve()
    })
    await settle()
    expect(bar()?.className).not.toContain("pointer-events-none")
  })

  test("keeps the legacy structure when formatting is off", async () => {
    host.render(<TiptapEditor initValue="*a*" toolbarEnd="3/10" />)
    await settle()

    const root = host.container.firstElementChild
    const bar = root?.children[1]
    expect(host.container.querySelector('[role="toolbar"]')).toBeNull()
    expect(
      host.container.querySelector('[data-slot="text-format-note"]'),
    ).toBeNull()
    expect(host.container.querySelector(".tf-bold")).toBeNull()
    expect(bar?.getAttribute("data-slot")).toBeNull()
    expect(root?.getAttribute("data-toolbar-visible")).toBeNull()
    expect(bar?.querySelector(".p-2 .text-white")).not.toBeNull()
    expect(bar?.lastElementChild?.textContent).toBe("3/10")
  })

  test("Escape closes only the guide and the menu inside a sheet, and returns focus to the editor", async () => {
    const onSheetOpenChange = vi.fn()
    host.render(
      <Sheet onOpenChange={onSheetOpenChange} open>
        <SheetContent>
          <SheetTitle>node</SheetTitle>
          <TiptapEditor channel="whatsapp" initValue="a" textFormatting />
        </SheetContent>
      </Sheet>,
    )
    await settle()
    const toolbarButton = (label: string) =>
      document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
    const press = async (target: Element | null) => {
      await act(() => {
        target?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        )
        return Promise.resolve()
      })
      await settle()
    }

    await click(toolbarButton("textFormatting.moreStyles"))
    const guide = Array.from(
      document.querySelectorAll('[role="menuitem"]'),
    ).find((item) => item.textContent?.includes("textFormatting.guide.title"))
    await click(guide ?? null)
    const guidePopup = document.querySelector('[data-slot="popover-content"]')
    expect(guidePopup).not.toBeNull()
    // Escape only reaches the guide when focus is inside it, not the editor.
    expect(guidePopup?.contains(document.activeElement)).toBe(true)
    await press(document.querySelector('[data-slot="popover-content"]'))
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull()
    expect(document.activeElement).toBe(editorOf().view.dom)

    await click(toolbarButton("textFormatting.moreStyles"))
    expect(
      document.querySelector('[data-slot="dropdown-menu-content"]'),
    ).not.toBeNull()
    await press(document.querySelector('[data-slot="dropdown-menu-content"]'))
    expect(
      document.querySelector('[data-slot="dropdown-menu-content"]'),
    ).toBeNull()

    expect(onSheetOpenChange).not.toHaveBeenCalled()
    expect(document.querySelector('[data-slot="sheet-content"]')).not.toBeNull()
  })

  test("renders no editor on the server and does not throw", () => {
    const html = renderToString(
      <TiptapEditor channel="whatsapp" initValue="*a*" textFormatting />,
    )

    expect(html).not.toContain("contenteditable")
  })
})

describe("TiptapEditor locked by a disabled fieldset", () => {
  test("disables the toolbar and ignores commands before and after the lock changes", async () => {
    const Locked = ({ locked }: { locked: boolean }) => (
      <fieldset disabled={locked}>
        <TiptapEditor channel="whatsapp" initValue="hello" textFormatting />
      </fieldset>
    )
    host.render(<Locked locked />)
    await settle()
    await settle()

    expect(button("textFormatting.styles.bold")?.disabled).toBe(true)
    expect(button("textFormatting.moreStyles")?.disabled).toBe(true)
    await selectAll()
    expect(applyTextFormat(editorOf(), "bold")).toBe(false)
    expect(sourceOf()).toBe("hello")

    host.render(<Locked locked={false} />)
    await settle()
    await settle()

    expect(button("textFormatting.styles.bold")?.disabled).toBe(false)
    await selectAll()
    expect(applyTextFormat(editorOf(), "bold")).toBe(true)
    expect(sourceOf()).toBe("*hello*")
  })

  test("locks when the fieldset becomes disabled after mount", async () => {
    const container = host.container
    host.render(
      <fieldset id="lock">
        <TiptapEditor channel="whatsapp" initValue="hello" textFormatting />
      </fieldset>,
    )
    await settle()
    expect(button("textFormatting.styles.bold")?.disabled).toBe(false)

    await act(async () => {
      container.querySelector("fieldset")?.setAttribute("disabled", "")
      await new Promise((resolve) => setTimeout(resolve, 30))
    })

    expect(button("textFormatting.styles.bold")?.disabled).toBe(true)
  })
})
