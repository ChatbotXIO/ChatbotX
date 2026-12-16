"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { PlusIcon, Trash2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { MediaLibraryTrigger } from "@/features/media-library/components/media-library-trigger"
import { fromLibraryFile } from "@/features/social-posts/lib/composer-state"
import { TOUCH_HEIGHT } from "@/features/social-posts/lib/segment-styles"
import { VIDEO_SCENE_LIMITS, type VideoScene } from "../lib/video-scenes"
import { NeedsInputNote } from "./needs-input-note"

/**
 * The scenes of a slideshow video: each a sentence and an image (the seller's
 * own, else the AI draws one when the video is made). The list stays within
 * 3 up to `maxScenes` scenes. Nothing is sent from here; the screen that owns it does.
 * `canSpeak` is whether a voice AI is connected: without one the voice switch
 * is off and an amber strip says the video will have no sound.
 */
export const VideoScenesEditor = ({
  canSpeak,
  disabled,
  maxScenes,
  onChange,
  onVoiceChange,
  scenes,
  voice,
  workspaceId,
}: {
  canSpeak: boolean
  disabled: boolean
  /** The server's most scenes (`getStatus` `limits.maxScenes`). */
  maxScenes: number
  onChange: (scenes: VideoScene[]) => void
  onVoiceChange: (voice: boolean) => void
  scenes: readonly VideoScene[]
  voice: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const [editing, setEditing] = useState<number | null>(null)
  const change = (index: number, scene: VideoScene) =>
    onChange(scenes.map((item, at) => (at === index ? scene : item)))
  return (
    <div className="space-y-2">
      <h3 className="font-semibold text-muted-foreground text-xs uppercase tracking-wider">
        {t("socialPostsAi.video.scenesTitle", { count: scenes.length })}
      </h3>
      <ul className="space-y-2">
        {scenes.map((scene, index) => (
          <li
            className="flex items-center gap-2.5 rounded-xl bg-primary/10 p-2.5"
            // A scene has no id of its own: its place in the list is its identity.
            // biome-ignore lint/suspicious/noArrayIndexKey: scenes are edited in place
            key={index}
          >
            <div className="size-16 shrink-0 overflow-hidden rounded-lg bg-primary/20">
              {scene.file ? (
                // biome-ignore lint/performance/noImgElement: a seller's own file at an arbitrary address
                <img
                  alt=""
                  className="size-full object-cover"
                  height={64}
                  src={scene.file.url}
                  width={64}
                />
              ) : null}
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              {editing === index ? (
                <Textarea
                  aria-label={t("socialPostsAi.video.sceneText", {
                    number: index + 1,
                  })}
                  autoFocus
                  className="min-h-8 pointer-coarse:min-h-11 text-sm"
                  disabled={disabled}
                  maxLength={VIDEO_SCENE_LIMITS.maxChars}
                  onBlur={() => setEditing(null)}
                  onChange={(event) =>
                    change(index, { ...scene, text: event.target.value })
                  }
                  value={scene.text}
                />
              ) : (
                <p className="font-semibold text-sm leading-snug">
                  {scene.text}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-x-1 text-muted-foreground text-xs">
                <span>
                  {scene.file
                    ? t("socialPostsAi.video.imageOwn")
                    : t("socialPostsAi.video.imageAi")}
                </span>
                <Button
                  className={cn("font-semibold text-xs", TOUCH_HEIGHT)}
                  disabled={disabled}
                  onClick={() => setEditing(index)}
                  size="sm"
                  type="button"
                  variant="link"
                >
                  {t("socialPostsAi.video.editText")}
                </Button>
                <MediaLibraryTrigger
                  fileType="image"
                  onSelect={(file) =>
                    change(index, { ...scene, file: fromLibraryFile(file) })
                  }
                  workspaceId={workspaceId}
                >
                  <Button
                    className={cn("font-semibold text-xs", TOUCH_HEIGHT)}
                    disabled={disabled}
                    size="sm"
                    type="button"
                    variant="link"
                  >
                    {t("socialPostsAi.video.changeImage")}
                  </Button>
                </MediaLibraryTrigger>
              </div>
            </div>
            <Button
              aria-label={t("socialPostsAi.video.removeScene", {
                number: index + 1,
              })}
              className="pointer-coarse:size-11 shrink-0"
              disabled={disabled || scenes.length <= VIDEO_SCENE_LIMITS.min}
              onClick={() => onChange(scenes.filter((_, at) => at !== index))}
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <Trash2Icon aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
      {scenes.length < maxScenes ? (
        <Button
          className="min-h-8 pointer-coarse:min-h-11 rounded-xl border-muted-foreground/60 bg-card text-[13px]"
          disabled={disabled}
          onClick={() => {
            onChange([...scenes, { file: null, text: "" }])
            setEditing(scenes.length)
          }}
          type="button"
          variant="dashed"
        >
          <PlusIcon aria-hidden />
          {t("socialPostsAi.video.addScene")}
        </Button>
      ) : null}
      <div className="flex items-center justify-between gap-3 rounded-xl border bg-card px-3.5 py-3">
        <div>
          <p className="font-semibold text-sm">
            {t("socialPostsAi.video.voice")}
          </p>
          <p className="text-muted-foreground text-xs">
            {t("socialPostsAi.video.voiceHint")}
          </p>
        </div>
        <Switch
          aria-label={t("socialPostsAi.video.voice")}
          checked={canSpeak && voice}
          disabled={disabled || !canSpeak}
          onCheckedChange={onVoiceChange}
        />
      </div>
      {canSpeak ? null : (
        <NeedsInputNote>{t("socialPostsAi.video.noVoiceAi")}</NeedsInputNote>
      )}
    </div>
  )
}
