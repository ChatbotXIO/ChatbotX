"use client"

import {
  type ConversationStatus,
  contactFilterFields,
  conversationStatuses,
} from "@chatbotx.io/database/partials"
import { EMAIL_PHONE_FILTER_FIELDS } from "@chatbotx.io/database/queries/contact-filter/permission"
import { MultiSelectField } from "@chatbotx.io/ui/components/form/multi-select-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import {
  FilterIcon,
  HourglassIcon,
  TimerOffIcon,
  UserLockIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useMemo, useState } from "react"
import { useFormContext, useWatch } from "react-hook-form"
import { ContactFilterDialog } from "../contact-filter"
import { IntelligenceFilter } from "../conversation-intelligence/components/intelligence-filter"
import { useConfiguredInboxTypeOptions } from "../inboxes/provider/inbox-hook"
import { useResponseSlaEnabled } from "../response-sla/provider/response-sla-hook"
import { useTimeDisplayFormat } from "../workspaces/provider/workspace-display-settings-provider"
import {
  AssigneeSection,
  OrdersSection,
} from "./components/filters/funnel-sections"
import { InboxSection } from "./components/filters/inbox-section"
import { FollowUpFlagIcon } from "./follow-up-flag-icon"
import type {
  AdvancedConversationFilters,
  InboxUrlFilters,
} from "./lib/conversation-filter-url"

// Channel is picked in the top-level filter above, so the contact filter's own
// "Channel" condition is redundant here; the Inbox condition is scoped to that
// chosen channel ("omnichannel" → all channels).
const EXCLUDED_FILTER_FIELDS = [contactFilterFields.enum.currentChannel]

type ConversationFilterProps = {
  canViewEmailAndPhone?: boolean
  /** Every condition the funnel owns, counted once by the list (the form's fields and the URL's Assignee and Orders): the badge. */
  conditionCount: number
  /** The URL filters: the funnel edits the Inbox, Assignee and Orders ones. */
  filters: InboxUrlFilters
  /** Whether the workspace sells anything; the Orders section exists only then. */
  hasStore: boolean
  onChange: (next: InboxUrlFilters) => void
}

/**
 * The funnel in the header: the general filters. Channel, Status and the
 * contact conditions live in the form; Inbox, Assignee and Orders write the
 * URL. The badge shows the count the list computes from the watched form
 * values and the URL, so it never lags the list's debounce.
 */
export function ConversationFilter({
  canViewEmailAndPhone = true,
  conditionCount,
  filters,
  hasStore,
  onChange,
}: ConversationFilterProps) {
  const t = useTranslations()
  const { datePickerProps } = useTimeDisplayFormat()
  const [open, setOpen] = useState(false)
  const { control } = useFormContext<AdvancedConversationFilters>()
  // Only the two fields the panel itself reads: a keystroke in the search box does not render the funnel.
  const [watchedChannel, watchedTags] = useWatch({
    control,
    name: ["channel", "tags"],
  })

  const inboxOptions = useConfiguredInboxTypeOptions({ enabled: open })

  const hasFilter = conditionCount > 0
  const label = hasFilter
    ? t("inboxFilters.funnel.active", { count: conditionCount })
    : t("posts.filters.title")
  const excludedFilterFields = useMemo(
    () =>
      canViewEmailAndPhone
        ? EXCLUDED_FILTER_FIELDS
        : [...EXCLUDED_FILTER_FIELDS, ...EMAIL_PHONE_FILTER_FIELDS],
    [canViewEmailAndPhone],
  )

  const slaEnabled = useResponseSlaEnabled()
  const slaTagVisible = (tag: ConversationStatus) =>
    slaEnabled || (watchedTags?.includes(tag) ?? false)
  const conversationStatusOptions = [
    // "Unread" and "No admin reply" are the toolbar's Unread and Unreplied;
    // "Archived" is its Tasks > Closed; the assignee is the Assignee section below.
    {
      label: t("condition.fields.followUp"),
      value: conversationStatuses.enum.followUp,
      icon: FollowUpFlagIcon,
    },
    {
      label: t("condition.fields.blocked"),
      value: conversationStatuses.enum.blocked,
      icon: UserLockIcon,
    },
    // SLA filters are offered only while the SLA is on; one already selected
    // stays listed so it can still be deselected.
    {
      label: t("responseSla.breaching"),
      value: conversationStatuses.enum.slaBreaching,
      icon: HourglassIcon,
    },
    {
      label: t("responseSla.breached"),
      value: conversationStatuses.enum.slaBreached,
      icon: TimerOffIcon,
    },
  ].filter(
    (option) =>
      !(
        option.value === conversationStatuses.enum.slaBreaching ||
        option.value === conversationStatuses.enum.slaBreached
      ) || slaTagVisible(option.value),
  )

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <Tooltip disabled={open}>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  aria-label={label}
                  className="relative px-2"
                  size="sm"
                  variant="outline"
                />
              }
            />
          }
        >
          <FilterIcon aria-hidden className={hasFilter ? "text-primary" : ""} />
          {hasFilter && (
            <Badge
              aria-hidden
              className="absolute -end-1.5 -top-1.5 size-4 justify-center rounded-full p-0 text-[10px]"
            >
              {conditionCount}
            </Badge>
          )}
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="end"
        aria-label={t("posts.filters.title")}
        className="w-[min(calc(100vw-2rem),36rem)] overflow-y-auto"
        // The panel never outgrows the room under the icon; it scrolls inside.
        style={{ maxHeight: "calc(var(--available-height) - 0.5rem)" }}
      >
        <div className="flex flex-col gap-4">
          <SelectField
            label={t("fields.channel.label")}
            name="channel"
            options={inboxOptions}
            required
          />

          <InboxSection
            channel={watchedChannel}
            filters={filters}
            onChange={onChange}
          />

          <MultiSelectField
            label={t("fields.status.label")}
            name="tags"
            options={conversationStatusOptions}
            placeholder={`${t("condition.fields.followUp")}, ${t("condition.fields.blocked")}, ... `}
            required
          />

          <AssigneeSection filters={filters} onChange={onChange} />
          <IntelligenceFilter filters={filters} onChange={onChange} />
          {hasStore && <OrdersSection filters={filters} onChange={onChange} />}

          <ContactFilterDialog
            btnTitle={t("fields.contactFilter.moreOptions")}
            excludeFields={excludedFilterFields}
            hourCycle={datePickerProps.hourCycle}
            inboxChannel={watchedChannel}
            onSubmitted={(submitted) => {
              if (submitted.conditions.length > 0) {
                setOpen(false)
              }
            }}
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}
