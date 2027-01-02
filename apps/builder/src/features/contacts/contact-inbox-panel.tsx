"use client"

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@chatbotx.io/ui/components/ui/accordion"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@chatbotx.io/ui/components/ui/tabs"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { PlusIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useQueryStates } from "nuqs"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { CreateContactAppointmentDialog } from "@/features/appointment-management/components/inbox/create-contact-appointment-dialog"
import { AiInsightsIcon } from "@/features/conversation-intelligence/components/ai-insights-icon"
import { InsightsPanel } from "@/features/conversation-intelligence/components/insights-panel"
import { ContactOrdersSection } from "@/features/orders/components/inbox/contact-orders-section"
import { CreateInboxOrderForm } from "@/features/orders/components/inbox/create-inbox-order-form"
import { ContactPipelinesSection } from "@/features/pipelines/components/inbox/contact-pipelines-section"
import { orpc } from "@/lib/orpc/query"
import { useChatStore } from "../chat/store/chat-store-provider"
import { ContactNotesManage } from "../contact-notes/contact-notes-manage"
import UpdateContactSequenceField, {
  type ContactSequence,
} from "../contact-sequences/update-contact-sequence-field"
import { useThreadControl } from "../conversations/hooks/use-thread-control"
import { conversationFilterParsers } from "../conversations/lib/conversation-filter-url"
import { ContactAdReferralsList } from "./components/contact-ad-referrals-list"
import { ContactAppointmentsList } from "./components/contact-appointments-list"
import { ContactBroadcastsList } from "./components/contact-broadcasts-list"
import { ContactThreadControlSection } from "./components/contact-thread-control-section"
import { ContactTouchpointsList } from "./components/contact-touchpoints-list"
import { SectionQueryState } from "./components/section-query-state"
import UpdateContactTagField from "./components/update-contact-tag-field"
import { ContactDetail } from "./contact-detail"
import { useAutoRefreshContactProfile } from "./hooks/use-auto-refresh-contact-profile"
import { contactDisplayName } from "./lib/contact-display-name"
import { contactTagsQueryOptions } from "./lib/contact-tags-query"
import type { GetContactResponse } from "./schema/query"

type PanelTab = "info" | "createOrder" | "insights"

/** The active tab takes the brand's colour, so a white-label theme carries through. */
const BRAND_TAB_CLASS =
  "flex-1 justify-center py-2 data-active:border-primary data-active:text-primary dark:data-active:border-primary dark:data-active:text-primary"

type AccordionModule = {
  readonly keyName: string
  readonly content: React.ReactNode
}

export const ContactInboxPanel = ({
  workspaceId,
  activeConversationId,
  canOpenBroadcasts = false,
  canViewEmailAndPhone,
}: {
  workspaceId: string
  activeConversationId: string | null
  /** Without it the panel shows no email or phone row, so a hidden value cannot be overwritten. */
  canViewEmailAndPhone: boolean
  /** Whether the member may open the Broadcasts section: a broadcast's name links there only then. */
  canOpenBroadcasts?: boolean
}) => {
  const t = useTranslations()

  const { conversations, seededContact } = useChatStore((state) => state)

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) ?? null,
    [conversations, activeConversationId],
  )
  const storeContact = activeConversation?.contact ?? null

  const contactId = storeContact?.id
  const contactQueryOptions =
    orpc.contactsAPIs.getContactAuthenticatedAPI.queryOptions({
      input: { workspaceId, contactId: contactId ?? "" },
      enabled: Boolean(activeConversationId && contactId),
      initialData:
        seededContact && seededContact.id === contactId
          ? seededContact
          : undefined,
      // The seed carries stored profile facts only (first paint never waits
      // on the channel). Epoch 0 marks it stale so the query refetches on
      // mount and the live values replace them.
      initialDataUpdatedAt: 0,
    })
  const { data: contactData = null } = useQuery(contactQueryOptions)
  const queryClient = useQueryClient()

  const setContactData = useCallback(
    (
      updater: (
        previousContact: GetContactResponse | null,
      ) => GetContactResponse | null,
    ) => {
      queryClient.setQueryData(
        contactQueryOptions.queryKey,
        (previousContact) => updater(previousContact ?? null) ?? undefined,
      )
    },
    [contactQueryOptions.queryKey, queryClient],
  )
  const onProfileUpdated = useCallback(
    () =>
      queryClient.invalidateQueries({
        queryKey: contactQueryOptions.queryKey,
      }),
    [contactQueryOptions.queryKey, queryClient],
  )

  useAutoRefreshContactProfile({
    workspaceId,
    conversation: activeConversation,
    setContactData,
    onProfileUpdated,
  })
  const [openAccordionItems, setOpenAccordionItems] = useState<string[]>([])
  // Opening a chat from Needs Attention or an AI Insights filter shows its insights first.
  const [attentionFilters] = useQueryStates({
    needsAttention: conversationFilterParsers.needsAttention,
    intelligenceOutcomes: conversationFilterParsers.intelligenceOutcomes,
    intelligencePriorities: conversationFilterParsers.intelligencePriorities,
  })
  const insightsFirst = !!(
    attentionFilters.needsAttention ||
    attentionFilters.intelligenceOutcomes?.length ||
    attentionFilters.intelligencePriorities?.length
  )
  const insightsFirstRef = useRef(insightsFirst)
  insightsFirstRef.current = insightsFirst
  // The tab the agent picked keeps while the same filters stay on.
  const pickedTab = useRef<PanelTab | null>(null)
  const filterKey = JSON.stringify(attentionFilters)
  const [panelTab, setPanelTab] = useState<PanelTab>(
    insightsFirst ? "insights" : "info",
  )

  const threadControl = useThreadControl(activeConversation)
  const routingSectionKey = t("conversationRouting.panel.title")
  // A partner (Meta AI or another app) is handling the thread while we listen.
  const isPartnerHandling = threadControl?.state === "standby"
  const isPartnerHandlingRef = useRef(isPartnerHandling)
  isPartnerHandlingRef.current = isPartnerHandling

  // Runs before the switch below, which reads the picked tab.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the filters are the trigger, not an input
  useEffect(() => {
    pickedTab.current = null
  }, [filterKey])

  // On conversation switch, collapse every module — but auto-open the routing
  // section when a partner is already handling the thread, so the agent sees
  // why the composer is locked without hunting for it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: resets only on conversation switch; the current routing state is read via ref, not as a trigger
  useEffect(() => {
    setOpenAccordionItems(
      isPartnerHandlingRef.current ? [routingSectionKey] : [],
    )
    setPanelTab(
      insightsFirstRef.current ? (pickedTab.current ?? "insights") : "info",
    )
  }, [activeConversationId, routingSectionKey])

  // A handover that lands while the panel is open expands the section too,
  // without collapsing anything the agent opened themselves.
  useEffect(() => {
    if (!isPartnerHandling) {
      return
    }
    setOpenAccordionItems((prev) =>
      prev.includes(routingSectionKey) ? prev : [...prev, routingSectionKey],
    )
  }, [isPartnerHandling, routingSectionKey])

  const accordionModules: AccordionModule[] = useMemo(() => {
    if (!contactData) {
      return []
    }

    // Conversation routing follows the touchpoints, and only exists once
    // routing was observed on the contact's routing-capable thread.
    const routingModules: AccordionModule[] =
      threadControl && activeConversationId
        ? [
            {
              keyName: t("conversationRouting.panel.title"),
              content: (
                <ContactThreadControlSection
                  conversationId={activeConversationId}
                  threadControl={threadControl}
                  workspaceId={workspaceId}
                />
              ),
            },
          ]
        : []

    // "Opted In through" leads the panel, above conversation routing.
    const touchpointsModules: AccordionModule[] = [
      {
        keyName: t("contactTouchpoints.title"),
        content: (
          <ContactTouchpointsList
            contactId={contactData.id}
            key={contactData.id}
            workspaceId={workspaceId}
          />
        ),
      },
    ]

    return [
      ...touchpointsModules,
      ...routingModules,
      {
        keyName: t("contactAdReferrals.title"),
        content: (
          <ContactAdReferralsList
            contactId={contactData.id}
            workspaceId={workspaceId}
          />
        ),
      },
      {
        keyName: t("appointments.title"),
        content: (
          <ContactAppointmentsSection
            contactId={contactData.id}
            conversationId={activeConversationId}
            key={contactData.id}
            workspaceId={workspaceId}
          />
        ),
      },
      {
        keyName: t("coupons.title"),
        content: (
          <ContactCouponsSection
            contactId={contactData.id}
            workspaceId={workspaceId}
          />
        ),
      },
      {
        keyName: t("fields.tags.label"),
        content: (
          <ContactTagsSection
            contact={contactData}
            key={contactData.id}
            workspaceId={workspaceId}
          />
        ),
      },
      {
        keyName: t("fields.pipelines.label"),
        content: (
          <ContactPipelinesSection
            contactId={contactData.id}
            contactName={
              contactDisplayName(contactData) ??
              t("pipelines.board.unknownContact")
            }
            key={contactData.id}
            workspaceId={workspaceId}
          />
        ),
      },
      {
        keyName: t("broadcasts.title"),
        content: (
          <ContactBroadcastsList
            canOpenBroadcast={canOpenBroadcasts}
            contactId={contactData.id}
            key={contactData.id}
            workspaceId={workspaceId}
          />
        ),
      },
      {
        keyName: t("sequences.title"),
        content: (
          <ContactSequencesSection
            contact={contactData}
            contactId={contactData.id}
            workspaceId={workspaceId}
          />
        ),
      },
    ]
  }, [
    contactData,
    workspaceId,
    t,
    threadControl,
    activeConversationId,
    canOpenBroadcasts,
  ])

  if (!storeContact) {
    return null
  }

  return (
    <Tabs
      className="w-full gap-2"
      onValueChange={(value) => {
        pickedTab.current = value as PanelTab
        setPanelTab(value as PanelTab)
      }}
      value={panelTab}
    >
      <TabsList className="w-full overflow-hidden px-0 [&>div]:w-full [&>div]:gap-0">
        <TabsTrigger className={BRAND_TAB_CLASS} value="info">
          {t("orders.inboxPanel.tabs.info")}
        </TabsTrigger>
        <TabsTrigger className={BRAND_TAB_CLASS} value="createOrder">
          {t("orders.inboxPanel.tabs.createOrder")}
        </TabsTrigger>
        <TabsTrigger className={`${BRAND_TAB_CLASS} gap-1.5`} value="insights">
          <AiInsightsIcon />
          {t("conversationIntelligence.insights")}
        </TabsTrigger>
      </TabsList>
      <TabsContent className="flex flex-col gap-2" value="info">
        <ContactDetail
          activeConversationId={activeConversationId}
          canViewEmailAndPhone={canViewEmailAndPhone}
          contact={contactData}
          onCustomFieldsReset={() =>
            setContactData((previousContact) =>
              previousContact
                ? { ...previousContact, customFields: [] }
                : previousContact,
            )
          }
        />

        {contactData?.id ? (
          <ContactNotesSection
            contactId={contactData.id}
            workspaceId={workspaceId}
          />
        ) : null}

        <Accordion
          className="w-full"
          onValueChange={(value) => setOpenAccordionItems(value as string[])}
          value={openAccordionItems}
        >
          {accordionModules.map((module, index) => (
            <AccordionItem
              className="transition-all hover:data-[state=open]:rounded-none"
              key={module.keyName}
              value={module.keyName}
            >
              <AccordionTrigger
                className={`rounded-none p-2 transition-all ${index === 0 ? "border-t" : ""}`}
              >
                <div className="flex items-center gap-2">{module.keyName}</div>
              </AccordionTrigger>
              <AccordionContent>
                {openAccordionItems.includes(module.keyName)
                  ? module.content
                  : null}
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>

        {contactData?.id ? (
          <ContactOrdersSection
            contactId={contactData.id}
            key={contactData.id}
            workspaceId={workspaceId}
          />
        ) : null}
      </TabsContent>
      <TabsContent value="insights">
        {activeConversationId && (
          <InsightsPanel
            conversationId={activeConversationId}
            key={activeConversationId}
            workspaceId={workspaceId}
          />
        )}
      </TabsContent>
      <TabsContent value="createOrder">
        {contactData?.id && activeConversationId ? (
          <CreateInboxOrderForm
            contactId={contactData.id}
            conversationId={activeConversationId}
            defaultName={contactDisplayName(contactData) ?? ""}
            defaultPhone={contactData.phoneNumber ?? ""}
            key={`${activeConversationId}:${contactData.id}`}
            onCreated={() => setPanelTab("info")}
            workspaceId={workspaceId}
          />
        ) : null}
      </TabsContent>
    </Tabs>
  )
}

/**
 * The Tags editor. It reads the contact's tags from a query of its own that
 * exists only while this section is open: a `contactTagsChanged` event
 * refetches it then. The editor sends only its own additions and removals,
 * so a stale list can never drop another agent's tags.
 */
function ContactTagsSection({
  workspaceId,
  contact,
}: {
  workspaceId: string
  contact: GetContactResponse
}) {
  const queryOptions = contactTagsQueryOptions({
    workspaceId,
    contactId: contact.id,
  })
  const { data, isError, isFetching, isPending, refetch } =
    useQuery(queryOptions)

  // The error state only when there is nothing to show: a failed background
  // refetch keeps the editor on the last known server state.
  if (data === undefined) {
    return (
      <SectionQueryState
        isError={isError}
        isFetching={isFetching}
        isPending={isPending}
        onRetry={() => refetch()}
      />
    )
  }

  return (
    <UpdateContactTagField
      contact={contact}
      tags={data.data}
      workspaceId={workspaceId}
    />
  )
}

function ContactNotesSection({
  workspaceId,
  contactId,
}: {
  workspaceId: string
  contactId: string
}) {
  const queryClient = useQueryClient()
  const queryOptions =
    orpc.contactNotesAPI.listContactNotesAuthenticatedAPI.queryOptions({
      input: { workspaceId, contactId },
    })
  const { data, isError, isFetching, isPending, refetch } =
    useQuery(queryOptions)

  if (isPending || isError) {
    return (
      <SectionQueryState
        isError={isError}
        isFetching={isFetching}
        isPending={isPending}
        onRetry={() => refetch()}
      />
    )
  }

  return (
    <ContactNotesManage
      contactNotes={data?.data ?? []}
      onNotesChange={(notes) => {
        queryClient.setQueryData(queryOptions.queryKey, { data: notes })
      }}
    />
  )
}

function ContactSequencesSection({
  workspaceId,
  contactId,
  contact,
}: {
  workspaceId: string
  contactId: string
  contact: GetContactResponse
}) {
  const queryClient = useQueryClient()
  const queryOptions =
    orpc.contactSequencesAPI.listContactSequencesAuthenticatedAPI.queryOptions({
      input: { workspaceId, contactId },
    })
  const { data, isError, isFetching, isPending, refetch } =
    useQuery(queryOptions)
  const sequences: ContactSequence[] = useMemo(
    () =>
      (data?.data ?? []).map((sequence) => ({
        sequence: {
          id: sequence.sequenceId,
          name: sequence.sequenceName,
        },
      })),
    [data?.data],
  )

  if (isPending || isError) {
    return (
      <SectionQueryState
        isError={isError}
        isFetching={isFetching}
        isPending={isPending}
        onRetry={() => refetch()}
      />
    )
  }

  return (
    <UpdateContactSequenceField
      contact={contact}
      onSuccess={(updatedSequences: ContactSequence[]) => {
        queryClient.setQueryData(queryOptions.queryKey, {
          data: updatedSequences.map((sequence) => ({
            sequenceId: sequence.sequence.id,
            sequenceName: sequence.sequence.name,
          })),
        })
      }}
      sequences={sequences}
    />
  )
}

function ContactCouponsSection({
  workspaceId,
  contactId,
}: {
  workspaceId: string
  contactId: string
}) {
  const t = useTranslations()
  const queryOptions = orpc.couponsAPI.listContactCouponsAPI.queryOptions({
    input: { workspaceId, contactId },
  })
  const {
    data: coupons = [],
    isError,
    isFetching,
    isPending,
    refetch,
  } = useQuery(queryOptions)

  if (isPending || isError) {
    return (
      <SectionQueryState
        isError={isError}
        isFetching={isFetching}
        isPending={isPending}
        onRetry={() => refetch()}
      />
    )
  }

  return (
    <div className="grid gap-2 px-2 text-sm">
      {coupons.length > 0 ? (
        coupons.map((coupon) => (
          <div className="rounded-md border p-2" key={coupon.id}>
            <div className="font-medium">{coupon.topicName}</div>
            <div className="font-mono">{coupon.code}</div>
            <div className="text-muted-foreground">
              {coupon.usedAt
                ? t("coupons.usageStatuses.used")
                : t("coupons.usageStatuses.notUsed")}
            </div>
          </div>
        ))
      ) : (
        <div className="text-muted-foreground">
          {t("coupons.messages.empty")}
        </div>
      )}
    </div>
  )
}

function ContactAppointmentsSection({
  workspaceId,
  contactId,
  conversationId,
}: {
  workspaceId: string
  contactId: string
  conversationId: string | null
}) {
  const t = useTranslations()
  const [isCreating, setIsCreating] = useState(false)
  const queryOptions =
    orpc.appointmentsAPI.listContactAppointmentsAPI.queryOptions({
      input: { workspaceId, contactId },
    })
  const {
    data: appointments = [],
    isError,
    isFetching,
    isPending,
    refetch,
  } = useQuery(queryOptions)

  if (isPending || isError) {
    return (
      <SectionQueryState
        isError={isError}
        isFetching={isFetching}
        isPending={isPending}
        onRetry={() => refetch()}
      />
    )
  }

  return (
    <div className="grid gap-3 text-sm">
      <ContactAppointmentsList appointments={appointments} />
      <Button
        className="justify-self-start"
        onClick={() => setIsCreating(true)}
        size="sm"
        type="button"
        variant="outline"
      >
        <PlusIcon className="size-4" />
        {t("appointments.actions.create")}
      </Button>
      <CreateContactAppointmentDialog
        contactId={contactId}
        conversationId={conversationId}
        onOpenChange={setIsCreating}
        open={isCreating}
        workspaceId={workspaceId}
      />
    </div>
  )
}
