"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import type { SocialProvider } from "@chatbotx.io/utils/social-account"
import { useQuery } from "@tanstack/react-query"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ImagePlusIcon,
  Loader2Icon,
  PlayIcon,
  XIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { type ReactNode, useId, useState } from "react"
import { CharacterCounter } from "@/components/character-counter"
import {
  PostTopicBadges,
  PostTopicPicker,
} from "@/features/channel-posts/components/post-topic-picker"
import { MediaLibraryTrigger } from "@/features/media-library/components/media-library-trigger"
import {
  MediaViewer,
  type ViewedMedia,
} from "@/features/media-library/components/media-viewer"
import { ComposerAiChips } from "@/features/social-posts-ai/components/composer-ai-chips"
import { ComposerEmptyIdeas } from "@/features/social-posts-ai/components/composer-empty-ideas"
import { PostLanguageChips } from "@/features/social-posts-ai/components/post-language-chips"
import { applyRewrite } from "@/features/social-posts-ai/lib/prompt-draft"
import { orpc } from "@/lib/orpc/query"
import { useMediaProcessingSync } from "../hooks/use-media-processing-sync"
import {
  type ComposerState,
  type ComposerTopic,
  fromLibraryFile,
  type LibraryFile,
} from "../lib/composer-state"
import { MediaStatusNotes } from "./media-status-notes"
import { SnippetPicker } from "./snippet-picker"

/** The text, link, files and topics every destination shares. */
export const ContentEditor = ({
  aiFilled,
  aiText = true,
  canWrite,
  destinationProviders,
  disabled,
  language,
  maxCharacters,
  maxMedia,
  mediaActions,
  onAiFilled,
  onChange,
  onLanguageChange,
  signatureEnabled,
  state,
  workspaceId,
}: {
  /** The text is already marked as AI-written (it may hold `[NAME]` gaps). */
  aiFilled: boolean
  /** A writing AI is connected: only then the language chips show. */
  /** AI writing tools (idea cards, Write it better, Change the opening); off when the seller writes the post themselves. */
  aiText?: boolean
  canWrite: boolean
  /** The network of each selected destination, by destination id. */
  destinationProviders: ReadonlyMap<string, SocialProvider>
  disabled: boolean
  /** The language the AI writes the post in; `null`: the page's. */
  language: string | null
  /** The largest file count among the selected content types; `null` = not known. */
  maxMedia: number | null
  /** More ways to add a file, after "Add media" (the AI's image and video buttons). */
  mediaActions?: ReactNode
  /** The smallest text limit among the selected destinations; `null` = none known. */
  maxCharacters: number | null
  /** The idea cards wrote the text: it may hold `[NAME]` gaps to ask about. */
  onAiFilled: (filled: boolean) => void
  onChange: (changes: Partial<ComposerState>) => void
  onLanguageChange: (language: string | null) => void
  /** A signature can be chosen: only when a new post is created. */
  signatureEnabled: boolean
  state: ComposerState
  workspaceId: string
}) => {
  const linkId = useId()
  const t = useTranslations()
  const [viewing, setViewing] = useState<ViewedMedia | null>(null)
  // The picker reports ids only; names come from the cached topic list.
  const topicList = useQuery(
    orpc.channelPostManagementAPIs.privateListPostTopicsAPI.queryOptions({
      input: { workspaceId },
    }),
  )
  const knownTopics = new Map<string, ComposerTopic>(
    (topicList.data?.items ?? []).map((topic) => [topic.id, topic]),
  )
  const selectedTopics = state.topics.map(
    (topic) => knownTopics.get(topic.id) ?? topic,
  )
  const addMedia = (files: LibraryFile[]) => {
    const known = new Set(state.media.map((media) => media.id))
    const added = [
      ...state.media,
      ...files.filter((file) => !known.has(file.id)).map(fromLibraryFile),
    ]
    // The registry's largest file count among the destinations; the server still validates.
    onChange({
      media: maxMedia === null ? added : added.slice(0, maxMedia),
    })
  }
  const moveMedia = (from: number, to: number) => {
    const next = [...state.media]
    const [moved] = next.splice(from, 1)
    if (moved === undefined) {
      return
    }
    next.splice(to, 0, moved)
    onChange({ media: next })
  }
  useMediaProcessingSync({ onChange, state, workspaceId })
  const mediaFull = maxMedia !== null && state.media.length >= maxMedia
  // Text from a snippet or the AI goes after what is written, on its own paragraph.
  const appendText = (text: string) =>
    onChange({
      text: state.text.trim() ? `${state.text.trimEnd()}\n\n${text}` : text,
    })

  return (
    <section aria-labelledby="composer-shared" className="space-y-4">
      <h2 className="font-semibold text-sm" id="composer-shared">
        {t("composer.sharedContent")}
      </h2>
      <div className="space-y-1">
        <Textarea
          aria-label={t("composer.text")}
          disabled={disabled}
          onChange={(event) => {
            if (!event.target.value.trim()) {
              // Cleared: what is typed next is the seller's own.
              onAiFilled(false)
            }
            onChange({ text: event.target.value })
          }}
          placeholder={t("composer.textPlaceholder")}
          rows={6}
          value={state.text}
        />
        {maxCharacters === null ? null : (
          <div className="flex justify-end">
            <CharacterCounter max={maxCharacters} value={state.text} />
          </div>
        )}
      </div>
      {canWrite ? (
        <PostLanguageChips
          destinationId={state.targets[0]?.destinationId}
          disabled={disabled}
          onChange={onLanguageChange}
          value={language}
          workspaceId={workspaceId}
        />
      ) : null}
      {aiText ? (
        <>
          <ComposerEmptyIdeas
            destinationIds={state.targets.map((target) => target.destinationId)}
            disabled={disabled}
            language={language}
            onFill={(variants) => {
              const next = applyRewrite(state, variants, (id) =>
                destinationProviders.get(id),
              )
              onChange({ targets: next.targets, text: next.text })
              onAiFilled(true)
            }}
            text={state.text}
            workspaceId={workspaceId}
          />
          <ComposerAiChips
            aiFilled={aiFilled}
            destinationProviders={destinationProviders}
            disabled={disabled}
            language={language}
            onAiFilled={onAiFilled}
            onChange={onChange}
            state={state}
            workspaceId={workspaceId}
          />
        </>
      ) : null}
      <div className="space-y-1.5">
        <Label htmlFor={linkId}>{t("composer.link")}</Label>
        <Input
          disabled={disabled}
          id={linkId}
          inputMode="url"
          onChange={(event) => onChange({ linkUrl: event.target.value })}
          placeholder={t("composer.linkPlaceholder")}
          value={state.linkUrl}
        />
      </div>
      {state.media.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {state.media.map((media, index) => (
            <li
              className="relative size-20 overflow-hidden rounded-lg border bg-muted"
              key={media.id ?? media.url}
            >
              {media.kind === "video" ? (
                <video
                  className="size-full object-cover"
                  muted
                  preload="metadata"
                  src={media.url}
                />
              ) : (
                // biome-ignore lint/performance/noImgElement: workspace media thumbnail
                <img
                  alt={media.name}
                  className="size-full object-cover"
                  height={80}
                  src={media.url}
                  width={80}
                />
              )}
              <button
                aria-label={`${t("actions.view")}: ${media.name}`}
                className="absolute inset-0 flex items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                onClick={() => setViewing(media)}
                type="button"
              >
                {media.kind === "video" ? (
                  <span className="flex size-7 items-center justify-center rounded-full bg-black/60 text-white">
                    <PlayIcon aria-hidden className="size-3.5 fill-current" />
                  </span>
                ) : null}
              </button>
              {media.status === "processing" ? (
                <span className="absolute inset-0 flex items-center justify-center bg-background/60">
                  <Loader2Icon className="size-5 animate-spin" />
                </span>
              ) : null}
              {media.aiGenerated ? (
                <span className="absolute start-1 top-1 rounded bg-background/90 px-1 font-semibold text-[10px] text-primary shadow">
                  {t("socialPostsAi.media.aiBadge")}
                </span>
              ) : null}
              <div className="absolute inset-x-1 bottom-1 flex justify-between">
                <button
                  aria-label={t("composer.moveMediaEarlier")}
                  className="flex size-5 items-center justify-center rounded-full bg-background/90 shadow outline-none hover:bg-background focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
                  disabled={disabled || index === 0}
                  onClick={() => moveMedia(index, index - 1)}
                  type="button"
                >
                  <ArrowLeftIcon className="size-3" />
                </button>
                <button
                  aria-label={t("composer.moveMediaLater")}
                  className="flex size-5 items-center justify-center rounded-full bg-background/90 shadow outline-none hover:bg-background focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
                  disabled={disabled || index === state.media.length - 1}
                  onClick={() => moveMedia(index, index + 1)}
                  type="button"
                >
                  <ArrowRightIcon className="size-3" />
                </button>
              </div>
              <button
                aria-label={t("composer.removeMedia")}
                className="absolute end-1 top-1 flex size-5 items-center justify-center rounded-full bg-background/90 shadow outline-none hover:bg-background focus-visible:ring-2 focus-visible:ring-ring"
                disabled={disabled}
                onClick={() =>
                  onChange({
                    media: state.media.filter((item) => item !== media),
                  })
                }
                type="button"
              >
                <XIcon className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <MediaViewer file={viewing} onClose={() => setViewing(null)} />
      <MediaStatusNotes
        disabled={disabled}
        media={state.media}
        onChange={(media) => onChange({ media })}
        workspaceId={workspaceId}
      />
      <div className="flex flex-wrap items-center gap-2">
        <MediaLibraryTrigger
          multiple
          onSelect={(file) => addMedia([file])}
          onSelectMultiple={addMedia}
          workspaceId={workspaceId}
        >
          <Button
            disabled={disabled || mediaFull}
            size="sm"
            type="button"
            variant="outline"
          >
            <ImagePlusIcon />
            {t("composer.addMedia")}
          </Button>
        </MediaLibraryTrigger>
        {mediaActions}
      </div>
      {/* Topics sort the post in the list; their own row, so "+" is not read as another file. */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground text-sm">
          {t("posts.detail.topics")}
        </span>
        <PostTopicBadges topics={selectedTopics} />
        <PostTopicPicker
          disabled={disabled}
          onChange={(topicIds) =>
            onChange({
              topics: topicIds.map(
                (id) =>
                  knownTopics.get(id) ??
                  state.topics.find((topic) => topic.id === id) ?? {
                    color: null,
                    id,
                    name: "",
                  },
              ),
            })
          }
          selected={selectedTopics}
          workspaceId={workspaceId}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <SnippetPicker
          disabled={disabled}
          onInsert={appendText}
          onSignatureChange={(signatureId) => onChange({ signatureId })}
          signatureEnabled={signatureEnabled}
          signatureId={state.signatureId}
          workspaceId={workspaceId}
        />
      </div>
    </section>
  )
}
