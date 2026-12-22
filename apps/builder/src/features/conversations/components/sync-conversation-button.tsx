"use client"

import { newestOnDemandInboxes } from "@chatbotx.io/business/contact-profile-rules"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { useQueryClient } from "@tanstack/react-query"
import { RefreshCwIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { refreshContactProfileAction } from "@/features/contacts/actions/refresh-contact-profile.action"
import { useApplyUpdatedContact } from "@/features/contacts/hooks/use-auto-refresh-contact-profile"
import type {
  RefreshContactProfileResult,
  RefreshContactProfileSkippedReason,
} from "@/features/contacts/schema/action"
import { useWorkspaceId } from "@/hooks/routing"
import { orpc } from "@/lib/orpc/query"
import { INBOX_MESSAGES_PER_PAGE } from "../../chat/store/chat-store"
import { useChatStore } from "../../chat/store/chat-store-provider"
import { syncConversationMessagesAction } from "../actions/sync-conversation-messages.action"
import type { ListConversationItemResource } from "../schema/resource"
import { canSyncConversationMessages } from "../utils/contact-inbox"

type SyncConversationButtonProps = {
  conversation: ListConversationItemResource
}

/** What one half of the sync did, in words for the member. */
type SyncOutcome = {
  line: string
  /** A half that could not do its job; the other half's success is still shown. */
  isProblem: boolean
}

type ProfileOutcomeText = {
  messageKey:
    | "actions.syncContactDone"
    | "actions.syncContactUpToDate"
    | "actions.syncContactCoolingDown"
    | "actions.syncContactUnavailable"
    | "actions.syncContactFailed"
  isProblem: boolean
}

/** How each profile refresh result reads: exhaustive over the action's contract. */
const profileOutcomeByStatus = {
  updated: { messageKey: "actions.syncContactDone", isProblem: false },
  unavailable: {
    messageKey: "actions.syncContactUnavailable",
    isProblem: true,
  },
  failed: { messageKey: "actions.syncContactFailed", isProblem: true },
} as const satisfies Record<
  Exclude<RefreshContactProfileResult["status"], "skipped">,
  ProfileOutcomeText
>

const profileOutcomeBySkipReason = {
  profileComplete: {
    messageKey: "actions.syncContactUpToDate",
    isProblem: false,
  },
  coolingDown: {
    messageKey: "actions.syncContactCoolingDown",
    isProblem: false,
  },
  channelNotCapable: {
    messageKey: "actions.syncContactUnavailable",
    isProblem: true,
  },
} as const satisfies Record<
  RefreshContactProfileSkippedReason,
  ProfileOutcomeText
>

/**
 * One click brings the conversation up to date from its channel: reads back the
 * messages a lost webhook dropped (`conversations.syncMessages`, where the
 * channel can) and re-reads the contact's profile (`contacts.refreshProfile`,
 * explicit mode, where the channel can). Each half is offered by a capability
 * table, so the button shows when either exists and says what it does.
 */
export function SyncConversationButton({
  conversation,
}: SyncConversationButtonProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const queryClient = useQueryClient()
  const reloadMessages = useChatStore((state) => state.reloadMessages)
  const applyUpdatedContact = useApplyUpdatedContact()
  // Per conversation, so a member who switches away sees no spinner on the
  // next one, and a second sync can start there while the first still runs.
  const [syncingIds, setSyncingIds] = useState<ReadonlySet<string>>(new Set())

  const canSyncMessages = canSyncConversationMessages(conversation)
  // The newest connected inbox whose channel can look a profile up: the rule
  // the server and the auto refresh share.
  const [profileContactInbox] = newestOnDemandInboxes(
    conversation.contactInboxes,
  )
  if (!(canSyncMessages || profileContactInbox)) {
    return null
  }

  const syncMessages = async (conversationId: string): Promise<SyncOutcome> => {
    try {
      const result = await syncConversationMessagesAction(workspaceId, {
        conversationId,
      })
      if (!result?.data) {
        return {
          // Always a translated line: a server message is one language only and
          // can carry a channel's raw error, which stays in the logs.
          line: t("actions.syncMessagesFailed"),
          isProblem: true,
        }
      }
      const count = result.data.importedMessages
      return {
        line:
          count === 0
            ? t("actions.syncMessagesUpToDate")
            : t("actions.syncMessagesDone", { count }),
        isProblem: false,
      }
    } catch {
      return { line: t("actions.syncMessagesFailed"), isProblem: true }
    } finally {
      // Pages written before a failure are stored too, so the thread and the
      // contact panel are refreshed whatever the outcome. A phone number or
      // email found in the messages may now be saved.
      await queryClient
        .invalidateQueries({
          queryKey: orpc.contactsAPIs.getContactAuthenticatedAPI.key(),
        })
        .then(() =>
          reloadMessages(workspaceId, conversationId, INBOX_MESSAGES_PER_PAGE),
        )
        .catch(() => undefined)
    }
  }

  /** Puts the channel facts a refresh just read into the open contact, then lets the server confirm them. */
  const applyContactInboxFacts = (props: {
    contactId: string
    facts: Extract<
      NonNullable<RefreshContactProfileResult["profileFacts"]>,
      { status: "updated" | "recentlyRefreshed" }
    >
  }) => {
    const { contactId, facts } = props
    const queryKey = orpc.contactsAPIs.getContactAuthenticatedAPI.queryKey({
      input: { workspaceId, contactId },
    })
    queryClient.setQueryData(queryKey, (previous) =>
      previous
        ? {
            ...previous,
            contactInboxProfiles: [
              ...previous.contactInboxProfiles.filter(
                (candidate) =>
                  candidate.contactInboxId !== facts.contactInboxId,
              ),
              {
                contactInboxId: facts.contactInboxId,
                followsBusiness: facts.followsBusiness,
                followerCount: facts.followerCount,
              },
            ],
          }
        : previous,
    )
    queryClient.invalidateQueries({ queryKey })
  }

  const refreshProfile = async (
    contactId: string,
    contactInboxId: string,
  ): Promise<SyncOutcome[]> => {
    try {
      // The inbox offered is the inbox read, so a disconnected one is never tried.
      const result = await refreshContactProfileAction(workspaceId, contactId, {
        mode: "explicit",
        contactInboxId,
      })
      const outcome = result?.data
      if (!outcome) {
        return [{ line: t("actions.syncContactFailed"), isProblem: true }]
      }
      const { profileFacts } = outcome
      // Both carry the values stored now, so both are applied.
      if (
        profileFacts?.status === "updated" ||
        profileFacts?.status === "recentlyRefreshed"
      ) {
        applyContactInboxFacts({ contactId, facts: profileFacts })
      }
      if (outcome.status === "updated") {
        // By contact id, never "the open contact": the member may have
        // switched conversation while this ran.
        applyUpdatedContact({
          contactId,
          contact: outcome.contact,
          contactInboxId,
          language: outcome.language,
        })
      }
      const { messageKey, isProblem } =
        outcome.status === "skipped"
          ? profileOutcomeBySkipReason[outcome.reason]
          : profileOutcomeByStatus[outcome.status]
      return [
        { line: t(messageKey), isProblem },
        // Only a failure is worth a line; a success is the data refreshing.
        ...(profileFacts?.status === "failed"
          ? [{ line: t("actions.syncContactFactsFailed"), isProblem: true }]
          : []),
      ]
    } catch {
      return [{ line: t("actions.syncContactFailed"), isProblem: true }]
    }
  }

  const setSyncing = (conversationId: string, isSyncing: boolean) =>
    setSyncingIds((previous) => {
      const next = new Set(previous)
      if (isSyncing) {
        next.add(conversationId)
      } else {
        next.delete(conversationId)
      }
      return next
    })

  const sync = async () => {
    const { id: conversationId, contactId } = conversation
    setSyncing(conversationId, true)
    const outcomes = (
      await Promise.all([
        canSyncMessages
          ? syncMessages(conversationId).then((outcome) => [outcome])
          : [],
        profileContactInbox
          ? refreshProfile(contactId, profileContactInbox.id)
          : [],
      ])
    ).flat()
    setSyncing(conversationId, false)

    // One toast: a problem first, then what the other halves managed.
    const [first, ...others] = outcomes.toSorted(
      (a, b) => Number(b.isProblem) - Number(a.isProblem),
    )
    if (!first) {
      return
    }
    // Each other half on its own line: run together, two results read as one.
    const options = {
      description:
        others.length > 1 ? (
          <ul className="list-disc ps-4">
            {others.map((outcome) => (
              <li key={outcome.line}>{outcome.line}</li>
            ))}
          </ul>
        ) : (
          others[0]?.line
        ),
    }
    if (!first.isProblem) {
      toast.success(first.line, options)
    } else if (outcomes.every((outcome) => outcome.isProblem)) {
      toast.error(first.line, options)
    } else {
      toast.warning(first.line, options)
    }
  }

  let label = t("actions.syncMessages")
  if (profileContactInbox) {
    label = canSyncMessages
      ? t("actions.syncMessagesAndContact")
      : t("actions.syncContact")
  }
  const isSyncing = syncingIds.has(conversation.id)

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={label}
            className="shrink-0"
            disabled={isSyncing}
            onClick={sync}
            size="icon"
            type="button"
            variant="ghost"
          >
            <RefreshCwIcon
              aria-hidden
              className={isSyncing ? "animate-spin" : undefined}
            />
          </Button>
        }
      />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
