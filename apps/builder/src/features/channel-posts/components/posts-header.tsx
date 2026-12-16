"use client"

import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { PlusIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { BlockedButton } from "@/features/social-posts/components/blocked-button"

/**
 * "Create post": a link to the creation screen, or a disabled button whose
 * reason shows in a tooltip on its wrapper (a disabled button takes no hover).
 */
export const CreatePostButton = ({
  readOnly,
  variant,
  workspaceId,
}: {
  readOnly: boolean
  variant?: "outline"
  workspaceId: string
}) => {
  const t = useTranslations()
  const label = (
    <>
      <PlusIcon />
      {t("posts.header.create")}
    </>
  )
  if (!readOnly) {
    return (
      <Link
        className={buttonVariants({ size: "sm", variant })}
        href={`/space/${workspaceId}/posts/create`}
      >
        {label}
      </Link>
    )
  }
  return <BlockedButton variant={variant}>{label}</BlockedButton>
}

/**
 * The header of the Posts and Calendar tabs: the page's title and the one
 * primary button, "Create post". A blocked workspace keeps looking and loses
 * the entries that write.
 */
export const PostsHeader = ({
  readOnly,
  title,
  workspaceId,
}: {
  readOnly: boolean
  title: string
  workspaceId: string
}) => (
  <header className="flex flex-wrap items-center gap-2">
    <h1 className="me-auto font-semibold text-lg">{title}</h1>
    <CreatePostButton readOnly={readOnly} workspaceId={workspaceId} />
  </header>
)
