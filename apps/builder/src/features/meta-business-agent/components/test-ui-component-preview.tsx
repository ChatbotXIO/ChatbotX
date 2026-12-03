"use client"

import { useTranslations } from "next-intl"
import { type ReactNode, useState } from "react"
import type { TestReplyResource } from "../schema/test-message"
import { TestDisclosure } from "./test-disclosure"

export type TestUiComponent = TestReplyResource["uiComponents"][number]

type TestUiComponentPreviewProps = {
  component: TestUiComponent
}

type TechnicalField =
  | "id"
  | "host"
  | "imageHost"
  | "flowId"
  | "productIds"
  | "originalType"

type TechnicalLine = { field: TechnicalField; value: string }

const TECHNICAL_FIELD_KEYS = {
  id: "metaBusinessAgent.testChat.components.technical.id",
  host: "metaBusinessAgent.testChat.components.technical.host",
  imageHost: "metaBusinessAgent.testChat.components.technical.imageHost",
  flowId: "metaBusinessAgent.testChat.components.technical.flowId",
  productIds: "metaBusinessAgent.testChat.components.technical.productIds",
  originalType: "metaBusinessAgent.testChat.components.technical.originalType",
} as const satisfies Record<TechnicalField, string>

const present = (
  field: TechnicalField,
  value: string | null,
): TechnicalLine[] => (value ? [{ field, value }] : [])

/** Raw ids and hosts: shown only under "Technical details", never in the preview itself. */
const technicalLines = (component: TestUiComponent): TechnicalLine[] => {
  const base = present("id", component.id)
  switch (component.type) {
    case "ctaUrl":
    case "image":
    case "video":
    case "document":
      return [...base, ...present("host", component.host)]
    case "multiProduct":
      return [
        ...base,
        ...present("productIds", component.productRetailerIds.join(", ")),
      ]
    case "carouselQuickReply":
    case "carouselMultiQuickReply":
      return [
        ...base,
        ...component.cards.flatMap((card) =>
          present("imageHost", card.imageHost),
        ),
      ]
    case "carouselUrl":
      return [
        ...base,
        ...component.cards.flatMap((card) => [
          ...present("imageHost", card.imageHost),
          ...present("host", card.host),
        ]),
      ]
    case "flow":
      return [...base, { field: "flowId", value: String(component.flowId) }]
    case "unsupported":
      return [...base, ...present("originalType", component.originalType)]
    default:
      return base
  }
}

// Looks like a button but is a plain element: nothing in a simulated reply can be clicked.
const FakeButton = ({ label }: { label: string }) => (
  <span
    aria-disabled="true"
    className="inline-flex cursor-not-allowed rounded-md border bg-background px-3 py-1 text-sm opacity-80"
  >
    {label}
  </span>
)

const Text = ({ children }: { children: ReactNode }) => (
  <p className="whitespace-pre-line text-sm">{children}</p>
)

const Buttons = ({ labels }: { labels: string[] }) =>
  labels.length > 0 ? (
    <div className="flex flex-wrap gap-2">
      {labels.map((label, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: labels may repeat and the list is static
        <FakeButton key={`${label}-${index}`} label={label} />
      ))}
    </div>
  ) : null

type CardView = { text: string; buttons: string[] }

const Cards = ({ cards }: { cards: CardView[] }) => (
  <ul className="flex gap-2 overflow-x-auto">
    {cards.map((card, index) => (
      <li
        className="flex min-w-36 flex-col gap-2 rounded-md border p-2"
        // biome-ignore lint/suspicious/noArrayIndexKey: static preview list
        key={index}
      >
        <Text>{card.text}</Text>
        <Buttons labels={card.buttons} />
      </li>
    ))}
  </ul>
)

function PreviewBody({ component }: TestUiComponentPreviewProps) {
  const t = useTranslations()
  switch (component.type) {
    case "replyButtons":
      return (
        <>
          <Text>{component.bodyText}</Text>
          <Buttons labels={component.buttons} />
        </>
      )
    case "list":
      return (
        <>
          <Text>{component.bodyText}</Text>
          <ul className="flex flex-col gap-1">
            {component.rows.map((row, index) => (
              <li
                className="rounded-md border px-2 py-1.5 text-sm"
                // biome-ignore lint/suspicious/noArrayIndexKey: static preview list
                key={index}
              >
                {row.title}
                {row.description ? (
                  <span className="block text-muted-foreground text-xs">
                    {row.description}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          <Buttons labels={[component.buttonText]} />
        </>
      )
    case "ctaUrl":
      return (
        <>
          <Text>{component.bodyText}</Text>
          <Buttons labels={[component.buttonLabel]} />
        </>
      )
    case "catalogMessage":
      return (
        <>
          <Text>{component.bodyText}</Text>
          <Buttons
            labels={[t("metaBusinessAgent.testChat.components.catalog")]}
          />
        </>
      )
    case "multiProduct":
      return (
        <>
          <p className="font-medium text-sm">{component.headerText}</p>
          <Text>{component.bodyText}</Text>
          <p className="text-muted-foreground text-xs">
            {t("metaBusinessAgent.testChat.components.productCount", {
              count: component.productRetailerIds.length,
            })}
          </p>
        </>
      )
    case "image":
      return (
        <>
          <p className="text-muted-foreground text-sm">
            {t("metaBusinessAgent.testChat.components.image")}
          </p>
          {component.caption ? <Text>{component.caption}</Text> : null}
        </>
      )
    case "video":
      return (
        <>
          <p className="text-muted-foreground text-sm">
            {t("metaBusinessAgent.testChat.components.video")}
          </p>
          {component.caption ? <Text>{component.caption}</Text> : null}
        </>
      )
    case "document":
      return (
        <>
          <p className="text-sm">
            {component.fileName ??
              t("metaBusinessAgent.testChat.components.document")}
          </p>
          {component.caption ? <Text>{component.caption}</Text> : null}
        </>
      )
    case "location":
      return (
        <>
          {component.name ? (
            <p className="font-medium text-sm">{component.name}</p>
          ) : null}
          {component.address ? <Text>{component.address}</Text> : null}
          <p className="text-muted-foreground text-xs">
            {component.latitude}, {component.longitude}
          </p>
        </>
      )
    case "locationRequest":
      return <Text>{component.bodyText}</Text>
    case "carouselQuickReply":
    case "carouselMultiQuickReply":
      return (
        <>
          <Text>{component.bodyText}</Text>
          <Cards cards={component.cards} />
        </>
      )
    case "carouselUrl":
      return (
        <>
          <Text>{component.bodyText}</Text>
          <Cards
            cards={component.cards.map((card) => ({
              text: card.text,
              buttons: [card.buttonLabel],
            }))}
          />
        </>
      )
    case "flow":
      return (
        <p className="text-sm">
          {t("metaBusinessAgent.testChat.components.flow")}
        </p>
      )
    case "unsupported":
      return (
        <p className="text-muted-foreground text-sm">
          {t("metaBusinessAgent.testChat.components.unsupported")}
        </p>
      )
    default:
      return null
  }
}

/** A simple, non-clickable preview of one interactive element of a simulated reply. */
export function TestUiComponentPreview({
  component,
}: TestUiComponentPreviewProps) {
  const t = useTranslations()
  const [isTechnicalOpen, setIsTechnicalOpen] = useState(false)
  const lines = technicalLines(component)
  return (
    <div className="flex flex-col gap-2 rounded-md border border-dashed p-3">
      <p className="font-medium text-muted-foreground text-xs uppercase">
        {t("metaBusinessAgent.testChat.components.previewLabel")}
      </p>
      <PreviewBody component={component} />
      {lines.length > 0 ? (
        <TestDisclosure
          isOpen={isTechnicalOpen}
          onToggle={() => setIsTechnicalOpen((open) => !open)}
          title={t("metaBusinessAgent.testChat.components.technicalDetails")}
        >
          <ul className="break-all text-muted-foreground text-xs">
            {lines.map((line, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static list
              <li key={index}>
                {t(TECHNICAL_FIELD_KEYS[line.field])}: {line.value}
              </li>
            ))}
          </ul>
        </TestDisclosure>
      ) : null}
    </div>
  )
}
