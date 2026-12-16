"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { withAiDisclosureDefault } from "@chatbotx.io/utils/post-publishing"
import { AlertTriangleIcon, XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { type ReactNode, useState } from "react"
import { CharacterCounter } from "@/components/character-counter"
import { ProviderAvatar } from "@/features/social-accounts/components/provider-avatar"
import {
  useContentTypeLabels,
  useIssueMessages,
} from "../hooks/use-composer-labels"
import {
  type ComposerContentTypeRule,
  type ComposerIssue,
  type ComposerOptions,
  type ComposerPreviewItem,
  type ComposerTarget,
  maxMediaOf,
  PROVIDER_LABELS,
} from "../lib/composer-state"
import { COVER_OPTION_KEYS, coverOptionsOf } from "../lib/video-cover"
import { type ComposerPartsRule, PartsEditor } from "./parts-editor"
import { TargetMediaOverride } from "./target-media-override"
import { TargetScheduleField } from "./target-schedule-field"
import { TikTokTargetOptions } from "./tiktok-target-options"

/** What the card shows about the destination it publishes to. */
export type TargetDestination = {
  avatar: string | null
  name: string
  provider: SocialProvider
  /** The TikTok publishing login; `null` for the inbox networks. */
  socialAccountId: string | null
  /** Instagram only: connected through a Facebook Page. */
  viaFacebook: boolean
}

type OptionField = ComposerContentTypeRule["optionFields"][number]

/**
 * One setting generated from a registry field descriptor. The network and
 * content type decide which fields exist; this renderer knows none of them.
 * A `select` offers the descriptor's `choices`.
 */
const OptionControl = ({
  disabled,
  field,
  onChange,
  value,
}: {
  disabled: boolean
  field: OptionField
  onChange: (value: ComposerOptions[string]) => void
  value: ComposerOptions[string] | undefined
}) => {
  const t = useTranslations()
  const label = t(field.labelKey)

  if (field.control === "switch") {
    return (
      // biome-ignore lint/a11y/noLabelWithoutControl: the Switch renders the control
      <label className="flex items-center gap-2 text-sm">
        <Switch
          checked={value === true}
          disabled={disabled}
          onCheckedChange={onChange}
        />
        {label}
      </label>
    )
  }
  if (field.control === "select" && field.choices) {
    const selected = typeof value === "string" ? value : null
    return (
      <Select
        disabled={disabled}
        onValueChange={(next) => typeof next === "string" && onChange(next)}
        value={selected}
      >
        <SelectTrigger aria-label={label} className="w-full">
          <SelectValue placeholder={label}>
            {field.choices.find((choice) => choice.value === selected)
              ? t(
                  field.choices.find((choice) => choice.value === selected)
                    ?.labelKey ?? "",
                )
              : undefined}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {field.choices.map((choice) => (
            <SelectItem key={choice.value} value={choice.value}>
              {t(choice.labelKey)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  }
  if (field.control === "number") {
    return (
      <Input
        aria-label={label}
        disabled={disabled}
        inputMode="numeric"
        min={0}
        onChange={(event) => {
          const parsed = Number.parseInt(event.target.value, 10)
          onChange(Number.isNaN(parsed) ? 0 : parsed)
        }}
        placeholder={label}
        type="number"
        value={typeof value === "number" ? value : 0}
      />
    )
  }
  return (
    <Input
      aria-label={label}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      placeholder={label}
      value={typeof value === "string" ? value : ""}
    />
  )
}

export const TargetCard = ({
  aiFix,
  ownAi,
  coverPicker,
  hasAiMedia = false,
  destination,
  disabled,
  hasLink,
  issues,
  onChange,
  onRemove,
  partsRule,
  preview,
  renderFirstCommentHint,
  rules,
  target,
  timezone,
  workspaceId,
}: {
  /** Fixes next to this destination's problems (AI). */
  aiFix?: ReactNode
  /** The AI tools of a page's own content (shown once it is customised): for its text, and for its files. */
  ownAi?: { media: ReactNode; text: ReactNode }
  /** The cover picker for this destination's own video; shown under its own files. */
  coverPicker?: ReactNode
  destination: TargetDestination
  disabled: boolean
  /** A file this destination publishes was made by AI: the rules' AI-disclosure setting is then on by default. */
  hasAiMedia?: boolean
  /** The post has a valid shared link. */
  hasLink: boolean
  issues: ComposerIssue[]
  onChange: (changes: Partial<ComposerTarget>) => void
  onRemove: () => void
  /** Follow-up parts the network offers; `null` hides the editor. */
  partsRule: ComposerPartsRule | null
  preview: ComposerPreviewItem | undefined
  /** A suggestion for the first comment, built once the seller opens the field; `isEmpty` is whether the field is still empty. */
  renderFirstCommentHint?: (isEmpty: boolean) => ReactNode
  /** The content types this destination's network offers. */
  rules: ComposerContentTypeRule[]
  target: ComposerTarget
  /** The workspace's time zone, which the destination's own time is read in. */
  timezone: string
  workspaceId: string
}) => {
  const t = useTranslations()
  const [commentOpened, setCommentOpened] = useState(false)
  const issueMessages = useIssueMessages()
  const contentTypeLabels = useContentTypeLabels()
  const effectiveType = target.contentType ?? preview?.contentType ?? null
  const optionFields = (
    rules.find((rule) => rule.contentType === effectiveType)?.optionFields ?? []
  )
    .slice()
    .sort((a, b) => a.order - b.order)
  const effectiveRule = rules.find((rule) => rule.contentType === effectiveType)
  // A type with a text but no link field puts the link at the end of the caption.
  const linkInCaption =
    hasLink &&
    effectiveRule !== undefined &&
    !effectiveRule.supportsLink &&
    effectiveRule.text.maxLength !== 0

  return (
    <li
      className={cn(
        "space-y-3 rounded-xl border bg-card p-3",
        issues.length > 0 && "border-destructive/50",
      )}
    >
      <div className="flex items-center gap-2">
        <ProviderAvatar
          avatar={destination.avatar}
          className="size-7"
          provider={destination.provider}
        />
        <p className="min-w-0 flex-1 truncate font-medium text-sm">
          {PROVIDER_LABELS[destination.provider]} · {destination.name}
          {destination.viaFacebook ? (
            <span className="ms-2 rounded bg-muted px-1.5 py-0.5 font-normal text-muted-foreground text-xs">
              {t("composer.viaFacebook")}
            </span>
          ) : null}
        </p>
        {preview?.maxCharacters != null && !target.customised ? (
          <span className="text-muted-foreground text-xs tabular-nums">
            {preview.charactersUsed}/{preview.maxCharacters}
          </span>
        ) : null}
        <Button
          aria-label={t("composer.removeDestination")}
          disabled={disabled}
          onClick={onRemove}
          size="icon"
          type="button"
          variant="ghost"
        >
          <XIcon />
        </Button>
      </div>

      {destination.provider === "tiktok" && destination.socialAccountId ? (
        <TikTokTargetOptions
          destinationId={target.destinationId}
          disabled={disabled}
          onChange={(options) => onChange({ options })}
          options={withAiDisclosureDefault(
            effectiveRule?.aiDisclosureOption,
            { ...preview?.options, ...target.options },
            hasAiMedia,
          )}
          privacyField={optionFields.find(
            (field) => field.key === "privacyLevel",
          )}
          rawOptions={target.options}
          workspaceId={workspaceId}
        />
      ) : null}

      {/* biome-ignore lint/a11y/noLabelWithoutControl: the Switch renders the control */}
      <label className="flex items-center gap-2 text-sm">
        <Switch
          checked={target.customised}
          disabled={disabled}
          onCheckedChange={(customised) =>
            onChange({
              contentType: customised ? effectiveType : null,
              customised,
              // The channel's own files go with the customisation.
              media: customised ? target.media : null,
              // TikTok's settings are always shown; the other networks' are
              // hidden with the customisation, so they are dropped with it.
              options:
                customised || destination.provider === "tiktok"
                  ? target.options
                  : coverOptionsOf(target.options),
            })
          }
        />
        {t("composer.customise")}
        {target.customised ? null : (
          <span className="text-muted-foreground">
            · {t("composer.usesSharedContent")}
          </span>
        )}
      </label>

      {target.customised ? (
        <div className="space-y-3">
          <div className="space-y-1">
            <Textarea
              aria-label={t("composer.channelText")}
              disabled={disabled}
              onChange={(event) => onChange({ text: event.target.value })}
              placeholder={t("composer.channelTextPlaceholder")}
              rows={4}
              value={target.text}
            />
            {ownAi?.text}
            {preview?.maxCharacters == null ? null : (
              <div className="flex justify-end">
                <CharacterCounter
                  max={preview.maxCharacters}
                  value={target.text || preview.text}
                />
              </div>
            )}
          </div>
          {rules.length > 1 && effectiveType ? (
            <div className="space-y-1">
              <p className="text-muted-foreground text-xs">
                {t("composer.contentType")}
              </p>
              <Select
                disabled={disabled}
                onValueChange={(value) => {
                  const next = rules.find((rule) => rule.contentType === value)
                  onChange({
                    contentType: next?.contentType ?? null,
                    options: {},
                  })
                }}
                value={effectiveType}
              >
                <SelectTrigger
                  aria-label={t("composer.contentType")}
                  className="w-full"
                >
                  <SelectValue>{contentTypeLabels[effectiveType]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {rules.map((rule) => (
                    <SelectItem key={rule.contentType} value={rule.contentType}>
                      {contentTypeLabels[rule.contentType]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <TargetMediaOverride
            disabled={disabled}
            maxMedia={maxMediaOf(rules, target.contentType)}
            media={target.media}
            onChange={(media) => onChange({ media })}
            workspaceId={workspaceId}
          />
          {ownAi?.media}
          {coverPicker}
          {optionFields
            .filter(
              (field) =>
                destination.provider !== "tiktok" &&
                !COVER_OPTION_KEYS.has(field.key),
            )
            .map((field) => (
              <OptionControl
                disabled={disabled}
                field={field}
                key={field.key}
                onChange={(value) =>
                  onChange({
                    options: { ...target.options, [field.key]: value },
                  })
                }
                value={target.options[field.key] ?? preview?.options[field.key]}
              />
            ))}
        </div>
      ) : null}

      <TargetScheduleField
        disabled={disabled}
        onChange={(scheduledAt) => onChange({ scheduledAt })}
        timezone={timezone}
        value={target.scheduledAt}
      />

      {partsRule ? (
        <PartsEditor
          disabled={disabled}
          firstComment={target.firstComment}
          firstCommentHint={
            commentOpened
              ? renderFirstCommentHint?.(target.firstComment === "")
              : null
          }
          issues={issues}
          onChange={onChange}
          onFirstCommentOpen={() => {
            // Only an empty, editable field gets a suggestion.
            if (target.firstComment === "" && !disabled) {
              setCommentOpened(true)
            }
          }}
          parts={target.parts}
          provider={destination.provider}
          rule={partsRule}
        />
      ) : null}

      {linkInCaption ? (
        <p className="text-muted-foreground text-xs">
          {t("composer.linkInCaption")}
        </p>
      ) : null}

      {issues.filter((issue) => issue.partIndex === undefined).length > 0 ? (
        <ul className="space-y-1">
          {issues
            .filter((issue) => issue.partIndex === undefined)
            .map((issue) => (
              <li
                className="flex items-start gap-2 text-destructive text-sm"
                key={`${issue.code}-${issue.field}`}
              >
                <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
                {issueMessages[issue.code]}
              </li>
            ))}
        </ul>
      ) : null}
      {aiFix}
    </li>
  )
}
