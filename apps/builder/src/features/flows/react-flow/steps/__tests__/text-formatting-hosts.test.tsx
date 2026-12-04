// @vitest-environment jsdom
import {
  type SendTextStepSchema,
  sendImageStepDefaultFn,
  sendViewCatalogStepDefaultFn,
} from "@chatbotx.io/flow-config"
import { act, type ReactElement, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { FormProvider, useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { MediaCaptionField } from "../button/media-step-options"
import GetUserDataStepEditor from "../get-user-data/editor"
import GetUserDataStepViewer from "../get-user-data/viewer"
import SendImageStepViewer from "../send-image/viewer"
import SendTextStepViewer from "../send-text/viewer"
import SendViewCatalogStepEditor from "../send-view-catalog/editor"
import SendViewCatalogStepViewer from "../send-view-catalog/viewer"
import WhatsappCallButtonStepEditor from "../whatsapp-call-button/editor"
import WhatsappCallButtonStepViewer from "../whatsapp-call-button/viewer"
import WhatsappFlowStepEditor from "../whatsapp-flow/editor"
import WhatsappFlowStepViewer from "../whatsapp-flow/viewer"
import WhatsappOptionListStepEditor from "../whatsapp-option-list/editor"
import WhatsappOptionListStepViewer from "../whatsapp-option-list/viewer"

type TiptapProps = {
  channel?: string | null
  name: string
  textFormatting?: boolean
}

const tiptapEditorFieldMock = vi.fn<(props: TiptapProps) => void>()

vi.mock("@/components/tiptap/tiptap-editor-field", () => ({
  TiptapEditorField: (props: TiptapProps) => {
    tiptapEditorFieldMock(props)
    return <div data-testid={`tiptap-${props.name}`} />
  },
}))
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ list: (items: string[]) => items.join("+") }),
}))
vi.mock("@/features/coupons/provider/use-coupon-topic-options", () => ({
  useCouponTopicOptions: () => ({ labelById: new Map<string, string>() }),
}))
vi.mock("@/components/tiptap/use-bot-field-token-labels", () => ({
  useBotFieldTokenLabels: (text: string) => text,
}))
vi.mock("@/features/inboxes/provider/inbox-hook", () => ({
  useWhatsappInboxOptions: () => [],
}))
vi.mock("../../stores/whatsapp-flow-store-provider", () => ({
  useWhatsappFlow: (
    selector: (state: { whatsappFlows: unknown[] }) => unknown,
  ) => selector({ whatsappFlows: [] }),
}))
vi.mock("../whatsapp-flow/components/flow-dialog", () => ({
  FlowDialog: () => null,
}))
vi.mock(
  "@/features/integration-whatsapp/message-templates/components/meta-catalog-product-select",
  () => ({ MetaCatalogProductSelect: () => null }),
)
vi.mock("../button/editor", () => ({ ButtonGroupEditor: () => null }))
vi.mock("../button/viewer", () => ({ ButtonGroupViewer: () => null }))
vi.mock("../base/editor", () => ({
  BaseStepEditor: ({ children }: { children: ReactNode }) => <>{children}</>,
}))
vi.mock("../../states/viewer", () => ({ BaseStateViewer: () => null }))
vi.mock("@/features/custom-fields/components/custom-field-field", () => ({
  default: () => null,
}))
vi.mock("@/features/dynamic-images/hooks/use-dynamic-image-preview", () => ({
  useDynamicImagePreview: () => ({ url: undefined, hasError: false }),
}))
vi.mock("@chatbotx.io/ui/components/ui/dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>
  return {
    Dialog: Pass,
    DialogContent: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass,
    DialogDescription: Pass,
    DialogFooter: Pass,
    DialogClose: Pass,
    DialogTrigger: Pass,
  }
})
vi.mock("@chatbotx.io/ui/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({
    children,
    "data-slot": dataSlot,
  }: {
    children: React.ReactNode
    "data-slot"?: string
  }) => <span data-slot={dataSlot}>{children}</span>,
  TooltipContent: ({ children }: { children: ReactNode }) => (
    <div data-testid="tooltip-content">{children}</div>
  ),
}))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  tiptapEditorFieldMock.mockReset()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const Harness = ({
  channel,
  children,
}: {
  channel: string
  children: ReactNode
}) => {
  const form = useForm({
    defaultValues: {
      beforeStep: { channel },
      step: {
        buttons: [],
        caption: "hi",
        flow: { fieldMappings: [], id: null, startScreenId: null },
        message: "hi",
        options: [],
        stepType: "sendImage",
        text: "hi",
      },
    },
  })
  return <FormProvider {...form}>{children}</FormProvider>
}

const renderEditor = (channel: string, ui: ReactElement) => {
  act(() => {
    root.render(<Harness channel={channel}>{ui}</Harness>)
  })
}

const callFor = (name: string) =>
  tiptapEditorFieldMock.mock.calls
    .map(([props]) => props)
    .find((props) => props.name === name)

describe("text formatting hosts: editors pass channel and textFormatting", () => {
  const hosts: [string, ReactElement, string][] = [
    [
      "getUserData message",
      <GetUserDataStepEditor key="gud" parentName="step" />,
      "step.message",
    ],
    [
      "media caption",
      <MediaCaptionField key="cap" parentName="step" />,
      "step.caption",
    ],
    [
      "whatsappOptionList",
      <WhatsappOptionListStepEditor key="ol" parentName="step" />,
      "step.text",
    ],
    [
      "whatsappCallButton",
      <WhatsappCallButtonStepEditor key="cb" parentName="step" />,
      "step.text",
    ],
    [
      "whatsappFlow",
      <WhatsappFlowStepEditor key="wf" parentName="step" />,
      "step.text",
    ],
    [
      "sendViewCatalog",
      <SendViewCatalogStepEditor key="vc" parentName="step" />,
      "step.text",
    ],
  ]

  test.each(hosts)("%s", (_label, ui, fieldName) => {
    renderEditor("whatsapp", ui)

    const props = callFor(fieldName)
    expect(props?.channel).toBe("whatsapp")
    expect(props?.textFormatting).toBe(true)
  })

  test("getUserData retryMessage gets the outer node's channel through the nested form", () => {
    renderEditor(
      "telegram",
      <GetUserDataStepEditor key="gud" parentName="step" />,
    )

    const retry = callFor("retryMessage")
    expect(retry?.channel).toBe("telegram")
    expect(retry?.textFormatting).toBe(true)
  })
})

const BOLD = "*bold*"

describe("text formatting hosts: viewers pass their channel to the preview", () => {
  const catalog = sendViewCatalogStepDefaultFn({ text: BOLD })
  const viewers: [string, (channel: string) => ReactElement][] = [
    [
      "getUserData",
      (channel) => (
        <GetUserDataStepViewer
          channel={channel}
          data={
            { message: BOLD, states: [] } as unknown as Parameters<
              typeof GetUserDataStepViewer
            >[0]["data"]
          }
        />
      ),
    ],
    [
      "image caption",
      (channel) => (
        <SendImageStepViewer
          channel={channel}
          data={{ ...sendImageStepDefaultFn(), caption: BOLD }}
        />
      ),
    ],
    [
      "sendText",
      (channel) => (
        <SendTextStepViewer
          channel={channel}
          data={{ text: BOLD, buttons: [] } as unknown as SendTextStepSchema}
        />
      ),
    ],
    [
      "whatsappOptionList",
      (channel) => (
        <WhatsappOptionListStepViewer
          channel={channel}
          data={
            { text: BOLD, options: [] } as unknown as Parameters<
              typeof WhatsappOptionListStepViewer
            >[0]["data"]
          }
        />
      ),
    ],
    [
      "whatsappCallButton",
      (channel) => (
        <WhatsappCallButtonStepViewer
          channel={channel}
          data={
            { text: BOLD } as unknown as Parameters<
              typeof WhatsappCallButtonStepViewer
            >[0]["data"]
          }
        />
      ),
    ],
    [
      "whatsappFlow",
      (channel) => (
        <WhatsappFlowStepViewer
          channel={channel}
          data={
            {
              buttons: [],
              flow: { id: null },
              text: BOLD,
            } as unknown as Parameters<typeof WhatsappFlowStepViewer>[0]["data"]
          }
        />
      ),
    ],
    [
      "sendViewCatalog",
      (channel) => (
        <SendViewCatalogStepViewer channel={channel} data={catalog} />
      ),
    ],
  ]

  const show = (ui: ReactElement) => {
    act(() => root.render(ui))
  }

  test.each(
    viewers,
  )("%s renders bold on a channel that supports it", (_l, ui) => {
    show(ui("whatsapp"))

    expect(container.querySelector("strong")?.textContent).toBe("bold")
  })

  test.each(
    viewers,
  )("%s keeps the text as typed on a channel without formatting", (_l, ui) => {
    show(ui("zalo"))

    expect(container.querySelector("strong")).toBeNull()
    expect(container.textContent).toContain(BOLD)
  })
})
