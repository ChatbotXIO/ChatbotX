import { describe, expect, test } from "vitest"
import { buildMessengerMessageTemplateComponents } from "@/features/integration-messenger/message-templates/lib/build-template-components"
import { messengerTemplateComponentsToForm } from "@/features/integration-messenger/message-templates/lib/template-form-values"
import { updateMessengerMessageTemplateRequest } from "@/features/integration-messenger/message-templates/schema/mutation"

describe("messengerTemplateComponentsToForm", () => {
  test("a template built by the create form reads back to the same form values", () => {
    const form = {
      headerType: "text" as const,
      headerText: "Order {{1}}",
      headerVariables: [{ key: "{{1}}", example: "A1" }],
      body: "Hi {{1}}, total {{2}}",
      bodyVariables: [
        { key: "{{1}}", example: "Ann" },
        { key: "{{2}}", example: "10" },
      ],
      buttons: [
        { type: "POSTBACK" as const, title: "Ok" },
        { type: "PHONE_NUMBER" as const, title: "Call", phoneNumber: "+84901" },
        {
          type: "URL" as const,
          title: "Track",
          url: "https://x.io/{{1}}",
          variables: ["abc"],
        },
      ],
    }
    const components = buildMessengerMessageTemplateComponents(form)
    // Meta lists a URL button's example as the full sample URL in an array.
    const listed = components.map((component) =>
      component.type === "BUTTONS"
        ? {
            ...component,
            buttons: component.buttons.map((button) =>
              button.type === "URL"
                ? { ...button, example: ["https://x.io/abc"] }
                : button,
            ),
          }
        : component,
    )

    expect(messengerTemplateComponentsToForm(listed)).toEqual({
      ...form,
      headerImageUrl: undefined,
    })
  })

  test("an image header keeps its stored link", () => {
    const form = messengerTemplateComponentsToForm([
      {
        type: "HEADER",
        format: "IMAGE",
        text: "Hi",
        example: { header_handle: ["https://scontent.fbcdn.net/a.jpg"] },
      },
      { type: "BODY", text: "Body" },
    ])

    expect(form).toMatchObject({
      headerType: "text_and_image",
      headerImageUrl: "https://scontent.fbcdn.net/a.jpg",
    })
  })

  test("an image header whose handle is not a link starts with no image, so the form asks for one", () => {
    const form = messengerTemplateComponentsToForm([
      {
        type: "HEADER",
        format: "IMAGE",
        text: "Hi",
        example: { header_handle: ["4::aW1hZ2U/page-owned-handle"] },
      },
      { type: "BODY", text: "Body" },
    ])

    expect(form).toMatchObject({
      headerType: "text_and_image",
      headerImageUrl: undefined,
    })
    expect(
      updateMessengerMessageTemplateRequest.safeParse(form).error?.issues,
    ).toMatchObject([{ path: ["headerImageUrl"] }])
  })

  test.each([
    [
      "a footer",
      [
        { type: "BODY", text: "x" },
        { type: "FOOTER", text: "f" },
      ],
    ],
    ["a named parameter", [{ type: "BODY", text: "Hi {{name}}" }]],
    [
      "a video header",
      [
        { type: "HEADER", format: "VIDEO" },
        { type: "BODY", text: "x" },
      ],
    ],
    [
      "a quick reply button",
      [
        { type: "BODY", text: "x" },
        { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "q" }] },
      ],
    ],
    ["no body", [{ type: "HEADER", format: "TEXT", text: "h" }]],
  ])("%s cannot be shown without losing it, so it is not editable here", (_name, components) => {
    expect(messengerTemplateComponentsToForm(components)).toBeNull()
  })
})
