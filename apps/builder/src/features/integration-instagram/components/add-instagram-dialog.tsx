"use client"

import type { InstagramLoginType } from "@chatbotx.io/integration-instagram/apis/login-type"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { PlusCircleIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import type { ComponentType } from "react"
import { AddChannelButton } from "@/features/inboxes/components/add-channel-button"
import { useInstagramLoginTypes } from "./instagram-login-types"

type AddInstagramDialogProps = {
  canCreate?: boolean
  workspaceId?: string | null
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /**
   * The Instagram logins the credential offers, the default first
   * (`availableInstagramLoginTypes`). Falls back to
   * `InstagramLoginTypesProvider` when not given.
   */
  loginTypes?: readonly InstagramLoginType[]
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

type LoginOption = {
  id: string
  Icon: ComponentType
  titleKey:
    | "fields.instagram.metaBusinessLoginTitle"
    | "fields.instagram.loginTitle"
    | "fields.instagram.facebookLoginTitle"
  descriptionKey:
    | "fields.instagram.metaBusinessLoginDescription"
    | "fields.instagram.loginDescription"
    | "fields.instagram.facebookLoginDescription"
  /** A second title line, centered under the title; the button shows only the title. */
  titleNoteKey?: "fields.instagram.metaBusinessLoginTitleNote"
  /** The `/channels/create` query that starts this login. */
  query: Record<string, string>
}

/** One option per Instagram login the credential offers, in its order. */
const INSTAGRAM_LOGIN_OPTIONS: Record<InstagramLoginType, LoginOption> = {
  unified: {
    id: "unified",
    Icon: MetaIcon,
    titleKey: "fields.instagram.metaBusinessLoginTitle",
    titleNoteKey: "fields.instagram.metaBusinessLoginTitleNote",
    descriptionKey: "fields.instagram.metaBusinessLoginDescription",
    query: { channel: "instagram-direct", login: "unified" },
  },
  direct: {
    id: "direct",
    Icon: InstagramIcon,
    titleKey: "fields.instagram.loginTitle",
    descriptionKey: "fields.instagram.loginDescription",
    query: { channel: "instagram-direct", login: "direct" },
  },
}

/** Instagram linked to a Facebook Page: its own credential, always offered last. */
const FACEBOOK_PAGE_OPTION: LoginOption = {
  id: "facebook",
  Icon: FacebookIcon,
  titleKey: "fields.instagram.facebookLoginTitle",
  descriptionKey: "fields.instagram.facebookLoginDescription",
  query: { channel: "instagram-facebook" },
}

const loginOptionsFor = (
  loginTypes: readonly InstagramLoginType[],
): LoginOption[] => [
  ...loginTypes.map((loginType) => INSTAGRAM_LOGIN_OPTIONS[loginType]),
  FACEBOOK_PAGE_OPTION,
]

const optionHref = (option: LoginOption, workspaceId?: string | null) => {
  const query = new URLSearchParams(option.query)
  if (workspaceId) {
    query.set("workspaceId", workspaceId)
  }
  return `/channels/create?${query}`
}

function LoginOptionCard({
  option,
  workspaceId,
}: {
  option: LoginOption
  workspaceId?: string | null
}) {
  const t = useTranslations()

  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border p-6 text-center">
      <option.Icon />
      <h3 className="font-semibold">
        {t(option.titleKey)}
        {option.titleNoteKey ? (
          <span className="block">{t(option.titleNoteKey)}</span>
        ) : null}
      </h3>
      <p className="text-muted-foreground text-sm">
        {t(option.descriptionKey)}
      </p>
      {/* mt-auto keeps every card's button on the same line; a long label wraps inside the button instead of overflowing it. */}
      <Link
        className={buttonVariants({
          variant: "secondary",
          className: "mt-auto h-auto min-h-9 w-full whitespace-normal py-2",
        })}
        href={optionHref(option, workspaceId)}
      >
        {t(option.titleKey)}
      </Link>
    </div>
  )
}

function DialogPanel({
  loginTypes,
  workspaceId,
}: {
  loginTypes: readonly InstagramLoginType[]
  workspaceId?: string | null
}) {
  const t = useTranslations()
  const options = loginOptionsFor(loginTypes)
  const hasThreeOptions = options.length > 2

  return (
    <DialogContent
      className={hasThreeOptions ? "sm:max-w-4xl" : "sm:max-w-2xl"}
    >
      <DialogHeader>
        <DialogTitle>
          {t("actions.addFeature", { feature: t("fields.instagram.label") })}
        </DialogTitle>
      </DialogHeader>
      <div
        className={cn(
          "grid gap-4",
          hasThreeOptions ? "sm:grid-cols-3" : "grid-cols-2",
        )}
      >
        {options.map((option) => (
          <LoginOptionCard
            key={option.id}
            option={option}
            workspaceId={workspaceId}
          />
        ))}
      </div>
    </DialogContent>
  )
}

export function AddInstagramDialog({
  canCreate = true,
  workspaceId,
  defaultOpen,
  open,
  onOpenChange,
  loginTypes: loginTypesProp,
}: AddInstagramDialogProps) {
  const t = useTranslations()
  const loginTypesFromPage = useInstagramLoginTypes()
  const loginTypes = loginTypesProp ?? loginTypesFromPage
  const panel = (
    <DialogPanel loginTypes={loginTypes} workspaceId={workspaceId} />
  )

  if (open !== undefined) {
    return (
      <Dialog onOpenChange={onOpenChange} open={open}>
        {panel}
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
      {panel}
    </Dialog>
  )
}
