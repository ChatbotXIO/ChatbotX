"use client"

import { useRouter } from "next/navigation"
import { AddInstagramDialog } from "./add-instagram-dialog"

type InstagramLoginSelectProps = {
  workspaceId?: string | null
  unifiedLogin: boolean
}

export function InstagramLoginSelect({
  workspaceId,
  unifiedLogin,
}: InstagramLoginSelectProps) {
  const router = useRouter()

  return (
    <AddInstagramDialog
      onOpenChange={(open) => {
        if (!open) {
          router.back()
        }
      }}
      open={true}
      unifiedLogin={unifiedLogin}
      workspaceId={workspaceId}
    />
  )
}
