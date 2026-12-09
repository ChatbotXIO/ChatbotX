"use client"

import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { PlusCircleIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { AddChannelButton } from "@/features/inboxes/components/add-channel-button"
import { useInstagramUnifiedLogin } from "./instagram-login-mode"

type AddInstagramDialogProps = {
  canCreate?: boolean
  workspaceId?: string | null
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /**
   * The Instagram credential holds a Meta Unified Login configuration: the
   * first option opens Meta's business login instead of Instagram's. Falls
   * back to `InstagramUnifiedLoginProvider` when not given.
   */
  unifiedLogin?: boolean
}

function InstagramIcon() {
  return (
    <svg
      aria-hidden="true"
      className="size-12"
      fill="none"
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <radialGradient
          cx="30%"
          cy="107%"
          gradientUnits="userSpaceOnUse"
          id="ig-grad"
          r="150%"
        >
          <stop offset="0%" stopColor="#fdf497" />
          <stop offset="5%" stopColor="#fdf497" />
          <stop offset="45%" stopColor="#fd5949" />
          <stop offset="60%" stopColor="#d6249f" />
          <stop offset="90%" stopColor="#285AEB" />
        </radialGradient>
      </defs>
      <rect fill="url(#ig-grad)" height="24" rx="6" width="24" />
      <circle cx="12" cy="12" r="4.5" stroke="white" strokeWidth="1.8" />
      <circle cx="17.5" cy="6.5" fill="white" r="1.2" />
    </svg>
  )
}

function FacebookIcon() {
  return (
    <svg
      aria-hidden="true"
      className="size-12"
      fill="none"
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect fill="#1877F2" height="24" rx="6" width="24" />
      <path
        d="M16 8h-2a1 1 0 0 0-1 1v2h3l-.5 3H13v7h-3v-7H8v-3h2V9a4 4 0 0 1 4-4h2v3z"
        fill="white"
      />
    </svg>
  )
}

function MetaIcon() {
  return (
    <svg
      aria-hidden="true"
      className="size-12"
      fill="none"
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id="meta-grad" x1="0" x2="1" y1="1" y2="0">
          <stop offset="0%" stopColor="#0064E0" />
          <stop offset="100%" stopColor="#0082FB" />
        </linearGradient>
      </defs>
      <rect fill="url(#meta-grad)" height="24" rx="6" width="24" />
      <path
        d="M4.5 12c0-2.2 1.3-4 3-4 2.6 0 4.4 8 7 8 1.7 0 3-1.8 3-4s-1.3-4-3-4c-2.6 0-4.4 8-7 8-1.7 0-3-1.8-3-4z"
        stroke="white"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.8"
      />
    </svg>
  )
}

/** The first option's copy and icon: Meta's business login once the credential holds a Unified Login configuration. */
const loginOptionFor = (unifiedLogin: boolean) =>
  unifiedLogin
    ? ({
        Icon: MetaIcon,
        titleKey: "fields.instagram.metaBusinessLoginTitle",
        descriptionKey: "fields.instagram.metaBusinessLoginDescription",
        requirementKey: "fields.instagram.metaBusinessLoginRequirement",
      } as const)
    : ({
        Icon: InstagramIcon,
        titleKey: "fields.instagram.loginTitle",
        descriptionKey: "fields.instagram.loginDescription",
        requirementKey: null,
      } as const)

function DialogBody({
  unifiedLogin,
  workspaceId,
}: {
  unifiedLogin: boolean
  workspaceId?: string | null
}) {
  const t = useTranslations()
  const loginOption = loginOptionFor(unifiedLogin)

  return (
    <div className="grid grid-cols-2 gap-4">
      <div className="flex flex-col items-center gap-3 rounded-lg border p-6 text-center">
        <loginOption.Icon />
        <h3 className="font-semibold">{t(loginOption.titleKey)}</h3>
        <p className="flex-1 text-muted-foreground text-sm">
          {t(loginOption.descriptionKey)}
        </p>
        <Link
          className={buttonVariants({
            variant: "secondary",
            className: "w-full",
          })}
          href={`/channels/create?channel=instagram-direct${workspaceId ? `&workspaceId=${workspaceId}` : ""}`}
        >
          {t(loginOption.titleKey)}
        </Link>
        {loginOption.requirementKey ? (
          <p className="text-muted-foreground text-xs">
            {t(loginOption.requirementKey)}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col items-center gap-3 rounded-lg border p-6 text-center">
        <FacebookIcon />
        <h3 className="font-semibold">
          {t("fields.instagram.facebookLoginTitle")}
        </h3>
        <p className="flex-1 text-muted-foreground text-sm">
          {t("fields.instagram.facebookLoginDescription")}
        </p>
        <Link
          className={buttonVariants({
            variant: "secondary",
            className: "w-full",
          })}
          href={`/channels/create?channel=instagram-facebook${workspaceId ? `&workspaceId=${workspaceId}` : ""}`}
        >
          {t("fields.instagram.facebookLoginTitle")}
        </Link>
      </div>
    </div>
  )
}

export function AddInstagramDialog({
  canCreate = true,
  workspaceId,
  defaultOpen,
  open,
  onOpenChange,
  unifiedLogin: unifiedLoginProp,
}: AddInstagramDialogProps) {
  const t = useTranslations()
  const unifiedLoginFromPage = useInstagramUnifiedLogin()
  const unifiedLogin = unifiedLoginProp ?? unifiedLoginFromPage

  const isControlled = open !== undefined

  if (isControlled) {
    return (
      <Dialog onOpenChange={onOpenChange} open={open}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {t("actions.addFeature", {
                feature: t("fields.instagram.label"),
              })}
            </DialogTitle>
          </DialogHeader>
          <DialogBody unifiedLogin={unifiedLogin} workspaceId={workspaceId} />
        </DialogContent>
      </Dialog>
    )
  }

  if (!canCreate) {
    return (
      <AddChannelButton canCreate={false} label={t("fields.instagram.label")} />
    )
  }

  return (
    <Dialog defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
      <DialogTrigger
        render={
          <Button variant="secondary">
            <PlusCircleIcon className="h-4 w-4" />
            {t("actions.addFeature", { feature: t("fields.instagram.label") })}
          </Button>
        }
      />
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {t("actions.addFeature", {
              feature: t("fields.instagram.label"),
            })}
          </DialogTitle>
        </DialogHeader>
        <DialogBody unifiedLogin={unifiedLogin} workspaceId={workspaceId} />
      </DialogContent>
    </Dialog>
  )
}
