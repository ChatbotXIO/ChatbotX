"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import { effectivePartsRule } from "@chatbotx.io/utils/post-publishing"
import type { PostReviewIssue } from "@chatbotx.io/utils/post-review"
import { useTranslations } from "next-intl"
import { FirstCommentSuggestion } from "@/features/social-posts-ai/components/first-comment-suggestion"
import { TargetAiFix } from "@/features/social-posts-ai/components/target-ai-fix"
import {
  TargetAiMedia,
  TargetTextAiChips,
} from "@/features/social-posts-ai/components/target-own-ai"
import {
  type ComposerIssue,
  type ComposerMedia,
  type ComposerNetworkRules,
  type ComposerPreviewItem,
  type ComposerState,
  type ComposerTarget,
  issuesOfDestination,
  toggleDestination,
  updateTarget,
} from "../lib/composer-state"
import { TargetCard, type TargetDestination } from "./target-card"
import { VideoCoverPicker } from "./video-cover-picker"

/**
 * One card per selected destination, with the AI fixes next to its problems
 * and the first-comment suggestion. The AI writing parts appear only when
 * `canWrite` (a writing AI is connected, known once by the composer) and
 * `aiText` (the seller did not choose to write the post themselves).
 */
export const ComposerTargetList = ({
  aiText,
  canWrite,
  destinations,
  edit,
  issues,
  items,
  language,
  linkIsValid,
  locked,
  mediaJobs,
  networks,
  productImages,
  review,
  state,
  timezone,
  workspaceId,
}: {
  /** AI writing tools for a page's own words, the first comment and a text that is too long; off when the seller writes the post themselves. */
  aiText: boolean
  canWrite: boolean
  destinations: ReadonlyMap<string, TargetDestination>
  edit: (change: (current: ComposerState) => ComposerState) => void
  issues: readonly ComposerIssue[]
  items: readonly ComposerPreviewItem[]
  /** The language the post is written in; `null`: the page's. */
  language: string | null
  linkIsValid: boolean
  locked: boolean
  /** Where the AI media jobs of a page's own files are kept: the post's key, its saved draft, whether it was ever saved. */
  mediaJobs: { scope: string; unsaved: boolean }
  /** The content-type rules per network. */
  networks: readonly ComposerNetworkRules[]
  /** Images of the product the post is linked to; empty when it is not linked. */
  productImages: readonly ComposerMedia[]
  /** The composer's review (per destination `tooLong` and `mediaRequired`). */
  review: readonly PostReviewIssue[]
  state: ComposerState
  timezone: string
  workspaceId: string
}) => {
  const t = useTranslations()
  // The AI may write here only when one is connected and the seller did not
  // choose to write the post themselves.
  const aiWrites = canWrite && aiText
  if (state.targets.length === 0) {
    return (
      <p className="rounded-xl border border-dashed p-4 text-center text-muted-foreground text-sm">
        {t("composer.noTargets")}
      </p>
    )
  }
  const change = (destinationId: string, changes: Partial<ComposerTarget>) =>
    edit((current) => updateTarget(current, destinationId, changes))
  const textOf = (target: ComposerTarget) =>
    target.customised && target.text.trim() ? target.text : state.text

  return (
    <ul className="space-y-3">
      {state.targets.map((target) => {
        const destination = destinations.get(target.destinationId)
        if (!destination) {
          return null
        }
        const provider: SocialProvider = destination.provider
        const network = networks.find((item) => item.provider === provider)
        const destinationIssues = issuesOfDestination(
          issues,
          target.destinationId,
        )
        const sourceText = textOf(target)
        const contentType =
          target.contentType ??
          items.find((item) => item.destinationId === target.destinationId)
            ?.contentType ??
          null
        return (
          <TargetCard
            aiFix={
              <TargetAiFix
                canWrite={aiWrites}
                currentMedia={state.media}
                destinationId={target.destinationId}
                destinationName={destination.name}
                disabled={locked}
                language={language}
                onChange={(changes) => change(target.destinationId, changes)}
                onUseMedia={(media) =>
                  edit((current) => ({ ...current, media }))
                }
                productImages={productImages}
                provider={provider}
                review={review.filter(
                  (issue) => issue.destinationId === target.destinationId,
                )}
                sourceText={sourceText}
                target={target}
                workspaceId={workspaceId}
              />
            }
            coverPicker={
              target.media?.some((file) => file.kind === "video") ? (
                <VideoCoverPicker
                  destinationId={target.destinationId}
                  disabled={locked}
                  edit={edit}
                  providerOf={() => provider}
                  state={state}
                  typeOf={() => contentType ?? undefined}
                  workspaceId={workspaceId}
                />
              ) : null
            }
            destination={destination}
            disabled={locked}
            hasAiMedia={(target.media ?? state.media).some(
              (file) => file.aiGenerated === true,
            )}
            hasLink={linkIsValid && state.linkUrl.trim() !== ""}
            issues={destinationIssues}
            key={target.destinationId}
            onChange={(changes) => change(target.destinationId, changes)}
            onRemove={() =>
              edit((current) =>
                toggleDestination(current, target.destinationId),
              )
            }
            ownAi={
              target.customised
                ? {
                    media: (
                      <TargetAiMedia
                        destinationId={target.destinationId}
                        disabled={locked}
                        language={language}
                        media={target.media ?? []}
                        onChange={(media) =>
                          change(target.destinationId, { media })
                        }
                        provider={provider}
                        scope={mediaJobs.scope}
                        text={sourceText}
                        unsaved={mediaJobs.unsaved}
                        workspaceId={workspaceId}
                      />
                    ),
                    text: aiText ? (
                      <TargetTextAiChips
                        destinationId={target.destinationId}
                        disabled={locked}
                        language={language}
                        onChange={(text) =>
                          change(target.destinationId, { text })
                        }
                        provider={provider}
                        text={target.text}
                        workspaceId={workspaceId}
                      />
                    ) : null,
                  }
                : undefined
            }
            partsRule={effectivePartsRule(network?.parts ?? null, {
              contentType,
            })}
            preview={items.find(
              (item) => item.destinationId === target.destinationId,
            )}
            renderFirstCommentHint={
              aiWrites
                ? (isEmpty) => (
                    <FirstCommentSuggestion
                      destinationId={target.destinationId}
                      hidden={!isEmpty || locked}
                      language={language}
                      onUse={(firstComment) =>
                        change(target.destinationId, { firstComment })
                      }
                      postText={sourceText}
                      provider={provider}
                      workspaceId={workspaceId}
                    />
                  )
                : undefined
            }
            rules={network?.contentTypes ?? []}
            shared={{ media: state.media, text: state.text }}
            target={target}
            timezone={timezone}
            workspaceId={workspaceId}
          />
        )
      })}
    </ul>
  )
}
