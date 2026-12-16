"use client"

import {
  type ChannelType,
  CREATABLE_CHANNELS,
} from "@chatbotx.io/database/partials"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useWatch } from "react-hook-form"
import { toast } from "sonner"
import { InboxIcon } from "@/features/inboxes/components/inbox-icon"
import { PlatformHiddenListCard } from "./platform-hidden-list-card"
import { updatePlatformChannelsSchema } from "./schema"
import {
  updatePlatformChannelsAction,
  updateRootPlatformChannelsAction,
} from "./update-platform-channels.action"

type PlatformChannelsSettingsProps = {
  hiddenChannels: ChannelType[]
  /**
   * `"tenant"` (default): white-label owner narrowing what their own users
   * can create, bounded by `platformHiddenChannels`.
   * `"platform"`: the SaaS operator setting the ceiling for every tenant.
   */
  scope?: "tenant" | "platform"
  /**
   * Channels the platform has already hidden — only meaningful in `"tenant"`
   * scope. Rendered as disabled + checked with an explanatory tooltip, since
   * a reseller can narrow what the platform allows but never widen it.
   */
  platformHiddenChannels?: ChannelType[]
  /**
   * Channels to list. Defaults to every creatable channel; the pages pass a
   * list already narrowed by `filterPreviewChannels` so a channel awaiting
   * provider approval is not offered here either — same convention as
   * `visibleChannels` / `offeredChannels`.
   */
  offeredChannels?: ChannelType[]
}

export function PlatformChannelsSettings({
  hiddenChannels,
  scope = "tenant",
  platformHiddenChannels = [],
  offeredChannels = CREATABLE_CHANNELS,
}: PlatformChannelsSettingsProps) {
  const t = useTranslations()
  const router = useRouter()
  const action =
    scope === "platform"
      ? updateRootPlatformChannelsAction
      : updatePlatformChannelsAction
  const platformHiddenSet = new Set(platformHiddenChannels)

  const { form, handleSubmitWithAction } = useHookFormAction(
    action,
    zodResolver(updatePlatformChannelsSchema),
    {
      actionProps: {
        onSuccess: () => {
          toast.success(
            t("messages.updatedSuccess", {
              feature: t("platformChannels.title"),
            }),
          )
          router.refresh()
        },
        onError: ({ error }) => {
          if (error.serverError) {
            toast.error(error.serverError)
          }
        },
      },
      formProps: {
        defaultValues: { hiddenChannels },
      },
    },
  )

  const selectedHidden = useWatch({
    control: form.control,
    name: "hiddenChannels",
  })

  const toggleChannel = (channel: ChannelType, checked: boolean) => {
    // `useWatch` can return `undefined` for the field before RHF applies
    // `defaultValues` on the first render — guard the spread/filter so a
    // click in that window can't throw.
    const current = selectedHidden ?? []
    const next = checked
      ? [...current, channel]
      : current.filter((value) => value !== channel)
    form.setValue("hiddenChannels", next, { shouldDirty: true })
  }

  return (
    <PlatformHiddenListCard
      description={t("platformChannels.description")}
      hiddenByPlatformLabel={t("platformChannels.hiddenByPlatform")}
      hint={t("platformChannels.hint")}
      isSubmitting={form.formState.isSubmitting}
      items={offeredChannels.map((channel) => {
        const forcedByPlatform =
          scope === "tenant" && platformHiddenSet.has(channel)
        return {
          checked: forcedByPlatform || selectedHidden.includes(channel),
          forcedByPlatform,
          id: `hide-channel-${channel}`,
          label: <InboxIcon channel={channel} />,
          onCheckedChange: (checked) => toggleChannel(channel, checked),
        }
      })}
      onSubmit={handleSubmitWithAction}
      title={t("platformChannels.title")}
    />
  )
}
