"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { elevenLabsLanguageCode } from "@chatbotx.io/utils/elevenlabs"
import { ORPCError } from "@orpc/client"
import { useQuery } from "@tanstack/react-query"
import Link from "next/link"
import { useLocale, useTranslations } from "next-intl"
import { useState } from "react"
import { orpc } from "@/lib/orpc/query"
import { usePageProfile } from "../hooks/use-page-profile"
import { elevenLabsIntegrationPath } from "../lib/integrations-path"
import { VoiceOption } from "./voice-option"

const CODE_SEPARATOR = "-"
const VISIBLE_VOICES = 12
const SKELETON_VOICES = ["a", "b", "c", "d", "e", "f"]
/** The list is cached 6 hours on the server, so the browser asks once a session. */
const VOICES_STALE_TIME_MS = 6 * 60 * 60 * 1000
/** The server answers 409 when ElevenLabs rejected the saved key. */
const KEY_REJECTED_STATUS = 409

export type PickedElevenLabsVoice = { name: string; voiceId: string }

/**
 * The voices of the seller's ElevenLabs account, each with a short sample to
 * hear. The voices that read the post's language (the one the seller picked,
 * else the page profile's `language`) are the only ones shown until the seller
 * asks for all; with no known language, or no voice reading it, all are shown.
 */
export const ElevenLabsVoicePicker = ({
  characters,
  destinationId,
  disabled,
  language: postLanguage = null,
  onPick,
  value,
  workspaceId,
}: {
  /** How many characters the video reads, for the cost line (none: no line). */
  characters?: number
  /** The first destination of the post: its page's language picks the voices. */
  destinationId?: string
  disabled: boolean
  /** The post's own language code; `null` or none: the page's. */
  language?: string | null
  onPick: (voice: PickedElevenLabsVoice) => void
  value: string | null
  workspaceId: string
}) => {
  const t = useTranslations("socialPostsAi.video")
  const locale = useLocale()
  const [onlyPageLanguage, setOnlyPageLanguage] = useState(true)
  const [showAll, setShowAll] = useState(false)
  const profile = usePageProfile(workspaceId, destinationId)
  // The list names voices by a language's base code (`pt` for `pt-BR`).
  const language =
    postLanguage?.split(CODE_SEPARATOR)[0] ??
    profile.data?.language ??
    undefined
  const voices = useQuery(
    orpc.elevenlabsAPIs.privateListElevenLabsVoicesAPI.queryOptions({
      // The previews wait for the page's language, so the list loads once.
      enabled: !(destinationId && profile.isPending && !postLanguage),
      input: { language, workspaceId },
      retry: false,
      staleTime: VOICES_STALE_TIME_MS,
    }),
  )
  const all = voices.data?.voices ?? []
  const code = elevenLabsLanguageCode(
    language,
    all.flatMap((voice) => voice.languages),
  )
  const inPageLanguage = code
    ? all.filter((voice) => voice.languages.includes(code))
    : []
  const filtering = onlyPageLanguage && inPageLanguage.length > 0
  const shown = filtering ? inPageLanguage : all
  const visible = showAll ? shown : shown.slice(0, VISIBLE_VOICES)
  const keyRejected =
    voices.error instanceof ORPCError &&
    voices.error.status === KEY_REJECTED_STATUS

  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="font-semibold text-sm">{t("voiceName")}</legend>
      {voices.isPending ? (
        <div className="flex flex-wrap gap-2">
          {SKELETON_VOICES.map((key) => (
            <Skeleton className="h-11 w-28 rounded-full" key={key} />
          ))}
        </div>
      ) : null}
      {voices.isError ? (
        <p
          className="flex flex-wrap items-center gap-2 text-destructive text-sm"
          role="alert"
        >
          {keyRejected ? t("elevenlabsKeyRejected") : t("elevenlabsLoadError")}
          {keyRejected ? (
            <Button
              nativeButton={false}
              render={<Link href={elevenLabsIntegrationPath(workspaceId)} />}
              size="sm"
              variant="outline"
            >
              {t("elevenlabsReconnect")}
            </Button>
          ) : (
            <Button
              onClick={() => voices.refetch()}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("elevenlabsRetry")}
            </Button>
          )}
        </p>
      ) : null}
      {voices.data ? (
        <>
          {code && inPageLanguage.length > 0 ? (
            <Button
              aria-pressed={onlyPageLanguage}
              className="min-h-10"
              onClick={() => setOnlyPageLanguage(!onlyPageLanguage)}
              size="sm"
              type="button"
              variant={onlyPageLanguage ? "default" : "outline"}
            >
              {t("elevenlabsLanguageOnly", {
                language:
                  new Intl.DisplayNames(locale, { type: "language" }).of(
                    code,
                  ) ?? code,
              })}
            </Button>
          ) : null}
          <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
            {visible.map((voice) => (
              <VoiceOption
                disabled={disabled}
                key={voice.voiceId}
                label={voice.name}
                onPick={() =>
                  onPick({ name: voice.name, voiceId: voice.voiceId })
                }
                previewSrc={voice.previewUrl}
                selected={voice.voiceId === value}
              />
            ))}
          </ul>
          {shown.length > visible.length ? (
            <Button
              className="min-h-10"
              onClick={() => setShowAll(true)}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("elevenlabsShowMore", {
                count: shown.length - visible.length,
              })}
            </Button>
          ) : null}
          {characters ? (
            <p className="text-muted-foreground text-xs">
              {t("elevenlabsCost", { count: characters })}
            </p>
          ) : null}
        </>
      ) : null}
    </fieldset>
  )
}
