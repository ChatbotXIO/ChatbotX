"use client"

import {
  type ChannelType,
  messengerParameterFormatOf,
} from "@chatbotx.io/database/partials"
import {
  extractTemplateParams,
  type MessengerTemplateComponent,
  type MessengerTemplateParams,
  type TemplateComponent,
  type WaTemplateParams,
} from "@chatbotx.io/flow-config"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { useTranslations } from "next-intl"
import {
  type ComponentType,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
} from "react"
import { useFormContext, useWatch } from "react-hook-form"
import { useFlowTemplate } from "@/features/flows/react-flow/stores/flow-template-store-provider"
import { MessengerTemplateParamsForm } from "@/features/integration-messenger/message-templates/components/template-params-form"
import { MessengerTemplatePreview } from "@/features/integration-messenger/message-templates/components/template-preview"
import {
  type CardSetChoice,
  describeBroadcastContentSet,
  expectedSetOf,
  shownSetOf,
} from "@/features/integration-messenger/message-templates/lib/content-sets"
import type { ListMessengerMessageTemplatesResponse } from "@/features/integration-messenger/message-templates/schema/query"
import { TemplateParamsForm } from "@/features/integration-whatsapp/message-templates/components/template-params-form"
import { TemplatePreview } from "@/features/integration-whatsapp/message-templates/components/template-preview"
import type { ListWhatsappMessageTemplatesResponse } from "@/features/integration-whatsapp/message-templates/schema/query"
import {
  buildTargetTemplateOptions,
  SENDABLE_MESSENGER_TEMPLATE_STATUS,
  SENDABLE_WHATSAPP_TEMPLATE_STATUS,
  type TargetTemplateOption,
} from "../lib/broadcast-targets"
import type { BroadcastTargetRequest } from "../schema/action"
import { useContentSetRows, useSeedRun } from "./content-set-rows-controller"
import { ContentSetSelect } from "./content-set-select"
import { MessengerBroadcastFlowButtons } from "./messenger-broadcast-flow-buttons"
import { MessengerContentSetStatus } from "./messenger-content-set-status"

type TargetTemplateFieldsProps = {
  /** Form path of this page's target, e.g. `targets.0`. */
  fieldName: string
  inboxId: string
  inboxName: string
  /** Template id the edited draft was hydrated with for this page. */
  hydratedTemplateId?: string
  /** The template is fixed by the broadcast-wide selection: no picker, params only. */
  templatePickerHidden?: boolean
  /** Shown above the fields (the page name, or the pages of a structure group). */
  title?: string
}

type TemplateSeed = Pick<BroadcastTargetRequest, "templateData">

/**
 * The page's template picker — the same control for every channel; only the
 * field label differs. Hidden when the template is fixed by a broadcast-wide
 * selection (`templatePickerHidden`).
 */
function TargetTemplatePicker(props: {
  hidden?: boolean
  /** Called with the template the user picked. */
  onPick?: (templateId: string) => void
  label: string
  name: string
  options: TargetTemplateOption[]
}) {
  const t = useTranslations()
  if (props.hidden) {
    return null
  }
  return (
    <ComboboxField
      emptyText={t("actions.noRecordFound")}
      label={props.label}
      name={props.name}
      options={props.options}
      placeholder={t("actions.pleaseSelect")}
      required={true}
      triggerValueChange={props.onPick}
    />
  )
}

/**
 * One page's card: its name on the left of the header and, when it has one, a
 * status on the right (wrapping under the name on a narrow screen).
 */
function TargetCardShell({
  title,
  status,
  children,
}: {
  title: string
  status?: ReactNode
  children: ReactNode
}) {
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <CardTitle className="text-base">{title}</CardTitle>
          {status}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">{children}</CardContent>
    </Card>
  )
}

/** The labelled "Preview" section wrapping a channel's own preview component. */
function TargetTemplatePreviewSection({ children }: { children: ReactNode }) {
  const t = useTranslations()
  return (
    <div>
      <div className="mb-2 font-medium text-xs">
        {t("flows.fields.preview")}
      </div>
      {children}
    </div>
  )
}

/**
 * Shared selection logic of a page's template picker: only this page's
 * approved templates are offered, and the card's template is looked up among
 * them.
 */
function useTargetTemplateOptions<
  TTemplate extends {
    id: string
    name: string
    language: string
    status: string
  },
>(
  props: TargetTemplateFieldsProps & {
    templates: readonly TTemplate[]
    templateInboxId: (template: TTemplate) => string
    /** The only status of a template the channel can send. */
    sendableStatus: string
  },
) {
  const {
    fieldName,
    inboxId,
    inboxName,
    templates,
    templateInboxId,
    sendableStatus,
  } = props
  const { control } = useFormContext()
  const templateIdField = `${fieldName}.templateId`
  const watchedTemplateId = useWatch({ control, name: templateIdField }) as
    | string
    | undefined
  const options = useMemo(
    () =>
      buildTargetTemplateOptions(
        templates
          .filter((template) => template.status === sendableStatus)
          .map((template) => ({
            id: template.id,
            name: template.name,
            language: template.language,
            inboxId: templateInboxId(template),
          })),
        { inboxId, inboxName },
      ),
    [templates, templateInboxId, inboxId, inboxName, sendableStatus],
  )

  const selectedTemplate = useMemo(
    () =>
      templates.find(
        (template) =>
          template.id === watchedTemplateId &&
          templateInboxId(template) === inboxId,
      ) ?? null,
    [templates, templateInboxId, inboxId, watchedTemplateId],
  )

  return { templateIdField, watchedTemplateId, options, selectedTemplate }
}

const whatsappTemplateInboxId = (
  template: ListWhatsappMessageTemplatesResponse[number],
) => template.integrationWhatsapp.inboxId

const seedWhatsappTemplate = (
  template: ListWhatsappMessageTemplatesResponse[number],
): TemplateSeed => ({
  templateData: extractTemplateParams(
    template.components as TemplateComponent[],
  ),
})

function WhatsappTargetTemplateFields(props: TargetTemplateFieldsProps) {
  const t = useTranslations()
  const templates = useFlowTemplate((state) => state.whatsappTemplates)
  const { control, setValue } = useFormContext()
  const { templateIdField, watchedTemplateId, options, selectedTemplate } =
    useTargetTemplateOptions({
      ...props,
      templates,
      templateInboxId: whatsappTemplateInboxId,
      sendableStatus: SENDABLE_WHATSAPP_TEMPLATE_STATUS,
    })
  // The template the card's params belong to: the reopened draft's, then the
  // one last seeded. A reopened draft keeps its stored params until another
  // template is picked.
  const heldTemplateId = useRef(props.hydratedTemplateId)
  const { fieldName } = props
  useEffect(() => {
    if (!watchedTemplateId || templates.length === 0) {
      return
    }
    if (!selectedTemplate) {
      // A draft keeps its stored params while its template is missing from the
      // list (it may not have loaded yet); any other card has none to keep.
      if (heldTemplateId.current !== watchedTemplateId) {
        heldTemplateId.current = undefined
        setValue(`${fieldName}.templateData`, undefined)
        setValue(`${fieldName}.buttons`, [], { shouldValidate: true })
      }
      return
    }
    if (selectedTemplate.id !== heldTemplateId.current) {
      heldTemplateId.current = selectedTemplate.id
      setValue(
        `${fieldName}.templateData`,
        seedWhatsappTemplate(selectedTemplate).templateData,
      )
      setValue(`${fieldName}.buttons`, [], { shouldValidate: true })
    }
  }, [
    watchedTemplateId,
    templates.length,
    selectedTemplate,
    fieldName,
    setValue,
  ])
  const templateData = useWatch({
    control,
    name: `${props.fieldName}.templateData`,
  }) as WaTemplateParams | undefined

  return (
    <TargetCardShell title={props.title ?? props.inboxName}>
      <TargetTemplatePicker
        hidden={props.templatePickerHidden}
        label={t("fields.templateId.label")}
        name={templateIdField}
        options={options}
      />

      {selectedTemplate && (
        <div className="space-y-4">
          <TemplateParamsForm
            components={selectedTemplate.components as TemplateComponent[]}
            parentName={`${props.fieldName}.templateData`}
          />
          <TargetTemplatePreviewSection>
            <TemplatePreview
              bodyParams={templateData?.body || []}
              buttonParams={templateData?.button || []}
              components={selectedTemplate.components as TemplateComponent[]}
              headerParams={templateData?.header || []}
              limitedTimeOfferParam={templateData?.limited_time_offer}
            />
          </TargetTemplatePreviewSection>
        </div>
      )}
    </TargetCardShell>
  )
}

const messengerTemplateInboxId = (
  template: ListMessengerMessageTemplatesResponse[number],
) => template.integrationMessenger.inboxId

function MessengerTargetTemplateFields(props: TargetTemplateFieldsProps) {
  const t = useTranslations()
  const templates = useFlowTemplate((state) => state.messengerTemplates)
  const { control, watch } = useFormContext()
  const controller = useContentSetRows()
  const seedRun = useSeedRun(props.inboxId)
  const { templateIdField, watchedTemplateId, options, selectedTemplate } =
    useTargetTemplateOptions({
      ...props,
      templates,
      templateInboxId: messengerTemplateInboxId,
      sendableStatus: SENDABLE_MESSENGER_TEMPLATE_STATUS,
    })
  const cardChoice = useWatch({
    control,
    name: `${props.fieldName}.contentSet`,
  }) as CardSetChoice | undefined
  const templateData = useWatch({
    control,
    name: `${props.fieldName}.templateData`,
  }) as MessengerTemplateParams | undefined
  const expectedSet = expectedSetOf({
    card: cardChoice,
    row: controller.rowSetOf(props.inboxId, selectedTemplate?.id),
  })
  // A template without content sets shows no status: the card looks and works
  // as it did before content sets existed.
  const contentSet = selectedTemplate?.contentSets?.length
    ? describeBroadcastContentSet({
        template: selectedTemplate,
        setName: expectedSet,
        templateData,
      })
    : null
  const restoreSeed = () => controller.restoreCard(props.inboxId)

  // A user edit of the values (typing, paste, cut, a variable picked from the
  // toolbar) reaches the form through a field's `onChange`, which RHF reports
  // with `type: "change"`; the controller's own `setValue` carries no type. This
  // is how a card becomes hand-edited, whatever the editor did.
  const { fieldName, inboxId } = props
  const { markManual } = controller
  useEffect(() => {
    const subscription = watch((_values, { name, type }) => {
      if (type === "change" && name?.startsWith(`${fieldName}.templateData`)) {
        markManual(inboxId)
      }
    })
    return () => subscription.unsubscribe()
  }, [watch, fieldName, inboxId, markManual])

  // A template missing from the Page's list (a refetch, a deleted template) is
  // not cleared like a WhatsApp card: a refetch must never wipe what the user
  // built, and the card simply shows no fields until the template is back.

  return (
    <TargetCardShell
      status={
        contentSet && (
          <MessengerContentSetStatus
            onRestore={restoreSeed}
            state={contentSet}
          />
        )
      }
      title={props.title ?? props.inboxName}
    >
      <TargetTemplatePicker
        hidden={props.templatePickerHidden}
        label={t("fields.messengerTemplateId.label")}
        name={templateIdField}
        onPick={(templateId) =>
          controller.pickTemplate(props.inboxId, templateId, watchedTemplateId)
        }
        options={options}
      />

      {selectedTemplate && (
        <div className="space-y-4">
          {selectedTemplate.contentSets && (
            <ContentSetSelect
              defaultLabel={t(
                "messenger.messageTemplate.contentSets.broadcast.cardDefault",
              )}
              editedCount={contentSet?.origin === "edited" ? 1 : 0}
              label={t(
                "messenger.messageTemplate.contentSets.broadcast.cardLabel",
              )}
              onChange={(value) =>
                controller.pickSet(
                  props.inboxId,
                  value === undefined
                    ? { kind: "templateDefault" }
                    : { kind: "named", name: value },
                )
              }
              options={selectedTemplate.contentSets.map((set) => ({
                value: set.name,
                label: set.name,
              }))}
              value={shownSetOf({
                card: cardChoice,
                matched: contentSet?.matchedSet,
                expected: expectedSet,
                sets: selectedTemplate.contentSets,
              })}
            />
          )}
          <MessengerTemplateParamsForm
            components={
              selectedTemplate.components as MessengerTemplateComponent[]
            }
            key={seedRun}
            parameterFormat={messengerParameterFormatOf(
              selectedTemplate.parameterFormat,
            )}
            parentName={`${props.fieldName}.templateData`}
          />
          <TargetTemplatePreviewSection>
            <MessengerTemplatePreview
              bodyParams={templateData?.body || []}
              buttonParams={templateData?.button || []}
              components={
                selectedTemplate.components as MessengerTemplateComponent[]
              }
              headerParams={templateData?.header || []}
            />
          </TargetTemplatePreviewSection>
          <MessengerBroadcastFlowButtons name={`${props.fieldName}.buttons`} />
        </div>
      )}
    </TargetCardShell>
  )
}

// One template picker per template-capable channel. Adding a channel means
// adding one entry here; the card itself stays channel-agnostic.
const targetTemplateFieldsByChannel: Partial<
  Record<ChannelType, ComponentType<TargetTemplateFieldsProps>>
> = {
  whatsapp: WhatsappTargetTemplateFields,
  messenger: MessengerTargetTemplateFields,
}

type BroadcastTargetCardProps = TargetTemplateFieldsProps & {
  channel: ChannelType
}

/** One page of a multi-page template broadcast: its template, params and preview. */
export function BroadcastTargetCard({
  channel,
  ...fieldsProps
}: BroadcastTargetCardProps) {
  const TemplateFields = targetTemplateFieldsByChannel[channel]
  if (!TemplateFields) {
    return null
  }
  return <TemplateFields {...fieldsProps} />
}
