"use client"

import {
  type BroadcastPlanPolicy,
  type BroadcastScheduleType,
  type BroadcastSubaction,
  broadcastChannelCapabilities,
  broadcastFlowTypes,
  broadcastSubactions,
  type ChannelType,
  type ContactFilterField,
  findBroadcastChannelCapability,
  isTemplateBroadcastSubaction,
} from "@chatbotx.io/database/partials"
import { usesRestrictedFields } from "@chatbotx.io/database/queries/contact-filter/permission"
import { stepTypes } from "@chatbotx.io/flow-config"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import { DateTimePickerField } from "@chatbotx.io/ui/components/form/date-picker-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { Separator } from "@chatbotx.io/ui/components/ui/separator"
import { useDebouncedCallback } from "@chatbotx.io/ui/hooks/use-debounced-callback"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { add } from "date-fns"
import { Loader2Icon, XIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useFormContext, useWatch } from "react-hook-form"
import { toast } from "sonner"
import { RecurrenceRuleFields } from "@/components/recurrence/recurrence-rule-fields"
import { useRecurrenceRuleSwitch } from "@/components/recurrence/use-recurrence-rule-switch"
import { createBroadcastAction } from "@/features/broadcasts/actions/create-broadcast.action"
import { updateDraftBroadcastAction } from "@/features/broadcasts/actions/update-draft-broadcast.action"
import { BroadcastAudiencePreviewDialog } from "@/features/broadcasts/components/broadcast-audience-preview-dialog"
import { BroadcastConfirmDialog } from "@/features/broadcasts/components/broadcast-confirm-dialog"
import { BroadcastPlanLimitDialog } from "@/features/broadcasts/components/broadcast-plan-limit-dialog"
import { useBroadcastPlanLimit } from "@/features/broadcasts/hooks/use-broadcast-plan-limit"
import { useInvalidateBroadcastRuns } from "@/features/broadcasts/hooks/use-invalidate-broadcast-runs"
import { isBroadcastPlanLimitOutcome } from "@/features/broadcasts/lib/broadcast-plan-limit"
import { isBroadcastRestrictedFilterOutcome } from "@/features/broadcasts/lib/broadcast-restricted-filter"
import {
  type BroadcastTargetRequest,
  createBroadcastRequest,
} from "@/features/broadcasts/schema/action"
import { useWorkspaceId } from "@/hooks/routing"
import { ContactFilter } from "../contact-filter"
import type { ContactFilterCriteria } from "../contact-filter/schema"
import { useContactStore } from "../contacts/provider/contact-store-context"
import { type FlowStateFilter, useFlows } from "../flows/provider/flow-hook"
import { InboxIcon } from "../inboxes/components/inbox-icon"
import { BroadcastFlowTargets } from "./components/broadcast-flow-targets"
import { BroadcastFlowTypeSelector } from "./components/broadcast-flow-type-selector"
import { BroadcastInboxMultiSelect } from "./components/broadcast-inbox-multi-select"
import { BroadcastSendLimitFields } from "./components/broadcast-send-limit-fields"
import { BroadcastTemplateTargets } from "./components/broadcast-template-targets"
import { ContentSetRowsProvider } from "./components/content-set-rows-controller"
import { MessengerContentSetRowPicker } from "./components/messenger-content-set-row-picker"
import {
  getBroadcastExcludedFilterFields,
  getBroadcastRestrictedFilterFields,
} from "./lib/broadcast-filter-fields"
import type { FlowForTargets } from "./lib/broadcast-flow-targets"
import {
  resolveReceiversCountLabelKey,
  resolveWindowedReceiversCount,
} from "./lib/broadcast-send-limit"
import { resolveAudienceInboxIds } from "./lib/broadcast-targets"
import {
  buildCreateBroadcastDefaultValues,
  type EditBroadcastDraft,
} from "./lib/create-broadcast-defaults"
import { buildBroadcastScheduleTypeOptions } from "./lib/schedule-type-options"
import { useSyncTargetsWithInboxIds } from "./lib/use-sync-targets-with-inbox-ids"

type BroadcastConfig = {
  value: ChannelType
  description: string
  subactions: {
    value: BroadcastSubaction
    name: string
    description: string
  }[]
}

export const buildBroadcastFlowFilter = (
  subaction: BroadcastSubaction | undefined,
): FlowStateFilter => {
  if (subaction === broadcastSubactions.enum.whatsappTemplateMessage) {
    return {
      startType: stepTypes.enum.sendWaTemplateMessage,
    }
  }
  if (subaction === broadcastSubactions.enum.messengerTemplateMessage) {
    return { startType: stepTypes.enum.sendMessengerTemplateMessage }
  }
  return {}
}

const getConfigs = (t: ReturnType<typeof useTranslations>) =>
  broadcastChannelCapabilities.map((capability) => {
    const subactions = capability.subactions.map((subaction) => ({
      value: subaction,
      name: t(`broadcasts.${subaction}.title`),
      description: t(`broadcasts.${subaction}.description`),
    }))

    return {
      value: capability.channel,
      // Channel-level copy is not rendered (the channel step shows only the icon);
      // per-subaction title/description drive every visible label.
      description: "",
      subactions,
    }
  }) satisfies BroadcastConfig[]

type CreateBroadcastFormProps = {
  canViewEmailAndPhone?: boolean
  workspaceId: string
  /**
   * Deep-link prefill (e.g. Ads Analytics' per-ad "Retarget → Send WhatsApp
   * broadcast → {segment}"). When `initialChannel` is set, the channel-picker
   * step is skipped since `watchedChannel` is already non-empty.
   */
  initialChannel?: ChannelType
  /** Pages preselected by a deep-link (resolved server-side from the integration). */
  initialInboxIds?: string[]
  initialContactFilter?: ContactFilterCriteria
  /**
   * Edit mode: an existing `draft` reopened from the list. The same schema and
   * footer apply — "Save as draft" keeps it a draft, "Confirm" schedules it —
   * only the bound action and the success toast differ.
   */
  editDraft?: EditBroadcastDraft
  planPolicy: BroadcastPlanPolicy
}

export function CreateBroadcastForm({
  canViewEmailAndPhone = true,
  workspaceId,
  initialChannel,
  initialInboxIds,
  initialContactFilter,
  editDraft,
  planPolicy,
}: CreateBroadcastFormProps) {
  const t = useTranslations()
  const router = useRouter()

  const isEditing = Boolean(editDraft)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const planLimit = useBroadcastPlanLimit()
  const invalidateRuns = useInvalidateBroadcastRuns()

  const { form, handleSubmitWithAction } = useHookFormAction(
    editDraft
      ? updateDraftBroadcastAction.bind(null, workspaceId, editDraft.id)
      : createBroadcastAction.bind(null, workspaceId),
    zodResolver(createBroadcastRequest),
    {
      actionProps: {
        onSuccess: ({ data }) => {
          if (isBroadcastRestrictedFilterOutcome(data)) {
            setConfirmOpen(false)
            toast.error(t("broadcasts.restrictedFilterNote"))
            return
          }
          if (isBroadcastPlanLimitOutcome(data)) {
            setConfirmOpen(false)
            planLimit.show(data)
            return
          }
          const status = data && "status" in data ? data.status : undefined
          toast.success(
            t(
              isEditing ? "messages.updatedSuccess" : "messages.createdSuccess",
              {
                feature: t(
                  status === "draft"
                    ? "broadcasts.status.draft"
                    : "fields.broadcast.label",
                ),
              },
            ),
          )
          // Re-arming a series writes slot records its runs page must show.
          invalidateRuns()
          router.push(`/space/${workspaceId}/broadcasts`)
        },
        onError: ({ error }) => {
          if (error.serverError) {
            toast.error(error.serverError)
          }
        },
      },
      formProps: {
        mode: "onChange",
        defaultValues:
          editDraft?.defaultValues ??
          buildCreateBroadcastDefaultValues({
            initialChannel,
            initialInboxIds,
            initialContactFilter,
          }),
      },
      errorMapProps: {},
    },
  )

  const handleSaveAsDraft = async (): Promise<void> => {
    form.setValue("saveAsDraft", true, { shouldDirty: false })
    try {
      await handleSubmitWithAction()
    } finally {
      // If validation or the action itself fails, `saveAsDraft` must not
      // stay `true` — otherwise a later Enter-key submit (which reuses this
      // same form's onSubmit) would silently create a draft instead of
      // sending.
      form.setValue("saveAsDraft", false, { shouldDirty: false })
    }
  }

  const watchedSubAction = useWatch({
    control: form.control,
    name: "subaction",
  })
  const watchedChannel = useWatch({
    control: form.control,
    name: "channel",
  })
  const watchedContactFilterForLock = useWatch({
    control: form.control,
    name: "contactFilter",
  })
  // A stored filter can hold conditions this member may not view. They stay
  // locked in the form and the broadcast service refuses to save or send
  // them, so the buttons and the Enter-key submit are blocked instead of
  // failing after the click.
  const lockedFields = getBroadcastRestrictedFilterFields(canViewEmailAndPhone)
  const hasLockedConditions = usesRestrictedFields(
    watchedContactFilterForLock,
    canViewEmailAndPhone,
  )
  const flowFilter = useMemo(
    () => buildBroadcastFlowFilter(watchedSubAction),
    [watchedSubAction],
  )
  const { data: flows = [] } = useFlows(workspaceId, { filter: flowFilter })

  return (
    <div className="flex flex-col items-center overflow-y-auto px-10 py-10">
      <Form {...form}>
        <form
          className="mx-auto mt-10 mb-10 w-full max-w-2xl flex-1 space-y-4"
          id="broadcast-form"
          onSubmit={(event) => {
            if (hasLockedConditions) {
              event.preventDefault()
              return
            }
            return handleSubmitWithAction(event)
          }}
        >
          {!watchedChannel && <CreateBroadcastChooseChannel />}

          {watchedChannel && !watchedSubAction && (
            <CreateBroadcastChooseSubaction channel={watchedChannel} />
          )}

          {watchedChannel && watchedSubAction && (
            <CreateBroadcastChooseFlow
              canViewEmailAndPhone={canViewEmailAndPhone}
              channel={watchedChannel}
              confirmOpen={confirmOpen}
              flows={flows}
              hasLockedConditions={hasLockedConditions}
              hydrated={
                editDraft && {
                  targets: editDraft.defaultValues.targets,
                  recurrenceOccurrenceCount:
                    editDraft.recurrenceOccurrenceCount,
                }
              }
              lockedFields={lockedFields}
              onConfirmOpenChange={setConfirmOpen}
              onSaveAsDraft={handleSaveAsDraft}
              planPolicy={planPolicy}
              subaction={watchedSubAction}
            />
          )}
        </form>
      </Form>
      <BroadcastPlanLimitDialog
        onDismiss={planLimit.dismiss}
        onOpenPricing={planLimit.openPricing}
        state={planLimit.state}
      />
    </div>
  )
}

function CreateBroadcastChooseChannel() {
  const t = useTranslations()
  const router = useRouter()

  const workspaceId = useWorkspaceId()

  const { setValue } = useFormContext()

  const configs = useMemo(() => getConfigs(t), [t])

  const handleChooseChannel = useCallback(
    (channel: ChannelType) => {
      setValue("channel", channel)
      const capability = findBroadcastChannelCapability(channel)
      const mustPickSubaction = (capability?.subactions.length ?? 0) > 1
      setValue(
        "subaction",
        mustPickSubaction ? null : (capability?.defaultSubaction ?? null),
      )
    },
    [setValue],
  )

  const handleBack = useCallback(() => {
    router.push(`/space/${workspaceId}/broadcasts`)
  }, [router, workspaceId])

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">{t("actions.chooseChannel")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {configs.map((config) => (
          <div className="flex w-full items-center gap-2" key={config.value}>
            <div className="min-w-0 flex-1">
              <InboxIcon channel={config.value} />
            </div>
            <Button
              onClick={() => handleChooseChannel(config.value)}
              type="button"
              variant="secondary"
            >
              {t("actions.continue")}
            </Button>
          </div>
        ))}

        <div className="mt-4 flex">
          <Button onClick={handleBack} type="button" variant="outline">
            {t("actions.back")}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

function CreateBroadcastChooseSubaction({ channel }: { channel: ChannelType }) {
  const t = useTranslations()
  const { setValue } = useFormContext()

  const configs = useMemo(
    () =>
      getConfigs(t).find((config) => config.value === channel)?.subactions ??
      [],
    [t, channel],
  )

  const handleChooseSubaction = useCallback(
    (val: BroadcastSubaction) => {
      setValue("subaction", val)
    },
    [setValue],
  )

  const handleBack = useCallback(() => {
    setValue("subaction", null)
    setValue("channel", null)
  }, [setValue])

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">
          {t("actions.chooseSubaction")}
        </CardTitle>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        {configs.map((subaction) => (
          <div className="flex w-full items-center gap-2" key={subaction.value}>
            <div className="flex flex-col gap-1">
              <span className="flex flex-1 gap-2 font-semibold">
                {subaction.name}
              </span>
              {subaction.description && (
                <span className="text-gray-500 text-sm">
                  {subaction.description}
                </span>
              )}
            </div>
            <Button
              className="ms-auto"
              onClick={() => handleChooseSubaction(subaction.value)}
              type="button"
              variant="secondary"
            >
              {t("actions.continue")}
            </Button>
          </div>
        ))}

        <div className="mt-4 flex">
          <Button onClick={handleBack} type="button" variant="outline">
            {t("actions.back")}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

type CreateBroadcastChooseFlowProps = {
  canViewEmailAndPhone: boolean
  /** The filter uses fields this member may not view: nothing can be sent or saved. */
  hasLockedConditions: boolean
  /** The filter fields this member may not view, shown locked in the condition editor. */
  lockedFields: ContactFilterField[]
  channel: ChannelType
  flows: FlowForTargets[]
  /**
   * Targets an edited draft was hydrated with, so each page's template effect
   * can tell a still-hydrated selection from one the user changed. Absent when
   * creating.
   */
  hydrated?: {
    targets: BroadcastTargetRequest[]
    recurrenceOccurrenceCount: number
  }
  confirmOpen: boolean
  onConfirmOpenChange: (open: boolean) => void
  onSaveAsDraft: () => Promise<void>
  planPolicy: BroadcastPlanPolicy
  subaction: BroadcastSubaction
}

function CreateBroadcastChooseFlow(props: CreateBroadcastChooseFlowProps) {
  const t = useTranslations()
  const router = useRouter()
  const {
    contactInboxesCount: count,
    contactInboxesCountCapped: countCapped,
    getContactInboxesCount,
    loadingInboxesCount,
  } = useContactStore((state) => state)
  const [audiencePreviewOpen, setAudiencePreviewOpen] = useState(false)
  const latestReceiversCountQueryKeyRef = useRef<string | null>(null)
  const [completedReceiversCountQueryKey, setCompletedReceiversCountQueryKey] =
    useState<string | null>(null)

  const workspaceId = useWorkspaceId()

  const schedulesOptions = useMemo(
    () => buildBroadcastScheduleTypeOptions(t),
    [t],
  )
  const [subactionInfo, setSubactionInfo] = useState<{
    value: BroadcastSubaction
    name: string
    description: string
  }>({
    value: broadcastSubactions.enum.allContacts,
    name: "",
    description: "",
  })

  const { control, setValue, getValues, formState } = useFormContext()
  const watchedTemplateType = useWatch({ control, name: "templateType" })
  const watchedSchedulesType = useWatch({ control, name: "schedulesType" })
  const watchedIntegrationWhatsappId = useWatch({
    control,
    name: "integrationWhatsappId",
  })
  const watchedIntegrationMessengerId = useWatch({
    control,
    name: "integrationMessengerId",
  })
  const watchedInboxIds = (useWatch({ control, name: "inboxIds" }) ??
    []) as string[]
  const watchedTargets = (useWatch({ control, name: "targets" }) ??
    []) as BroadcastTargetRequest[]
  const watchedContactFilter = useWatch({ control, name: "contactFilter" })
  const watchedAudienceRangeStart = useWatch({
    control,
    name: "audienceRangeStart",
  }) as number | undefined
  const watchedAudienceRangeEnd = useWatch({
    control,
    name: "audienceRangeEnd",
  }) as number | undefined

  const isTemplateSubaction = isTemplateBroadcastSubaction(props.subaction)
  const sendsTemplate = watchedTemplateType === broadcastFlowTypes.enum.template
  // Content set rows exist only for a Messenger template broadcast.
  const usesContentSetRows =
    isTemplateSubaction &&
    sendsTemplate &&
    props.subaction === broadcastSubactions.enum.messengerTemplateMessage

  useSyncTargetsWithInboxIds({
    enabled: isTemplateSubaction,
    inboxIds: watchedInboxIds,
  })

  const audienceInboxIds = useMemo(
    () =>
      resolveAudienceInboxIds({
        isTemplateSubaction,
        sendsTemplate,
        inboxIds: watchedInboxIds,
        targets: watchedTargets,
      }),
    [isTemplateSubaction, sendsTemplate, watchedInboxIds, watchedTargets],
  )

  const receiversCountParams = useMemo(
    () => ({
      contactFilter: watchedContactFilter,
      channel: props.channel,
      inboxIds: audienceInboxIds,
      integrationWhatsappId: watchedIntegrationWhatsappId,
      integrationMessengerId: watchedIntegrationMessengerId,
      subaction: props.subaction,
    }),
    [
      watchedContactFilter,
      props.channel,
      props.subaction,
      audienceInboxIds,
      watchedIntegrationWhatsappId,
      watchedIntegrationMessengerId,
    ],
  )

  const receiversCountQueryKey = useMemo(
    () => JSON.stringify(receiversCountParams),
    [receiversCountParams],
  )

  const fetchReceiversCount = useDebouncedCallback(
    async (
      params: typeof receiversCountParams,
      queryKey: string,
    ): Promise<void> => {
      await getContactInboxesCount(params)

      if (latestReceiversCountQueryKeyRef.current === queryKey) {
        setCompletedReceiversCountQueryKey(queryKey)
      }
    },
    300,
  )

  const isReceiversCountLoading =
    loadingInboxesCount ||
    completedReceiversCountQueryKey !== receiversCountQueryKey

  // The range fields never change *which* rows match — only how many are
  // taken — so they are never sent to the (expensive) count route; the
  // unwindowed total above is fetched exactly as before, and clamped to the
  // range here. Typing in the range fields costs zero requests.
  const windowedReceivers = useMemo(
    () =>
      resolveWindowedReceiversCount(
        { total: count || 0, capped: countCapped },
        {
          audienceRangeStart: watchedAudienceRangeStart,
          audienceRangeEnd: watchedAudienceRangeEnd,
        },
      ),
    [count, countCapped, watchedAudienceRangeStart, watchedAudienceRangeEnd],
  )

  const excludeFields = useMemo(
    () =>
      getBroadcastExcludedFilterFields({
        canViewEmailAndPhone: props.canViewEmailAndPhone,
        channel: props.channel,
        subaction: props.subaction,
      }),
    [props.canViewEmailAndPhone, props.channel, props.subaction],
  )

  const handleCancel = useCallback(() => {
    router.push(`/space/${workspaceId}/broadcasts`)
  }, [router, workspaceId])

  const { selectScheduleType } = useRecurrenceRuleSwitch({
    read: () => getValues("recurrence"),
    write: (rule) => setValue("recurrence", rule, { shouldValidate: true }),
  })

  const handleScheduleTypeChange = useCallback(
    (value: BroadcastScheduleType) => {
      if (value !== "future") {
        // Revalidate: clearing an expired `future` time must refresh
        // `formState.isValid` (mode "onChange" only recomputes on a validated
        // change), otherwise the submit buttons stay disabled on a stale
        // schedule error.
        setValue("schedulesAt", null, { shouldValidate: true })
      }
      selectScheduleType(value === "recurring")
    },
    [selectScheduleType, setValue],
  )

  const defaultDateTime = useMemo(() => add(new Date(), { minutes: 15 }), [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: ignore
  const handleRemoveInbox = useCallback(() => {
    setValue("channel", null)
    setValue("subaction", null)
    setValue("buttons", [])
  }, [])

  useEffect(() => {
    if (props.channel) {
      const subactions: {
        value: BroadcastSubaction
        name: string
        description: string
      }[] = getConfigs(t).flatMap((c) => (c as BroadcastConfig).subactions)

      const selectedSubaction = subactions.find(
        (s) => s.value === props.subaction,
      )
      if (selectedSubaction) {
        setSubactionInfo(selectedSubaction)
      }
    }
  }, [props.channel, props.subaction, t])

  useEffect(() => {
    latestReceiversCountQueryKeyRef.current = receiversCountQueryKey
    setCompletedReceiversCountQueryKey(null)
    fetchReceiversCount(receiversCountParams, receiversCountQueryKey)
  }, [fetchReceiversCount, receiversCountParams, receiversCountQueryKey])

  return (
    <ContentSetRowsProvider
      enabled={usesContentSetRows}
      hydratedTargets={props.hydrated?.targets}
    >
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
        <Card>
          <CardContent className="flex px-3">
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <InboxIcon channel={props.channel} label={subactionInfo.name} />
              {subactionInfo.description && (
                <span className="text-gray-500 text-sm">
                  {subactionInfo.description}
                </span>
              )}
            </div>

            <Button
              className="rounded-full"
              onClick={handleRemoveInbox}
              size="icon"
              type="button"
              variant="ghost"
            >
              <XIcon />
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex flex-col gap-6">
            <BroadcastFlowTypeSelector subaction={props.subaction} />

            {usesContentSetRows && <MessengerContentSetRowPicker />}

            {isTemplateSubaction && (
              <BroadcastInboxMultiSelect channel={props.channel} />
            )}

            {isTemplateSubaction && !sendsTemplate && (
              <BroadcastFlowTargets
                channel={props.channel}
                flows={props.flows}
              />
            )}

            {!(isTemplateSubaction || sendsTemplate) && (
              <ComboboxField
                emptyText={t("actions.noRecordFound")}
                key="flowId"
                label={t("fields.flowId.label")}
                name="flowId"
                options={props.flows.map((flow) => ({
                  label: flow.name,
                  value: flow.id,
                }))}
                placeholder={t("actions.pleaseSelect")}
                required={true}
              />
            )}
          </CardContent>
        </Card>

        {isTemplateSubaction && sendsTemplate && (
          <BroadcastTemplateTargets
            channel={props.channel}
            hydratedTargets={props.hydrated?.targets}
          />
        )}

        <Card>
          <CardContent className="flex flex-col gap-6">
            <SelectField
              defaultValue="now"
              label={t("fields.schedule.label")}
              name="schedulesType"
              options={schedulesOptions}
              required
              triggerValueChange={(value) =>
                handleScheduleTypeChange(value as BroadcastScheduleType)
              }
            />

            {watchedSchedulesType === "future" && (
              <DateTimePickerField
                disabled={{
                  before: new Date(),
                }}
                displayFormat={{ hour24: "yyyy-MM-dd HH:mm" }}
                granularity="minute"
                label={t("fields.chooseTime.label")}
                name="schedulesAt"
                required
                // ISO, never a bare "yyyy-MM-dd HH:mm:ss" wall-clock string: the
                // picked time is a wall-clock time in the OPERATOR's zone, and
                // only an ISO instant carries that offset to the server. A bare
                // string is re-read with `new Date(...)` in the server's own zone
                // (UTC in production), which silently shifts the send time.
                saveFormat="iso"
                value={defaultDateTime}
              />
            )}

            {watchedSchedulesType === "recurring" && (
              <RecurrenceRuleFields
                occurrenceCount={props.hydrated?.recurrenceOccurrenceCount}
              />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex flex-col gap-6">
            <ContactFilter
              excludeFields={excludeFields}
              inboxChannel={props.channel}
              lockedFields={props.lockedFields}
              parentName="contactFilter"
            />

            {props.hasLockedConditions && (
              <p className="text-destructive text-sm" role="alert">
                {t("broadcasts.restrictedFilterNote")}
              </p>
            )}

            <Separator />

            <BroadcastSendLimitFields planPolicy={props.planPolicy} />
          </CardContent>
        </Card>

        <div className="flex items-center justify-between">
          <Button
            className="h-auto px-0 text-gray-500 text-sm"
            disabled={
              props.hasLockedConditions ||
              isReceiversCountLoading ||
              !(windowedReceivers.count || windowedReceivers.capped)
            }
            onClick={() => setAudiencePreviewOpen(true)}
            type="button"
            variant="link"
          >
            {props.hasLockedConditions && t("broadcasts.receiversUnavailable")}
            {!props.hasLockedConditions &&
              (isReceiversCountLoading ? (
                <span className="inline-flex items-center gap-1.5">
                  <Loader2Icon className="size-3 animate-spin" />
                  {t("broadcasts.receiversLoading")}
                </span>
              ) : (
                t(resolveReceiversCountLabelKey(windowedReceivers), {
                  count: windowedReceivers.count,
                })
              ))}
          </Button>
          <div className="flex justify-end gap-2">
            <Button onClick={handleCancel} type="button" variant="outline">
              {t("actions.cancel")}
            </Button>

            <Button
              disabled={
                !formState.isValid ||
                formState.isSubmitting ||
                props.hasLockedConditions
              }
              onClick={() => props.onSaveAsDraft()}
              type="button"
              variant="secondary"
            >
              {t("actions.saveAsDraft")}
            </Button>

            <Button
              disabled={
                !formState.isValid ||
                formState.isSubmitting ||
                props.hasLockedConditions
              }
              onClick={() => {
                setValue("saveAsDraft", false, { shouldDirty: false })
                props.onConfirmOpenChange(true)
              }}
              type="button"
            >
              {formState.isSubmitting && (
                <Loader2Icon className="animate-spin" />
              )}
              {t("actions.confirm")}
            </Button>

            <BroadcastConfirmDialog
              count={windowedReceivers.count}
              countCapped={windowedReceivers.capped}
              isReceiversCountLoading={isReceiversCountLoading}
              isSubmitting={formState.isSubmitting}
              isValid={formState.isValid}
              onOpenChange={props.onConfirmOpenChange}
              onPreviewReceivers={() => setAudiencePreviewOpen(true)}
              open={props.confirmOpen}
            />
            <BroadcastAudiencePreviewDialog
              audienceRangeEnd={watchedAudienceRangeEnd}
              audienceRangeStart={watchedAudienceRangeStart}
              channel={props.channel}
              contactFilter={watchedContactFilter}
              inboxIds={audienceInboxIds}
              integrationMessengerId={watchedIntegrationMessengerId}
              integrationWhatsappId={watchedIntegrationWhatsappId}
              onOpenChange={setAudiencePreviewOpen}
              open={audiencePreviewOpen}
              subaction={props.subaction}
              total={windowedReceivers.count}
              totalCapped={windowedReceivers.capped}
              workspaceId={workspaceId}
            />
          </div>
        </div>
      </div>
    </ContentSetRowsProvider>
  )
}
