"use client"

import { useQuery } from "@tanstack/react-query"
import { useFormatter, useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { PostTopicBadges } from "@/features/channel-posts/components/post-topic-picker"
import {
  useWorkspaceMembers,
  workspaceMemberLabel,
} from "@/features/users/provider/user-hook"
import { orpc } from "@/lib/orpc/query"
import { useContentTypeLabels } from "../hooks/use-composer-labels"
import { MIN_SCHEDULE_LEAD_MS } from "../lib/calendar-items"
import type {
  ComposerContentTypeRule,
  ComposerPost,
} from "../lib/composer-state"
import { COVER_OPTION_KEYS } from "../lib/video-cover"

type PostTarget = ComposerPost["targets"][number]
type OptionField = ComposerContentTypeRule["optionFields"][number]
type Row = { key: string; label: string; value: ReactNode }

const Rows = ({ rows }: { rows: Row[] }) => (
  <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[11rem_minmax(0,1fr)]">
    {rows.map((row) => (
      <div className="contents" key={row.key}>
        <dt className="text-muted-foreground">{row.label}</dt>
        <dd className="min-w-0 whitespace-pre-line break-words max-sm:mb-1.5">
          {row.value}
        </dd>
      </div>
    ))}
  </dl>
)

/**
 * The settings a post was published with, to read: the shared ones, then each
 * page's own. A setting that was never filled in is left out.
 */
export const PostSettingsSummary = ({
  post,
  workspaceId,
}: {
  post: ComposerPost
  workspaceId: string
}) => {
  const t = useTranslations()
  const format = useFormatter()
  const typeLabels = useContentTypeLabels()
  const members = useWorkspaceMembers(workspaceId, {
    enabled: post.createdById !== null,
  })
  const contentTypes = useQuery(
    orpc.socialPostsAPIs.privateListSocialPostContentTypesAPI.queryOptions({
      input: { workspaceId },
    }),
  )
  const at = (date: Date) =>
    format.dateTime(date, { dateStyle: "short", timeStyle: "short" })
  const author = members.data?.find(
    (member) => member.user?.id === post.createdById,
  )

  const shared: Row[] = [
    ...(author
      ? [
          {
            key: "author",
            label: t("posts.columns.author"),
            value: workspaceMemberLabel(author),
          },
        ]
      : []),
    {
      key: "created",
      label: t("fields.createdAt.label"),
      value: at(post.createdAt),
    },
    ...(post.linkUrl
      ? [{ key: "link", label: t("composer.link"), value: post.linkUrl }]
      : []),
    ...(post.topics.length > 0
      ? [
          {
            key: "topics",
            label: t("posts.columns.topic"),
            value: (
              <span className="flex flex-wrap gap-1.5">
                <PostTopicBadges topics={post.topics} />
              </span>
            ),
          },
        ]
      : []),
  ]

  const optionValue = (
    field: OptionField,
    value: boolean | number | string,
  ): string => {
    if (typeof value === "boolean") {
      return value
        ? t("fields.channelProfile.yes")
        : t("fields.channelProfile.no")
    }
    const choice = field.choices?.find((item) => item.value === value)
    return choice ? t(choice.labelKey) : String(value)
  }

  /** How its time was chosen; when it really went out is on the page's row above. */
  const timeChosen = (target: PostTarget): string => {
    const { scheduledAt } = target
    if (
      !scheduledAt ||
      scheduledAt.getTime() - post.createdAt.getTime() < MIN_SCHEDULE_LEAD_MS
    ) {
      return t("composer.publishNow")
    }
    const due = t("composer.dueOn", { time: at(scheduledAt) })
    return target.scheduleMode === "queue"
      ? `${t("composer.queue.next")} · ${due}`
      : due
  }

  const rowsOf = (target: PostTarget): Row[] => {
    const fields =
      contentTypes.data?.items
        .find((item) => item.provider === target.provider)
        ?.contentTypes.find((rule) => rule.contentType === target.contentType)
        ?.optionFields ?? []
    return [
      {
        key: "type",
        label: t("posts.filters.postType"),
        value: typeLabels[target.contentType],
      },
      {
        key: "time",
        label: t("composer.queue.modeLabel"),
        value: timeChosen(target),
      },
      ...(target.textOverride
        ? [
            {
              key: "text",
              label: t("composer.channelText"),
              value: target.textOverride,
            },
          ]
        : []),
      ...[...fields]
        .sort((a, b) => a.order - b.order)
        .flatMap((field) => {
          const value = target.options[field.key]
          return value === undefined ||
            value === "" ||
            COVER_OPTION_KEYS.has(field.key)
            ? []
            : [
                {
                  key: field.key,
                  label: t(field.labelKey),
                  value: optionValue(field, value),
                },
              ]
        }),
      ...target.parts.map((part) => ({
        key: part.id,
        label:
          part.kind === "firstComment"
            ? t("composer.firstCommentTitle")
            : t("composer.partLabel", { number: part.position }),
        value: part.text,
      })),
    ]
  }

  return (
    <section
      aria-labelledby="post-settings"
      className="space-y-4 rounded-xl border bg-card p-4"
    >
      <h2 className="font-semibold text-sm" id="post-settings">
        {t("composer.settingsTitle")}
      </h2>
      <Rows rows={shared} />
      {post.targets.map((target) => (
        <div className="space-y-2 border-t pt-4" key={target.id}>
          {post.targets.length > 1 ? (
            <p className="font-medium text-sm">{target.destination.name}</p>
          ) : null}
          <Rows rows={rowsOf(target)} />
        </div>
      ))}
    </section>
  )
}
