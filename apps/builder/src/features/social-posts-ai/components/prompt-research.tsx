"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { toSafeWebUrl } from "@chatbotx.io/utils/web-url"
import { useMutation } from "@tanstack/react-query"
import { ExternalLinkIcon, GlobeIcon, Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useId, useRef, useState } from "react"
import { orpc } from "@/lib/orpc/query"
import { useAiErrorToast } from "../hooks/use-ai-error-toast"
import { isSettledFailure } from "../lib/client-error"
import {
  type KeptResearch,
  readResearch,
  rememberResearch,
} from "../lib/kept-research"

/** Most characters of the topic sent to the search (the API's own limit). */
const MAX_QUERY_CHARS = 300
const RESEARCH_UNAVAILABLE_CODE = "researchUnavailable"

export type ChosenResearch = { researchId: string; sourceIds: string[] }

/** What a kept search leaves the draft to write from; nothing without a page the seller trusts. */
const chosenOf = ({ kept, result }: KeptResearch): ChosenResearch | null =>
  kept.length > 0 ? { researchId: result.researchId, sourceIds: kept } : null

/**
 * The optional web research of the quick prompt. Off by default: nothing is
 * searched (and nothing paid) until the seller ticks it and presses Search.
 * The findings come with their pages; the seller unticks the pages they do
 * not trust, and only the kept ones reach the draft. A finished search is paid
 * for, so it comes back with its sentence after a reload. The parent remounts
 * it (by `key`) when the sentence changes.
 */
export const PromptResearch = ({
  destinationId,
  disabled,
  language,
  onChange,
  prompt,
  workspaceId,
}: {
  destinationId: string | undefined
  disabled: boolean
  language: string | null
  onChange: (research: ChosenResearch | null) => void
  prompt: string
  workspaceId: string
}) => {
  const t = useTranslations("socialPostsAi.research")
  const showAiError = useAiErrorToast(workspaceId, {
    [RESEARCH_UNAVAILABLE_CODE]: t("unavailable"),
  })
  const toggleId = useId()
  const query = prompt.trim().slice(0, MAX_QUERY_CHARS)
  // The first render has no sentence (the server render has no storage), so
  // this reads the storage only on the remount for a restored one.
  const [found, setFound] = useState(() => readResearch(workspaceId, query))
  const [enabled, setEnabled] = useState(found !== null)
  const keep = (next: KeptResearch | null) => {
    setFound(next)
    rememberResearch(workspaceId, query, next)
    onChange(next && chosenOf(next))
  }
  // A restored search counts for the draft again, once.
  const restored = useRef(found)
  useEffect(() => {
    if (restored.current) {
      onChange(chosenOf(restored.current))
      restored.current = null
    }
  }, [onChange])
  const attempt = useRef<{ key: string; signature: string } | null>(null)
  const search = useMutation(
    orpc.socialPostsAiAPIs.privateResearchAPI.mutationOptions({
      onError: (error) => {
        if (isSettledFailure(error)) {
          attempt.current = null
        }
        showAiError(error)
      },
      onSuccess: (result) => {
        keep({ kept: result.sources.map((source) => source.id), result })
      },
    }),
  )
  const run = () => {
    const signature = JSON.stringify([query, destinationId, language])
    if (attempt.current?.signature !== signature) {
      attempt.current = { key: crypto.randomUUID(), signature }
    }
    search.mutate({
      destination: destinationId,
      idempotencyKey: attempt.current.key,
      language: language ?? undefined,
      query,
      workspaceId,
    })
  }
  const toggleSource = (id: string) => {
    if (found) {
      keep({
        ...found,
        kept: found.kept.includes(id)
          ? found.kept.filter((keptId) => keptId !== id)
          : [...found.kept, id],
      })
    }
  }

  // The panel takes the line below the options of its row (`order-last`).
  return (
    <>
      <div className="flex items-center gap-2">
        <Checkbox
          checked={enabled}
          disabled={disabled}
          id={toggleId}
          onCheckedChange={(checked) => {
            setEnabled(checked === true)
            if (checked !== true) {
              keep(null)
            }
          }}
        />
        <Label className="font-normal text-sm" htmlFor={toggleId}>
          {t("toggle")}
        </Label>
      </div>
      {enabled ? (
        <div className="order-last flex w-full flex-col items-center gap-2">
          {found ? null : (
            <Button
              disabled={disabled || !query || search.isPending}
              onClick={run}
              size="sm"
              type="button"
              variant="outline"
            >
              {search.isPending ? (
                <Loader2Icon aria-hidden className="animate-spin" />
              ) : (
                <GlobeIcon aria-hidden />
              )}
              {t("search")}
            </Button>
          )}
          {found ? (
            <section className="w-full space-y-2 rounded-lg border p-3 text-sm">
              <p className="font-medium">{t("findingsTitle")}</p>
              <ul className="list-disc space-y-1 pl-5">
                {found.result.findings.map((finding) => (
                  <li key={finding.text}>{finding.text}</li>
                ))}
              </ul>
              <p className="font-medium">{t("keepSources")}</p>
              <ul className="space-y-1">
                {found.result.sources.map((source) => (
                  <li className="flex items-center gap-2" key={source.id}>
                    <Checkbox
                      aria-label={source.title}
                      checked={found.kept.includes(source.id)}
                      disabled={disabled}
                      onCheckedChange={() => toggleSource(source.id)}
                    />
                    <a
                      className="inline-flex min-w-0 items-center gap-1 truncate text-primary underline-offset-2 hover:underline"
                      href={toSafeWebUrl(source.url) ?? undefined}
                      rel="noopener noreferrer nofollow"
                      target="_blank"
                    >
                      {source.title}
                      <ExternalLinkIcon
                        aria-hidden
                        className="size-3 shrink-0"
                      />
                    </a>
                  </li>
                ))}
              </ul>
              <p className="text-muted-foreground text-xs">{t("untrusted")}</p>
            </section>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
