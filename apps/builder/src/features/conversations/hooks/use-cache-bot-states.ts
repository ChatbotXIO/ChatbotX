"use client"

import type { ConversationBotState } from "@chatbotx.io/business"
import { useCallback } from "react"
import { useChatStore } from "../../chat/store/chat-store-provider"

/**
 * Writes the bot state a pause or resume action returned into the Inbox
 * cache. The server decides the final state (a default pause never shortens
 * a running one), so the cache takes its answer rather than guessing.
 */
export function useCacheBotStates(): (
  states: ConversationBotState[] | undefined,
) => void {
  const updateConversation = useChatStore((state) => state.updateConversation)
  return useCallback(
    (states) => {
      for (const { id, botEnabled, botResumeAt } of states ?? []) {
        updateConversation(id, { botEnabled, botResumeAt })
      }
    },
    [updateConversation],
  )
}
