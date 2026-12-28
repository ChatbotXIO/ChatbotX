import type { MessengerTemplateComponent } from "@chatbotx.io/flow-config"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("next/image", () => ({
  default: ({ src }: { src: string }) => <span data-image-src={src} />,
}))

const { MessengerTemplatePreview } = await import(
  "@/features/integration-messenger/message-templates/components/template-preview"
)

describe("MessengerTemplatePreview — URL button suffix", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const renderUrlButton = (url: string, suffix?: string) => {
    act(() => {
      root.render(
        <MessengerTemplatePreview
          bodyParams={[]}
          buttonParams={
            suffix === undefined
              ? []
              : [{ sub_type: "url", index: 0, text: suffix }]
          }
          components={[
            {
              type: "BUTTONS",
              buttons: [{ type: "URL", text: "Track Order", url }],
            },
          ]}
          headerParams={[]}
        />,
      )
    })
    return container.textContent
  }

  test("fills a positional {{1}} suffix", () => {
    expect(renderUrlButton("https://x.test/orders/{{1}}", "1234")).toContain(
      "https://x.test/orders/1234",
    )
  })

  test("fills a named {{url_suffix}} suffix (NAMED templates)", () => {
    expect(
      renderUrlButton("https://x.test/orders/{{url_suffix}}", "1234"),
    ).toContain("https://x.test/orders/1234")
  })

  test("shows a static URL unchanged", () => {
    expect(renderUrlButton("https://x.test/jobs/")).toContain(
      "https://x.test/jobs/",
    )
  })
})

describe("MessengerTemplatePreview — IMAGE header", () => {
  let container: HTMLDivElement
  let root: Root

  const IMAGE_URL = "https://scontent.example.com/header.png"

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const renderHeader = (
    headerHandle: string,
    headerParams: Array<{
      type?: string
      text?: string
      image?: { link: string }
    }>,
  ) => {
    act(() => {
      root.render(
        <MessengerTemplatePreview
          bodyParams={[]}
          buttonParams={[]}
          components={[
            {
              type: "HEADER",
              format: "IMAGE",
              text: "{{1}}",
              example: {
                header_text: ["The goods is imported"],
                header_handle: [headerHandle],
              },
            },
          ]}
          headerParams={headerParams}
        />,
      )
    })
    return {
      imageSrc: container
        .querySelector("[data-image-src]")
        ?.getAttribute("data-image-src"),
      text: container.textContent,
    }
  }

  // Broadcast/flow editors pass only send-time params, and a Messenger image
  // is fixed at template creation — so the preview reads the template's own
  // header_handle, like the template management view does.
  test("shows the template's own header image when no image param is passed", () => {
    const { imageSrc, text } = renderHeader(IMAGE_URL, [
      { type: "text", text: "Imported" },
    ])
    expect(imageSrc).toBe(IMAGE_URL)
    expect(text).toContain("Imported")
  })

  test("an explicit image param still wins", () => {
    const { imageSrc } = renderHeader(IMAGE_URL, [
      { type: "image", image: { link: "https://x.test/other.png" } },
    ])
    expect(imageSrc).toBe("https://x.test/other.png")
  })

  test("a non-URL upload handle is not rendered as an image", () => {
    const { imageSrc, text } = renderHeader("4:dGVzdF9pbWFn", [
      { type: "text", text: "Imported" },
    ])
    expect(imageSrc).toBeUndefined()
    expect(text).toContain("Imported")
  })
})

describe("MessengerTemplatePreview — text placeholders", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (props: {
    components: MessengerTemplateComponent[]
    headerParams?: Array<{
      type?: string
      text?: string
      image?: { link: string }
    }>
    bodyParams?: Array<{ text?: string }>
  }) => {
    act(() => {
      root.render(
        <MessengerTemplatePreview
          bodyParams={props.bodyParams ?? []}
          buttonParams={[]}
          components={props.components}
          headerParams={props.headerParams ?? []}
        />,
      )
    })
    return container.textContent
  }

  // The approved "z1" utility template a broadcast reported: {{1}} mapped to
  // the contact variable {{full_name}} rendered as "Chào chúc mừng năm mới,".
  const GYM_TEMPLATE: MessengerTemplateComponent[] = [
    {
      type: "HEADER",
      format: "TEXT",
      text: "Your order has just been updated",
    },
    {
      type: "BODY",
      text: "Chào {{1}},\n\nPhòng tập cập nhật thông tin dành cho hội viên:\n\n{{2}}\n\n{{3}}",
    },
  ]

  test("keeps a contact variable mapped to {{1}} in the {{1}} slot", () => {
    const text = render({
      components: GYM_TEMPLATE,
      bodyParams: [
        { text: "{{full_name}}" },
        { text: "chúc mừng năm mới" },
        { text: "đi tập không?" },
      ],
    })

    expect(text).toContain(
      "Chào {{full_name}},\n\nPhòng tập cập nhật thông tin dành cho hội viên:\n\nchúc mừng năm mới\n\nđi tập không?",
    )
  })

  test("an empty {{1}} keeps its placeholder and does not pull {{2}} forward", () => {
    const text = render({
      components: GYM_TEMPLATE,
      bodyParams: [
        { text: "" },
        { text: "chúc mừng năm mới" },
        { text: "đi tập không?" },
      ],
    })

    expect(text).toContain("Chào {{1}},")
    expect(text).toContain("hội viên:\n\nchúc mừng năm mới\n\nđi tập không?")
  })

  test("fills NAMED placeholders in order, keeping variables intact", () => {
    const text = render({
      components: [
        { type: "BODY", text: "Hi {{customer_name}}, order {{order_id}}" },
      ],
      bodyParams: [{ text: "{{full_name}}" }, { text: "A-42" }],
    })

    expect(text).toContain("Hi {{full_name}}, order A-42")
  })

  test("fills a TEXT header placeholder with a contact variable", () => {
    const text = render({
      components: [
        { type: "HEADER", format: "TEXT", text: "Hello {{1}}" },
        { type: "BODY", text: "Body {{1}}" },
      ],
      headerParams: [{ type: "text", text: "{{full_name}}" }],
      bodyParams: [{ text: "{{last_name}}" }],
    })

    expect(text).toContain("Hello {{full_name}}")
    expect(text).toContain("Body {{last_name}}")
  })

  // The template management view lists the header image before its text
  // example; the image entry is not a text slot.
  test("skips an image entry when filling header text", () => {
    const text = render({
      components: [
        {
          type: "HEADER",
          format: "IMAGE",
          text: "Order {{1}}",
          example: { header_handle: ["https://x.test/h.png"] },
        },
      ],
      headerParams: [
        { type: "image", image: { link: "https://x.test/h.png" } },
        { type: "text", text: "A-42" },
      ],
    })

    expect(text).toContain("Order A-42")
  })
})
