"use client"

import { stepTypes } from "@chatbotx.io/flow-config"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@chatbotx.io/ui/components/ui/tabs"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { useQuery } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useMemo, useState } from "react"
import { useForm, useWatch } from "react-hook-form"
import { toast } from "sonner"
import { useChatStore } from "@/features/chat/store/chat-store-provider"
import { disableBotAfterMemberReplyAction } from "@/features/conversations/actions/disable-bot-after-member-reply.action"
import {
  BOT_DISABLE_DURATION_MS,
  isConversationActive,
} from "@/features/conversations/utils/bot-state"
import { createMessageAction } from "@/features/messages/actions/create-message.action"
import { WhatsappTemplateSendTab } from "@/features/messages/components/whatsapp-template-send-tab"
import { createMessageRequest } from "@/features/messages/schema/mutation"
import { orpc } from "@/lib/orpc/query"
import {
  buildFlowNodeChoices,
  buildInboxTemplateFlowOptions,
} from "../lib/inbox-template-flow-options"
import { getFlowNodesOptions, useFlows } from "../provider/flow-hook"

const selectTemplateIds = (templates: { id: string }[]) =>
  new Set(templates.map(({ id }) => id))

type SelectFlowDialogProps = {
  children: React.ReactNode
  title?: string
  submitText?: string
  /**
   * When set, a "Template" tab lists only flows whose first step is a message
   * template of this start type (e.g. WhatsApp). Used by the standby composer,
   * where a partner owns the thread and only templates may be sent.
   */
  templateStartType?: string
}

export function SelectFlowDialog(props: SelectFlowDialogProps) {
  const conversationId = useChatStore((state) => state.activeConversationId)
  const inboxId = useChatStore(
    (state) =>
      state.conversations.find((item) => item.id === state.activeConversationId)
        ?.contactInboxes[0]?.inboxId,
  )

  // Flow copies can share node IDs. Reset the selection when the send target
  // or template restriction changes.
  return (
    <ConversationFlowDialog
      key={JSON.stringify([conversationId, inboxId, props.templateStartType])}
      {...props}
    />
  )
}

function ConversationFlowDialog({
  children,
  title,
  submitText,
  templateStartType,
}: SelectFlowDialogProps) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const { activeConversationId, conversations, updateConversation } =
    useChatStore((state) => state)

  const conversation = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) ?? null,
    [conversations, activeConversationId],
  )

  // Only a channel whose policy allows `whatsappTemplate` has a template-send
  // tab; other template-first channels (Messenger) get the scoped flow lists
  // alone.
  // Same contact inbox the composer reads, so dialog and composer agree.
  const contactInbox = conversation?.contactInboxes[0]
  const hasTemplateTab =
    Boolean(templateStartType) &&
    Boolean(
      contactInbox?.messagingWindow.closedSendOptions.includes(
        "whatsappTemplate",
      ),
    )
  const [activeTab, setActiveTab] = useState(
    hasTemplateTab ? "template" : "flows",
  )
  // The messaging policy can change while the dialog is mounted.
  const currentTab =
    !hasTemplateTab && activeTab === "template" ? "flows" : activeTab

  const inboxId = contactInbox?.inboxId
  const whatsappInboxId =
    contactInbox?.channel === "whatsapp" ? inboxId : undefined
  const workspaceId = conversation?.workspaceId ?? ""
  const { data: flows } = useFlows(workspaceId, {
    enabled: open,
    filter: templateStartType ? { startType: templateStartType } : undefined,
  })
  const { data: whatsappTemplateIds } = useQuery(
    orpc.whatsappMessageTemplateAPIs.listWhatsappMessageTemplatesInternalAPI.queryOptions(
      {
        input: { workspaceId, inboxId, status: "APPROVED" },
        select: selectTemplateIds,
        enabled: Boolean(
          open &&
            workspaceId &&
            inboxId &&
            templateStartType === stepTypes.enum.sendWaTemplateMessage,
        ),
      },
    ),
  )
  const { data: messengerTemplateIds } = useQuery(
    orpc.messengerMessageTemplateAPIs.listMessengerMessageTemplatesInternalAPI.queryOptions(
      {
        input: { workspaceId, inboxId, status: "APPROVED" },
        select: selectTemplateIds,
        enabled: Boolean(
          open &&
            workspaceId &&
            inboxId &&
            templateStartType === stepTypes.enum.sendMessengerTemplateMessage,
        ),
      },
    ),
  )
  const flowGroups = useMemo(() => {
    if (!templateStartType) {
      return (flows ?? []).map((flow) => ({
        label: flow.name,
        value: flow.id,
        children: getFlowNodesOptions(flow.flowVersions),
      }))
    }
    if (!inboxId) {
      return []
    }
    const templateIds =
      templateStartType === stepTypes.enum.sendWaTemplateMessage
        ? whatsappTemplateIds
        : messengerTemplateIds
    if (!templateIds) {
      return []
    }
    return buildInboxTemplateFlowOptions(
      flows ?? [],
      templateStartType,
      templateIds,
    )
  }, [
    flows,
    inboxId,
    messengerTemplateIds,
    templateStartType,
    whatsappTemplateIds,
  ])
  const flowOptions = useMemo(
    () => flowGroups.map(({ label, value }) => ({ label, value })),
    [flowGroups],
  )
  const { options: nodeOptions, targets: nodeTargets } = useMemo(
    () => buildFlowNodeChoices(flowGroups),
    [flowGroups],
  )
  // The picker key stays local. The send action receives the two real IDs.
  const nodePicker = useForm<{ nodeChoice: string }>({
    defaultValues: { nodeChoice: "" },
  })

  const { execute: disableBot } = useAction(
    disableBotAfterMemberReplyAction.bind(
      null,
      conversation?.workspaceId ?? "",
    ),
    {
      onSuccess: () => {
        if (conversation) {
          updateConversation(conversation.id, {
            botEnabled: false,
            botResumeAt: new Date(Date.now() + BOT_DISABLE_DURATION_MS),
          })
        }
      },
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )

  const { form, handleSubmitWithAction, resetFormAndAction } =
    useHookFormAction(
      createMessageAction.bind(
        null,
        conversation?.workspaceId ?? "",
        conversation?.id ?? "",
      ),
      zodResolver(createMessageRequest),
      {
        actionProps: {
          onSuccess: () => {
            if (conversation && isConversationActive(conversation)) {
              disableBot({ ids: [conversation.id] })
            }
            setOpen(false)
            nodePicker.reset()
            resetFormAndAction()
          },
          onError: ({ error }) => {
            if (error.serverError) {
              toast.error(error.serverError)
            }
          },
        },
        errorMapProps: {},
      },
    )

  const { control } = form
  const nodeId = useWatch({ control, name: "nodeId" })
  const flowId = useWatch({ control, name: "flowId" })
  const nodeChoice = useWatch({
    control: nodePicker.control,
    name: "nodeChoice",
  })
  const selectedNode = nodeChoice ? nodeTargets.get(nodeChoice) : undefined
  const canSendSelection =
    currentTab === "steps"
      ? selectedNode?.flowId === flowId &&
        selectedNode?.nodeId === nodeId &&
        !!selectedNode
      : !templateStartType ||
        flowOptions.some((option) => option.value === flowId)

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger render={children as React.ReactElement} />
      <DialogContent className="max-h-screen max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title ?? t("actions.sendFlow")}</DialogTitle>
        </DialogHeader>
        <Tabs
          onValueChange={(value) => {
            setActiveTab(value)
            nodePicker.reset()
            resetFormAndAction()
          }}
          value={currentTab}
        >
          <TabsList
            className={`grid w-full ${
              hasTemplateTab ? "grid-cols-3" : "grid-cols-2"
            }`}
          >
            {hasTemplateTab && (
              <TabsTrigger value="template">
                {t("fields.template.label")}
              </TabsTrigger>
            )}
            <TabsTrigger value="flows">{t("fields.flows.label")}</TabsTrigger>
            <TabsTrigger value="steps">{t("fields.steps.label")}</TabsTrigger>
          </TabsList>

          {/* The template tab sends a real WhatsApp template (its own form),
              so it stays outside the flow/node picker's form. */}
          {hasTemplateTab && (
            <TabsContent className="mt-4" value="template">
              <WhatsappTemplateSendTab
                conversationId={conversation?.id ?? ""}
                inboxId={whatsappInboxId}
                onDone={() => setOpen(false)}
                workspaceId={conversation?.workspaceId ?? ""}
              />
            </TabsContent>
          )}

          <Form {...form}>
            <form
              className="space-y-5"
              onSubmit={(event) => {
                if (!canSendSelection) {
                  event.preventDefault()
                  return
                }
                return handleSubmitWithAction(event)
              }}
            >
              <TabsContent className="mt-4" value="flows">
                <ComboboxField
                  emptyText={t("actions.noRecordFound")}
                  name="flowId"
                  options={flowOptions}
                  placeholder={t("fields.flows.placeholder")}
                  portal={true}
                  required
                />
              </TabsContent>

              <TabsContent className="mt-4" value="steps">
                <Form {...nodePicker}>
                  <ComboboxField
                    emptyText={t("actions.noRecordFound")}
                    name="nodeChoice"
                    options={nodeOptions}
                    placeholder={t("fields.steps.placeholder")}
                    portal={true}
                    required
                    triggerValueChange={(value) => {
                      const target = nodeTargets.get(value)
                      if (target) {
                        form.setValue("flowId", target.flowId)
                        form.setValue("nodeId", target.nodeId, {
                          shouldValidate: true,
                        })
                      }
                    }}
                  />
                </Form>
              </TabsContent>

              {currentTab !== "template" && (
                <div className="flex justify-end gap-2">
                  <DialogClose
                    render={
                      <Button variant="outline">{t("actions.cancel")}</Button>
                    }
                  />

                  <Button
                    disabled={
                      !(canSendSelection && form.formState.isValid) ||
                      form.formState.isSubmitting
                    }
                    type="submit"
                  >
                    {form.formState.isSubmitting && (
                      <Loader2 className="animate-spin" />
                    )}
                    {submitText || t("actions.confirm")}
                  </Button>
                </div>
              )}
            </form>
          </Form>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
