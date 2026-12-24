"use client"

import {
  aiStudioJobKeys,
  aiStudioJobPatch,
} from "@chatbotx.io/utils/post-ai-studio"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { errorCodeOf } from "@/features/social-posts/hooks/use-ai-assist-labels"
import type { ComposerMedia } from "@/features/social-posts/lib/composer-state"
import { orpc } from "@/lib/orpc/query"
import { isClientError } from "../lib/client-error"
import {
  attachJobIdToRequest,
  contextOfRequest,
  forgetMediaJob,
  forgetMediaJobByRequest,
  type MediaCreationRequest,
  type MediaJobEntry,
  type MediaJobKind,
  RESEND_WINDOW_MS,
  readMediaJob,
  rememberMediaJob,
} from "../lib/media-job-memory"
import { mediaOfJobFile } from "../lib/prompt-draft"
import { useAiMediaJob } from "./use-ai-media-job"
import { useAiStudioUpdate } from "./use-ai-studio-update"

export type { MediaCreationRequest } from "../lib/media-job-memory"

type MediaCreationPhase = "idle" | "starting" | "working" | "failed" | "ready"

/** `errorCode` of a job whose state could not be read (not a code the worker writes). */
export const READ_FAILED_CODE = "readFailed"
/** The context of a job the screen did not start (the draft's own image job). */
export const INITIAL_CONTEXT = "initial"

const NOT_FOUND = "NOT_FOUND"

const initialEntry = (jobId: string): MediaJobEntry => ({
  context: INITIAL_CONTEXT,
  idempotencyKey: "",
  jobId,
  request: null,
  startedAt: 0,
})

/**
 * One AI image or video the seller asked for, from the press to the file.
 * - One job per press: a fresh key each press (a retry after a failure is a
 *   new press), and nothing starts while one is starting or running.
 * - The key and the request are remembered per post (`scope`) BEFORE they are
 *   sent, and the job id once it is known. A screen that closes while the
 *   request is in flight sends the same key again when it opens (inside the
 *   server's replay window), and gets the job the first request made.
 * - Progress comes from `getMedia` and the realtime event, never from polling.
 *   A job that is gone (404) is forgotten; any other failed read says so and
 *   can be read again.
 * - A finished job's files (`resultFiles`) go to `onReady` once, with the
 *   `context` the press saved (what the screen needs to tell whether the
 *   seller changed the media meanwhile). The caller decides whether they may
 *   be used.
 */
export const useMediaCreation = (props: {
  /** A job the screen did not start (the draft's own image job), read until it finishes. */
  initialJobId?: string | null
  kind: MediaJobKind
  /** The language the AI describes its pictures in; `null`: the page's. Sent for images, slideshow videos and carousels. */
  language?: string | null
  /** Gets the finished files once. */
  onReady: (files: ComposerMedia[], result: { context: string }) => void
  /**
   * The saved draft whose `aiStudio` keeps this job's id, so another device
   * opens on the same progress. Written when the job is known, cleared when it
   * finishes, fails, is stopped or is replaced. Left out: nothing is kept.
   */
  postId?: string | null
  scope: string
  workspaceId: string
}) => {
  const { kind, scope, workspaceId } = props
  const t = useTranslations()
  const queryClient = useQueryClient()
  const [entry, setEntry] = useState<MediaJobEntry | null>(() => {
    const remembered = readMediaJob(workspaceId, scope, kind)
    const server = props.initialJobId
    // The server's copy is the newest word on a job (another device may have
    // made a new one): a job this tab remembers that differs from it is stale.
    // A remembered request with no job yet is kept: sending it again is free.
    if (server && remembered?.jobId && remembered.jobId !== server) {
      forgetMediaJob(workspaceId, scope, kind)
      return initialEntry(server)
    }
    return remembered ?? (server ? initialEntry(server) : null)
  })
  const entryRef = useRef(entry)
  const [createError, setCreateError] = useState<unknown>(null)
  const sent = useRef(false)
  // A request that may have reached the server (no answer, 5xx): Retry sends
  // it again with the same key, so a job the first one made is replayed for
  // free instead of being made, and paid for, a second time.
  const lostAnswer = useRef<MediaJobEntry | null>(null)
  const onReady = useRef(props.onReady)
  onReady.current = props.onReady
  const handled = useRef<string | null>(null)
  const jobId = entry?.jobId ?? null
  const job = useAiMediaJob(workspaceId, jobId)
  // A key-only write: nothing on screen reads the job id back from the post.
  const { mutate: keepJobId } = useAiStudioUpdate(workspaceId, {
    refresh: false,
  })
  // What the server's copy is known to hold (this tab's last SUCCESSFUL write),
  // and whether a write is on its way: one at a time, so they land in order.
  const storedJobId = useRef(props.initialJobId ?? null)
  const writing = useRef(false)
  const [written, setWritten] = useState(0)

  const forget = useCallback(() => {
    forgetMediaJob(workspaceId, scope, kind)
    entryRef.current = null
    setEntry(null)
  }, [kind, scope, workspaceId])

  const create = useMutation(
    orpc.socialPostsAiAPIs.privateCreateMediaAPI.mutationOptions({
      onError: (error, variables) => {
        // A refused request (4xx) is forgotten wherever it is stored now (a save
        // may have moved it), or it would be sent again when the screen opens.
        // A request that may have reached the server (no answer, 5xx) stays
        // remembered with its key: sending it again is free, the server answers
        // with the job it made.
        const refused = isClientError(error)
        if (refused && variables.idempotencyKey) {
          forgetMediaJobByRequest(workspaceId, kind, variables.idempotencyKey)
        }
        if (entryRef.current?.idempotencyKey === variables.idempotencyKey) {
          if (refused) {
            forget()
          } else {
            lostAnswer.current = entryRef.current
            entryRef.current = null
            setEntry(null)
          }
          setCreateError(error)
        }
      },
      onSuccess: (created, variables) => {
        // The answer belongs to the request that was sent: a screen that has
        // moved on to another request (another key) is left as it is.
        const current = entryRef.current
        if (current && current.idempotencyKey === variables.idempotencyKey) {
          const next = { ...current, jobId: created.id }
          // Where the entry is NOW: a post saved since the press moved it.
          attachJobIdToRequest(
            workspaceId,
            kind,
            current.idempotencyKey,
            created.id,
          )
          entryRef.current = next
          setEntry(next)
        }
      },
    }),
  )
  const send = useCallback(
    (sending: MediaJobEntry & { request: MediaCreationRequest }) =>
      create.mutate({
        ...sending.request,
        idempotencyKey: sending.idempotencyKey,
        workspaceId,
      }),
    [create, workspaceId],
  )

  // Opened while a request was still in flight: the same call again, with the
  // same key, while the server still answers it with the job it made.
  useEffect(() => {
    if (!entry || entry.jobId !== null || sent.current) {
      return
    }
    sent.current = true
    if (entry.request && Date.now() - entry.startedAt <= RESEND_WINDOW_MS) {
      send({ ...entry, request: entry.request })
    } else {
      forget()
    }
  }, [entry, forget, send])

  const cancel = useMutation(
    orpc.socialPostsAiAPIs.privateCancelMediaAPI.mutationOptions({
      onError: () => toast.error(t("socialPostsAi.media.cancelError")),
      onSuccess: () => {
        // The seller stopped it: nothing to show, nothing to attach.
        forget()
        queryClient.invalidateQueries({
          queryKey: orpc.socialPostsAiAPIs.privateGetMediaAPI.key(),
        })
      },
    }),
  )

  const status = job.data?.status
  const voiceSkippedReason = job.data?.progress.voiceSkippedReason
  const files = job.data?.resultFiles
  const pressContext = entry?.context ?? ""
  const pressKey = entry?.idempotencyKey ?? ""
  useEffect(() => {
    if (status !== "ready" || !files || handled.current === jobId) {
      return
    }
    handled.current = jobId
    if (files.length === 0) {
      toast.error(t("socialPostsAi.media.attachError"))
    } else {
      // The memory is the truth: a save may have rewritten the context since the press.
      const context =
        (pressKey ? contextOfRequest(workspaceId, kind, pressKey) : null) ??
        pressContext
      // A slideshow video that was asked to have a voice-over and has none says why.
      if (kind === "video" && voiceSkippedReason) {
        toast.info(
          voiceSkippedReason === "voiceCreditsExhausted"
            ? t("aiPlatform.voiceCreditsExhausted")
            : t(`socialPostsAi.media.voiceSkipped.${voiceSkippedReason}`),
        )
      }
      onReady.current(files.map(mediaOfJobFile), { context })
    }
    forget()
  }, [
    files,
    forget,
    voiceSkippedReason,
    jobId,
    kind,
    pressContext,
    pressKey,
    status,
    t,
    workspaceId,
  ])
  useEffect(() => {
    if (status === "canceled") {
      forget()
    }
  }, [forget, status])
  // A job that no longer exists cannot be waited for.
  const readCode = errorCodeOf(job.error)
  useEffect(() => {
    if (readCode === NOT_FOUND) {
      forget()
    }
  }, [forget, readCode])

  // The server's copy follows the job: it has the id while the job is waited
  // on, and none once the job finished, failed, was stopped or is gone.
  const { postId } = props
  const wantedJobId = status === "failed" ? null : jobId
  // biome-ignore lint/correctness/useExhaustiveDependencies: `written` re-runs the catch-up after a write.
  useEffect(() => {
    // `written` re-runs this after a write succeeded, to catch up with a change
    // made meanwhile. A failed write is not retried until the wanted id or the
    // post changes: no tight loop against a server that is down.
    if (!postId || writing.current || storedJobId.current === wantedJobId) {
      return
    }
    const previous = storedJobId.current
    writing.current = true
    keepJobId(
      {
        // Clearing removes only the id this tab put there: another tab's newer job stays.
        ...(wantedJobId === null && previous !== null
          ? { expectJobIds: { [aiStudioJobKeys[kind]]: previous } }
          : {}),
        ...aiStudioJobPatch(kind, wantedJobId),
        id: postId,
        workspaceId,
      },
      {
        onError: () => {
          writing.current = false
        },
        onSuccess: () => {
          writing.current = false
          storedJobId.current = wantedJobId
          setWritten((count) => count + 1)
        },
      },
    )
  }, [keepJobId, kind, postId, wantedJobId, workspaceId, written])

  const readFailed = job.isError && readCode !== NOT_FOUND
  const phase = ((): MediaCreationPhase => {
    if (create.isPending) {
      return "starting"
    }
    if (createError !== null && entry === null) {
      return "failed"
    }
    if (entry === null) {
      return "idle"
    }
    if (readFailed || status === "failed") {
      return "failed"
    }
    if (status === "ready" || status === "canceled") {
      return "idle"
    }
    return entry.jobId === null ? "starting" : "working"
  })()

  const isRunning = phase === "starting" || phase === "working"
  const start = (asked: MediaCreationRequest, pressContext = "") => {
    if (isRunning) {
      return
    }
    // An AI-filmed video takes its prompt as written; the others describe pictures in a language.
    const request: MediaCreationRequest =
      props.language && asked.kind !== "aiVideo"
        ? { ...asked, language: props.language }
        : asked
    if (readFailed) {
      // The job exists; only reading it failed. Reading again costs nothing.
      job.refetch()
      return
    }
    sent.current = true
    setCreateError(null)
    const lost = lostAnswer.current
    lostAnswer.current = null
    // Only the same request is sent again under the old key. A request the
    // seller changed since is a new one: it starts fresh with a key of its own.
    const resend =
      lost?.request &&
      Date.now() - lost.startedAt <= RESEND_WINDOW_MS &&
      JSON.stringify(lost.request) === JSON.stringify(request)
        ? { ...lost, request: lost.request }
        : null
    const next: MediaJobEntry = resend ?? {
      context: pressContext,
      idempotencyKey: crypto.randomUUID(),
      jobId: null,
      request,
      startedAt: Date.now(),
    }
    rememberMediaJob(workspaceId, scope, kind, next)
    entryRef.current = next
    setEntry(next)
    send({ ...next, request })
  }

  const errorCode = ((): string => {
    if (readFailed) {
      return READ_FAILED_CODE
    }
    return status === "failed"
      ? (job.data?.errorCode ?? "")
      : errorCodeOf(createError)
  })()

  return {
    cancel: () => {
      if (jobId !== null && !cancel.isPending) {
        cancel.mutate({ id: jobId, workspaceId })
      }
    },
    /** Reads the job again (free): what "Try again" does after `readFailed`, when the job itself is fine. */
    reread: () => {
      job.refetch()
    },
    /** The provider's own words for an error our codes do not name (`errorDetail` of the job), else null. */
    errorDetail: status === "failed" ? (job.data?.errorDetail ?? null) : null,
    /** Why it failed: the job's own code, the code the request was refused with, or `readFailed`. */
    errorCode,
    isCanceling: cancel.isPending,
    /** A request is on its way or the job is being made. */
    isRunning,
    phase,
    progress: job.data?.progress ?? null,
    start,
  }
}

export type MediaCreation = ReturnType<typeof useMediaCreation>
