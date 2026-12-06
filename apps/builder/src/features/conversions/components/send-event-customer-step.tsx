"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { channelTypes } from "@chatbotx.io/utils/channel"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useId } from "react"
import {
  ContactSearchCombobox,
  type ContactSearchResult,
} from "@/features/contacts/components/contact-search-combobox"
import { useWorkspaceId } from "@/hooks/routing"
import type { SendBlock } from "../hooks/use-send-destination"
import { conversionsDestinationPath } from "../lib/destination-path"
import { destinationKindOf } from "../lib/destination-status"
import { destinationKindLabelKey } from "../lib/event-display"
import {
  type CustomerKind,
  customerChangePatch,
  emptyDraft,
  identifierIssues,
  type SendEventDraft,
} from "../lib/send-event"
import { sendRefusalMessageKey } from "../lib/send-refusal"
import { ChoiceChips } from "./choice-chips"
import { useConversionsAccess } from "./conversions-access-provider"
import { DestinationSelect } from "./destination-select"
import { LabeledInput } from "./labeled-input"

type CustomerStepProps = {
  draft: SendEventDraft
  update: (patch: Partial<SendEventDraft>) => void
  /** The destination the dialog was opened from; it cannot be changed. */
  lockedDestinationKey: string | null
  destination: ConversionDestinationItem | null
  destinationKey: string | null
  block: SendBlock | null
  isChecking: boolean
  /** Reads the customer's conversation again after a failed read. */
  onRetry: () => void
}

const blockMessageKey = {
  noConversation: "conversions.send.customer.noConversation",
  loadFailed: "conversions.send.customer.loadFailed",
  noClickId: sendRefusalMessageKey.noClickId,
  channelUnsupported: sendRefusalMessageKey.channelUnsupported,
  otherDestination: "conversions.send.customer.otherDestination",
  notConnected: "conversions.send.customer.notConnected",
} as const satisfies Record<SendBlock, string>

/** Where the event will go, and whether it can: one line that says so before the seller types anything else. */
function DestinationLine({
  destination,
  destinationKey,
  block,
  isChecking,
  onRetry,
}: Pick<
  CustomerStepProps,
  "destination" | "destinationKey" | "block" | "isChecking" | "onRetry"
>) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  if (isChecking) {
    return <Skeleton className="h-12 w-full" />
  }
  if (
    block === "noConversation" ||
    block === "loadFailed" ||
    block === "channelUnsupported" ||
    block === "otherDestination"
  ) {
    return (
      <div className="flex flex-col items-start gap-1.5" role="alert">
        <p className="text-destructive text-sm">{t(blockMessageKey[block])}</p>
        {block === "loadFailed" ? (
          <Button onClick={onRetry} size="sm" type="button" variant="outline">
            {t("actions.retry")}
          </Button>
        ) : null}
      </div>
    )
  }
  if (!(destination && destinationKey)) {
    return null
  }
  const kind = destinationKindOf(destination)
  return (
    <div
      className="flex flex-col gap-1 rounded-lg border p-3 text-sm"
      role={block ? "alert" : "status"}
    >
      <span className="font-medium">
        {t(destinationKindLabelKey[kind])} · {destination.name}
      </span>
      {block ? (
        <>
          <span className="text-destructive">{t(blockMessageKey[block])}</span>
          {block === "notConnected" ? (
            <Button
              className="w-fit"
              nativeButton={false}
              render={
                <Link
                  href={conversionsDestinationPath(
                    workspaceId,
                    destinationKey,
                    {
                      step: "connect",
                    },
                  )}
                />
              }
              size="sm"
              variant="outline"
            >
              {t("actions.connect")}
            </Button>
          ) : null}
        </>
      ) : (
        <span className="text-muted-foreground">
          {t("conversions.send.customer.destinationReady")}
        </span>
      )}
    </div>
  )
}

/** What tells two customers of the same name apart: where they chat, then the phone or email the member may see. */
function CustomerDetail({ contact }: { contact: ContactSearchResult }) {
  const t = useTranslations()
  const channel = channelTypes.safeParse(contact.latestChat?.channel)
  const parts = [
    channel.success && contact.latestChat
      ? `${t(`fields.${channel.data}.label`)} · ${contact.latestChat.inboxName}`
      : null,
    contact.phoneNumber,
    // The email stands in for a missing name already; do not repeat it.
    contact.email === contact.name ? null : contact.email,
  ].filter((part) => part !== null)
  return parts.join(" · ")
}

function ChatCustomer({
  draft,
  update,
}: Pick<CustomerStepProps, "draft" | "update">) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  if (!access.canSearchContacts) {
    return (
      <p
        className="rounded-lg border p-3 text-muted-foreground text-sm"
        role="status"
      >
        {t("conversions.wizard.test.noContactAccess")}
      </p>
    )
  }
  if (draft.contact) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border p-3 text-sm">
        <span className="font-medium">{draft.contact.name}</span>
        <Button
          onClick={() => update(customerChangePatch(null))}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("conversions.wizard.test.changeContact")}
        </Button>
      </div>
    )
  }
  return (
    <ContactSearchCombobox
      onSelect={(picked) =>
        update(customerChangePatch({ id: picked.id, name: picked.name }))
      }
      renderDetail={(contact) => <CustomerDetail contact={contact} />}
      workspaceId={workspaceId}
    />
  )
}

function InStoreCustomer({
  draft,
  update,
  lockedDestinationKey,
}: Pick<CustomerStepProps, "draft" | "update" | "lockedDestinationKey">) {
  const t = useTranslations()
  const access = useConversionsAccess()
  const destinationLabelId = useId()
  const issues = identifierIssues(draft, access.targetCountry)
  return (
    <div className="flex flex-col gap-3">
      {lockedDestinationKey ? null : (
        <div className="flex flex-col gap-1.5">
          <span className="font-medium text-sm" id={destinationLabelId}>
            {t("conversions.send.customer.destination")}
          </span>
          <DestinationSelect
            labelId={destinationLabelId}
            onChange={(destinationKey) => update({ destinationKey })}
            value={draft.destinationKey}
          />
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <LabeledInput
          autoComplete="off"
          error={
            issues.phone
              ? t("conversions.send.customer.phoneInvalid")
              : undefined
          }
          inputMode="tel"
          label={t("conversions.send.customer.phone")}
          onChange={(event) => update({ phone: event.target.value })}
          value={draft.phone}
        />
        <LabeledInput
          autoComplete="off"
          error={
            issues.email
              ? t("conversions.send.customer.emailInvalid")
              : undefined
          }
          inputMode="email"
          label={t("conversions.send.customer.email")}
          onChange={(event) => update({ email: event.target.value })}
          value={draft.email}
        />
      </div>
      <p className="text-muted-foreground text-xs">
        {t("conversions.send.customer.hashed")}
      </p>
    </div>
  )
}

/** Step 1: who the customer is and where the event goes. */
export function SendEventCustomerStep(props: CustomerStepProps) {
  const t = useTranslations()
  const { draft, update, lockedDestinationKey } = props
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <ChoiceChips<CustomerKind>
        label={t("conversions.send.customer.kind")}
        onChange={(kind) =>
          update({
            ...emptyDraft(lockedDestinationKey),
            kind,
            // A search or a phone typed for the other kind is not carried over.
            contact: kind === "chat" ? draft.contact : null,
          })
        }
        options={[
          { value: "chat", label: t("conversions.send.customer.chat") },
          { value: "inStore", label: t("conversions.events.matchedInStore") },
        ]}
        value={draft.kind}
      />
      <p className="text-muted-foreground text-sm">
        {t(
          draft.kind === "chat"
            ? "conversions.send.customer.chatHelp"
            : "conversions.send.customer.inStoreHelp",
        )}
      </p>
      {draft.kind === "chat" ? (
        <ChatCustomer draft={draft} update={update} />
      ) : (
        <InStoreCustomer
          draft={draft}
          lockedDestinationKey={lockedDestinationKey}
          update={update}
        />
      )}
      <DestinationLine
        block={props.block}
        destination={props.destination}
        destinationKey={props.destinationKey}
        isChecking={props.isChecking}
        onRetry={props.onRetry}
      />
    </div>
  )
}
