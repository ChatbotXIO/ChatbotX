"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Loader2Icon, LogOutIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useState } from "react"
import {
  discardAllComposerDrafts,
  endComposerSession,
} from "@/features/messages/store/composer-draft-store"
import { authClient } from "@/lib/auth/auth-client"

export function SignOut() {
  const t = useTranslations()
  const [isLoading, setIsLoading] = useState(false)
  const router = useRouter()

  return (
    <Dialog>
      <DialogTrigger className="relative flex w-full cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden transition-colors focus:bg-accent focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&>svg]:size-4 [&>svg]:shrink-0">
        <LogOutIcon />
        {t("actions.signOut")}
      </DialogTrigger>
      <DialogContent className={"max-h-screen max-w-xl overflow-y-scroll"}>
        <DialogHeader>
          <DialogTitle>{t("actions.signOut")}</DialogTitle>
          <DialogDescription>
            {t("messages.signOutConfirmation")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-end gap-2">
          <DialogClose
            render={
              <Button size="sm" type="button" variant="ghost">
                {t("actions.cancel")}
              </Button>
            }
          />
          <Button
            disabled={isLoading}
            onClick={async () => {
              setIsLoading(true)

              // This tab stops composing at once, but the other tabs are told
              // only after the sign-out has settled: told before, they would
              // reload into a session that is still valid and start saving
              // the account's drafts again.
              endComposerSession()
              const { error } = await authClient
                .signOut()
                .catch((cause: unknown) => ({ error: cause }))
              await discardAllComposerDrafts()
              if (error) {
                // The sign-out failed: reload so this tab starts a new
                // composer session, still signed in.
                window.location.reload()
                return
              }
              router.push("/auth/sign-in")
            }}
            size="sm"
            variant="destructive"
          >
            {isLoading && <Loader2Icon className="animate-spin" />}
            {t("actions.signOut")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
