"use client"

import { useTranslations } from "next-intl"
import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { useWorkspaceId } from "@/hooks/routing"
import { useChatStore } from "../../chat/store/chat-store-provider"
import { readSentTranslation } from "../../translation/lib/sent-translation"
import { useTranslationUiStore } from "../../translation/store/translation-ui-store"
import { createMessageAction } from "../actions/create-message.action"
import type { CreateMessageWithRoutingBypassRequest } from "../schema/mutation"
import { isComposerSessionEnded } from "../store/composer-draft-store"
import { BATCH_PART_FAILURES, type BatchPartFailure } from "./attachment-batch"
import { readAttachmentSendRefusal } from "./attachment-send-refusal"
import {
  dropUnsentSend,
  expireInFlightSend,
  failSendSubmit,
  markSendSubmitted,
  nextSendToSubmit,
  nextSendWakeAt,
  type QueuedSend,
  type SendQueue,
  takeWaitingSends,
  waitingSendsBeforeBatch,
} from "./send-queue"
import { flattenValidationErrors } from "./validation-errors"

/**
 * Runs the composer's send queues: submits the next message of each
 * conversation when its turn comes and expires one that never got an answer.
 * Mounted once by the composer, it serves every conversation's queue, so
 * switching conversations neither loses nor stalls queued messages.
 *
 * The answer itself arrives as a realtime event (`settleSendResult`); this only
 * hands messages to the server and wakes itself at the next gap or deadline.
 */
export const useSendQueueRunner = (props: {
  /** Called once the server has queued a message for delivery. */
  onSubmitted: (conversationId: string) => void
  /** A part of a message with files was handed to the server (see `QueuedSend.batchId`). */
  onBatchPartStarted?: (batchId: string, clientId: string) => void
  /**
   * A part of a message with files was not accepted by the server. The owner of
   * the batch decides what happens to the message; the queue is not held and no
   * bubble is marked failed here.
   */
  onBatchPartFailed?: (
    conversationId: string,
    item: QueuedSend<CreateMessageWithRoutingBypassRequest>,
    failure: BatchPartFailure,
  ) => void
}): void => {
  const { onSubmitted, onBatchPartStarted, onBatchPartFailed } = props
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const sendQueues = useChatStore((state) => state.sendQueues)
  const updateSendQueue = useChatStore((state) => state.updateSendQueue)
  const markMessageFailed = useChatStore((state) => state.markMessageFailed)
  const attachSentTranslation = useChatStore(
    (state) => state.attachSentTranslation,
  )
  const applyMessageTranslations = useChatStore(
    (state) => state.applyMessageTranslations,
  )
  const setOutgoingStatus = useTranslationUiStore(
    (state) => state.setOutgoingStatus,
  )
  // Bumped by a timer to re-evaluate the queues when a gap or deadline passes.
  const [tick, setTick] = useState(0)

  // When the runner goes away (the person leaves the inbox, or closes the
  // pipeline item chat) the queues go with it. Messages already cleared from
  // the composer must not be lost, so the ones still waiting are sent now, in
  // order. A held queue is left alone: its owner never chose to go on.
  const fallbackError = t("messages.unknownError")
  const connectionError = t("messages.sendConnectionError")
  const translationFailedError = t("inboxTranslation.send.failed")
  const latest = useRef({
    sendQueues,
    workspaceId,
    fallbackError,
    connectionError,
    translationFailedError,
  })
  latest.current = {
    sendQueues,
    workspaceId,
    fallbackError,
    connectionError,
    translationFailedError,
  }
  useEffect(
    () => () => {
      flushWaitingSends(latest.current)
    },
    [],
  )

  const submit = useCallback(
    async (
      conversationId: string,
      item: QueuedSend<CreateMessageWithRoutingBypassRequest>,
    ): Promise<void> => {
      const translates = item.input.translate === true
      const fail = (message: string, failure?: BatchPartFailure) => {
        if (item.batchId !== undefined && onBatchPartFailed) {
          onBatchPartFailed(
            conversationId,
            item,
            failure ?? { kind: BATCH_PART_FAILURES.unknown, message },
          )
          return
        }
        if (translates) {
          setOutgoingStatus([item.clientId], null)
        }
        updateSendQueue(conversationId, (queue) =>
          failSendSubmit(queue, item.clientId),
        )
        markMessageFailed(
          item.optimisticMessageId ?? "",
          item.clientId,
          message,
        )
        toast.error(message)
      }

      // Not sent because the text could not be translated: the bubble says
      // "Translation failed" (no toast, no resend) and the composer stays open
      // for the agent to send it again as a new message.
      const markNotSent = (
        items: QueuedSend<CreateMessageWithRoutingBypassRequest>[],
        creditsExhausted = false,
      ) => {
        setOutgoingStatus(
          items.map((queued) => queued.clientId),
          "failed",
        )
        for (const queued of items) {
          markMessageFailed(
            queued.optimisticMessageId ?? "",
            queued.clientId,
            creditsExhausted
              ? t("aiPlatform.errors.creditsExhausted")
              : t("inboxTranslation.send.failed"),
          )
        }
      }

      if (translates) {
        setOutgoingStatus([item.clientId], "translating")
      }
      try {
        const result = await createMessageAction(
          workspaceId,
          conversationId,
          item.batchId === undefined
            ? item.input
            : { ...item.input, isBatchPart: true },
        )
        if (result?.serverError) {
          fail(result.serverError)
          return
        }
        if (result?.validationErrors) {
          const message =
            flattenValidationErrors(result.validationErrors)[0]?.message ??
            t("messages.unknownError")
          fail(message, {
            kind: BATCH_PART_FAILURES.refused,
            message,
          })
          return
        }
        const refusal = readAttachmentSendRefusal(result?.data)
        if (refusal) {
          if ("sendRefused" in refusal) {
            const { message } = refusal.sendRefused
            fail(message, { kind: BATCH_PART_FAILURES.refused, message })
          } else {
            fail("", {
              kind: BATCH_PART_FAILURES.uploadInvalid,
              ...refusal.attachmentUploadInvalid,
            })
          }
          return
        }
        const sent = readSentTranslation(result?.data)
        if (sent?.kind === "notSent") {
          markNotSent([item], sent.creditsExhausted)
          let taken: QueuedSend<CreateMessageWithRoutingBypassRequest>[] = []
          updateSendQueue(conversationId, (queue) => {
            const dropped = dropUnsentSend(queue, item.clientId, Date.now())
            if (!sent.turnedOff) {
              return dropped
            }
            // Translation is now off: what was queued to be translated must not
            // go out as written either.
            const next = takeWaitingSends(
              dropped,
              (queued) => queued.input.translate === true,
            )
            taken = next.taken
            return next.queue
          })
          if (sent.turnedOff) {
            markNotSent(taken)
            applyMessageTranslations(conversationId, [], undefined, false)
            toast.warning(t("inboxTranslation.send.turnedOff"))
          }
          return
        }
        if (translates) {
          setOutgoingStatus([item.clientId], null)
        }
        // A translated send answers with the translation (the agent's own
        // sentence): keep it on the row so the bubble does not flicker.
        if (sent?.kind === "sent" && sent.translation) {
          attachSentTranslation({
            messageId: sent.messageId,
            clientId: item.clientId,
            translation: sent.translation,
          })
        }
        onSubmitted(conversationId)
      } catch {
        // The request did not reach the server (or its answer was lost):
        // the browser's own text ("Failed to fetch") says nothing to an agent.
        fail(t("messages.sendConnectionError"))
      }
    },
    [
      applyMessageTranslations,
      attachSentTranslation,
      markMessageFailed,
      onBatchPartFailed,
      onSubmitted,
      setOutgoingStatus,
      t,
      updateSendQueue,
      workspaceId,
    ],
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` re-runs the evaluation when a timer fires
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = []
    const now = Date.now()
    for (const [conversationId, queue] of Object.entries(sendQueues)) {
      if (expireInFlightSend(queue, now) !== queue) {
        updateSendQueue(conversationId, (current) =>
          expireInFlightSend(current, Date.now()),
        )
        continue
      }
      const next = nextSendToSubmit(queue, now)
      // A clear ended the session: the parts of a message with files that are
      // still waiting belong to the account that left and are never submitted.
      if (next?.batchId !== undefined && isComposerSessionEnded()) {
        continue
      }
      if (next) {
        updateSendQueue(conversationId, (current) =>
          markSendSubmitted(current, next.clientId, Date.now()),
        )
        if (next.batchId !== undefined) {
          onBatchPartStarted?.(next.batchId, next.clientId)
        }
        submit(conversationId, next)
        continue
      }
      const wakeAt = nextSendWakeAt(queue, now)
      if (wakeAt !== null) {
        timers.push(
          setTimeout(() => setTick((value) => value + 1), wakeAt - now),
        )
      }
    }
    return () => {
      for (const timer of timers) {
        clearTimeout(timer)
      }
    }
  }, [onBatchPartStarted, sendQueues, submit, tick, updateSendQueue])
}

/**
 * Sends one conversation's waiting messages in order. Stops at the first one
 * the server refuses, so nothing behind a failure overtakes it.
 */
const sendInOrder = async (
  workspaceId: string,
  conversationId: string,
  waiting: QueuedSend<CreateMessageWithRoutingBypassRequest>[],
  fallbackError: string,
  connectionError: string,
  translationFailedError: string,
): Promise<void> => {
  for (const item of waiting) {
    try {
      const result = await createMessageAction(
        workspaceId,
        conversationId,
        item.input,
      )
      const notSent =
        readSentTranslation(result?.data)?.kind === "notSent"
          ? translationFailedError
          : undefined
      const refusal =
        result?.serverError ??
        (result?.validationErrors
          ? (flattenValidationErrors(result.validationErrors)[0]?.message ??
            fallbackError)
          : undefined) ??
        notSent
      if (refusal) {
        toast.error(refusal)
        return
      }
    } catch {
      toast.error(connectionError)
      return
    }
  }
}

/** Sends what is still waiting in unheld queues (one chain per conversation). */
const flushWaitingSends = (state: {
  sendQueues: Record<string, SendQueue<CreateMessageWithRoutingBypassRequest>>
  workspaceId: string
  fallbackError: string
  connectionError: string
  translationFailedError: string
}): void => {
  for (const [conversationId, queue] of Object.entries(state.sendQueues)) {
    const sendable = waitingSendsBeforeBatch(queue.waiting)
    if (queue.holdReason === null && sendable.length > 0) {
      sendInOrder(
        state.workspaceId,
        conversationId,
        sendable,
        state.fallbackError,
        state.connectionError,
        state.translationFailedError,
      )
    }
  }
}
