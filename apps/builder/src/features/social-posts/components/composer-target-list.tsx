"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import type { PostReviewIssue } from "@chatbotx.io/utils/post-review"
import { useTranslations } from "next-intl"
import type { ComposerMediaActions } from "@/features/social-posts-ai/components/composer-media-maker"
import { FirstCommentSuggestion } from "@/features/social-posts-ai/components/first-comment-suggestion"
import { TargetAiFix } from "@/features/social-posts-ai/components/target-ai-fix"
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
 * and the first-comment suggestion. The AI parts appear only when `canWrite`
 * (a writing AI is connected, known once by the composer).
 */
export const ComposerTargetList = ({
  canWrite,
  destinations,
  edit,
  issues,
  items,
  language,
  linkIsValid,
  locked,
  media,
  networks,
  productImages,
  review,
  state,
  timezone,
  workspaceId,
}: {
  canWrite: boolean
  destinations: ReadonlyMap<string, TargetDestination>
  edit: (change: (current: ComposerState) => ComposerState) => void
  issues: readonly ComposerIssue[]
  items: readonly ComposerPreviewItem[]
  /** The language the post is written in; `null`: the page's. */
  language: string | null
  linkIsValid: boolean
  locked: boolean
  /** Make a picture or a video with AI (the same job for every card). */
  media?: ComposerMediaActions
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
        return (
          <TargetCard
            aiFix={
              <TargetAiFix
                canWrite={canWrite}
                currentMedia={state.media}
                destinationId={target.destinationId}
                destinationName={destination.name}
                disabled={locked}
                language={language}
                media={media}
                onChange={(changes) => change(target.destinationId, changes)}
                onUseMedia={(media) =>
                  edit((current) => ({ ...current, media }))
                }
                ownMedia={target.media}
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
                  typeOf={() =>
                    target.contentType ??
                    items.find(
                      (item) => item.destinationId === target.destinationId,
                    )?.contentType
                  }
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
            partsRule={network?.parts ?? null}
            preview={items.find(
              (item) => item.destinationId === target.destinationId,
            )}
            renderFirstCommentHint={
              canWrite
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
            target={target}
            timezone={timezone}
            workspaceId={workspaceId}
          />
        )
      })}
    </ul>
  )
}
