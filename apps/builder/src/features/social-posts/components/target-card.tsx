"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  optionsForContentType,
  withAiDisclosureDefault,
} from "@chatbotx.io/utils/post-publishing"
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
  type ComposerMedia,
  type ComposerOptions,
  type ComposerPreviewItem,
  type ComposerTarget,
  maxMediaOf,
  PROVIDER_LABELS,
} from "../lib/composer-state"
import { COVER_OPTION_KEYS, coverOptionsOf } from "../lib/video-cover"
import { type ComposerPartsRule, PartsEditor } from "./parts-editor"
import { SettingBlock, SettingList, SettingSwitch } from "./setting-row"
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

/** The settings a field rules out while it holds `value`; none while it is off. */
const excludedBy = (
  field: OptionField,
  value: ComposerOptions[string] | undefined,
): string[] =>
  value === undefined || value === field.offValue ? [] : (field.excludes ?? [])

/**
 * One setting generated from a registry field descriptor. The network and
 * content type decide which fields exist; this renderer knows none of them.
 * A `select` offers the descriptor's `choices`; one with an `offValue` is a
 * switch that opens the other choices.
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
  const hint = field.hintKey ? t(field.hintKey) : undefined

  if (field.control === "switch") {
    return (
      <SettingSwitch
        checked={value === true}
        disabled={disabled}
        hint={hint}
        label={label}
        onCheckedChange={onChange}
      />
    )
  }
  if (field.control === "select" && field.choices) {
    const { offValue } = field
    const choices = field.choices.filter((choice) => choice.value !== offValue)
    const current = choices.find((choice) => choice.value === value)
    const select = (
      <Select
        disabled={disabled}
        onValueChange={(next) => typeof next === "string" && onChange(next)}
        value={current?.value ?? null}
      >
        <SelectTrigger
          aria-label={label}
          className="w-full *:data-[slot=select-value]:min-w-0"
        >
          <SelectValue placeholder={label}>
            {current ? (
              <span className="truncate">{t(current.labelKey)}</span>
            ) : undefined}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {choices.map((choice) => (
            <SelectItem key={choice.value} value={choice.value}>
              {t(choice.labelKey)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
    if (offValue !== undefined) {
      return (
        <SettingSwitch
          checked={current !== undefined}
          disabled={disabled}
          hint={hint}
          label={label}
          onCheckedChange={(checked) =>
            onChange(checked ? (choices[0]?.value ?? offValue) : offValue)
          }
        >
          {current ? <div>{select}</div> : null}
        </SettingSwitch>
      )
    }
    return (
      <SettingBlock>
        <p className="font-medium text-sm">{label}</p>
        <div>{select}</div>
      </SettingBlock>
    )
  }
  const isNumber = field.control === "number"
  return (
    <SettingBlock>
      <p className="font-medium text-sm">{label}</p>
      <Input
        aria-label={label}
        disabled={disabled}
        onChange={(event) => {
          if (!isNumber) {
            onChange(event.target.value)
            return
          }
          const parsed = Number.parseInt(event.target.value, 10)
          onChange(Number.isNaN(parsed) ? 0 : parsed)
        }}
        {...(isNumber
          ? {
              inputMode: "numeric" as const,
              min: 0,
              type: "number",
              value: typeof value === "number" ? value : 0,
            }
          : { value: typeof value === "string" ? value : "" })}
      />
    </SettingBlock>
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
  shared,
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
  /** The post's shared content: customising starts from a copy of it. */
  shared: { media: readonly ComposerMedia[]; text: string }
  target: ComposerTarget
  /** The workspace's time zone, which the destination's own time is read in. */
  timezone: string
  workspaceId: string
}) => {
  const t = useTranslations()
  const [commentOpened, setCommentOpened] = useState(false)
  // Going back to the shared content drops the channel's own words and files: asked first.
  const [confirmingShared, setConfirmingShared] = useState(false)
  const issueMessages = useIssueMessages()
  const contentTypeLabels = useContentTypeLabels()
  const effectiveType = target.contentType ?? preview?.contentType ?? null
  const effectiveRule = rules.find((rule) => rule.contentType === effectiveType)
  const optionFields = (effectiveRule?.optionFields ?? []).toSorted(
    (a, b) => a.order - b.order,
  )
  const optionValue = (field: OptionField) =>
    target.options[field.key] ?? preview?.options[field.key]
  const excludedKeys = new Set(
    optionFields.flatMap((field) => excludedBy(field, optionValue(field))),
  )
  // TikTok's settings have their own card, and the cover its own picker.
  const visibleFields = optionFields.filter(
    (field) =>
      destination.provider !== "tiktok" &&
      !COVER_OPTION_KEYS.has(field.key) &&
      !excludedKeys.has(field.key) &&
      // Still shown when on, so it can be turned off after the account was
      // reconnected another way.
      (!field.viaFacebookOnly ||
        destination.viaFacebook ||
        target.options[field.key] === true),
  )
  const changeOption = (field: OptionField, value: ComposerOptions[string]) => {
    const dropped = excludedBy(field, value)
    const kept = Object.entries(target.options).filter(
      ([key]) => !dropped.includes(key),
    )
    onChange({ options: { ...Object.fromEntries(kept), [field.key]: value } })
  }
  // A follow-up part shows its own issues.
  const postIssues = issues.filter((issue) => issue.partIndex === undefined)
  const needsPrivacyLevel =
    destination.provider === "tiktok" && !target.options.privacyLevel
  // A type with a text but no link field puts the link at the end of the caption.
  const linkInCaption =
    hasLink &&
    effectiveRule !== undefined &&
    !effectiveRule.supportsLink &&
    effectiveRule.text.maxLength !== 0

  const returnToShared = () =>
    onChange({
      contentType: null,
      customised: false,
      // The channel's own files go with the customisation.
      media: null,
      // TikTok's settings are always shown; the other networks' are
      // hidden with the customisation, so they are dropped with it.
      options:
        destination.provider === "tiktok"
          ? target.options
          : coverOptionsOf(target.options),
      // Its own words go too: customising again starts from the shared text.
      text: "",
    })

  return (
    <li
      className={cn(
        "space-y-4 rounded-xl border bg-card p-4",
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
          // From any type of the network: while the post holds an image the type
          // is one TikTok does not take, which has no settings to choose.
          privacyField={rules
            .flatMap((rule) => rule.optionFields)
            .find((field) => field.key === "privacyLevel")}
          rawOptions={target.options}
          workspaceId={workspaceId}
        />
      ) : null}

      <SettingList>
        <SettingSwitch
          checked={target.customised}
          disabled={disabled}
          hint={target.customised ? undefined : t("composer.usesSharedContent")}
          label={t("composer.customise")}
          onCheckedChange={(customised) => {
            if (customised) {
              onChange({
                contentType: effectiveType,
                customised: true,
                // Starts from a copy of the shared text, never an empty box
                // (a target that is not customised holds no words of its own).
                text: shared.text,
              })
            } else if (
              target.media !== null ||
              (target.text.trim() !== "" && target.text !== shared.text)
            ) {
              setConfirmingShared(true)
            } else {
              returnToShared()
            }
          }}
        >
          {target.customised ? (
            <>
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
                      const next = rules.find(
                        (rule) => rule.contentType === value,
                      )?.contentType
                      if (next) {
                        onChange({
                          contentType: next,
                          options: optionsForContentType(
                            destination.provider,
                            next,
                            target.options,
                          ),
                        })
                      }
                    }}
                    value={effectiveType}
                  >
                    <SelectTrigger
                      aria-label={t("composer.contentType")}
                      className="w-full"
                    >
                      <SelectValue>
                        {contentTypeLabels[effectiveType]}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {rules.map((rule) => (
                        <SelectItem
                          key={rule.contentType}
                          value={rule.contentType}
                        >
                          {contentTypeLabels[rule.contentType]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
            </>
          ) : null}
        </SettingSwitch>
        {target.customised ? (
          <>
            <TargetMediaOverride
              disabled={disabled}
              maxMedia={maxMediaOf(rules, target.contentType)}
              media={target.media}
              onChange={(media) => onChange({ media })}
              sharedMedia={shared.media}
              workspaceId={workspaceId}
            >
              {ownAi?.media}
              {coverPicker}
            </TargetMediaOverride>
            {visibleFields.map((field) => (
              <OptionControl
                disabled={disabled}
                field={field}
                key={field.key}
                onChange={(value) => changeOption(field, value)}
                value={optionValue(field)}
              />
            ))}
          </>
        ) : null}
        <TargetScheduleField
          disabled={disabled}
          onChange={(scheduledAt) => onChange({ scheduledAt })}
          timezone={timezone}
          value={target.scheduledAt}
        />
        {partsRule ? (
          <SettingBlock>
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
          </SettingBlock>
        ) : null}
      </SettingList>

      {linkInCaption ? (
        <p className="text-muted-foreground text-xs">
          {t("composer.linkInCaption")}
        </p>
      ) : null}

      {postIssues.length > 0 ? (
        <ul className="space-y-1">
          {postIssues.map((issue) => (
            <li
              className="flex items-start gap-2 text-destructive text-sm"
              key={`${issue.code}-${issue.field}`}
            >
              <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
              {issue.code === "optionsInvalid" && needsPrivacyLevel
                ? t("composer.tiktokPrivacyPlaceholder")
                : issueMessages[issue.code]}
            </li>
          ))}
        </ul>
      ) : null}
      {aiFix}
      <AlertDialog onOpenChange={setConfirmingShared} open={confirmingShared}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("composer.backToSharedTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("composer.backToSharedBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
            <Button
              onClick={() => {
                setConfirmingShared(false)
                returnToShared()
              }}
              type="button"
            >
              {t("composer.backToSharedConfirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  )
}
