"use client"

import { createContext, useContext } from "react"

/** Who looks at the Campaigns tab, for its history: their user id, and whether they may see other people's names. */
export type AdsHistoryViewer = { canSeeActors: boolean; me: string }

const AdsHistoryViewerContext = createContext<AdsHistoryViewer | null>(null)

export const AdsHistoryViewerProvider = AdsHistoryViewerContext.Provider

export function useAdsHistoryViewer(): AdsHistoryViewer {
  const viewer = useContext(AdsHistoryViewerContext)
  if (!viewer) {
    throw new Error("The Campaigns tab provides the history viewer")
  }
  return viewer
}
