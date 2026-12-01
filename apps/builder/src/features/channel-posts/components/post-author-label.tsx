import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@chatbotx.io/ui/components/ui/avatar"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { useTranslations } from "next-intl"
import { initials } from "@/features/contacts/lib/initials"
import {
  type PostAuthorKind,
  type PostAuthorSource,
  resolvePostAuthor,
} from "../lib/post-author"

type PostAuthorLabelProps = {
  kind: PostAuthorKind
}

/** A small muted tag that says the shown name is the owner, not a person. */
function PostAuthorLabel({ kind }: PostAuthorLabelProps) {
  const t = useTranslations()
  if (kind === "creator") {
    return null
  }
  return (
    <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-muted-foreground text-xs">
      {kind === "page"
        ? t("posts.detail.ownerPage")
        : t("posts.detail.ownerAccount")}
    </span>
  )
}

type PostAuthorValueProps = {
  post: PostAuthorSource
}

/** The author's name, truncated, with the full name in a tooltip. */
function PostAuthorName({ name }: { name: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="min-w-0 max-w-full truncate" />}>
        {name}
      </TooltipTrigger>
      <TooltipContent>{name}</TooltipContent>
    </Tooltip>
  )
}

/** The creator, or the owner page or account with its label; never empty. */
export function PostAuthorValue({ post }: PostAuthorValueProps) {
  const author = resolvePostAuthor(post)
  return (
    <>
      <PostAuthorName name={author.name} />
      <PostAuthorLabel kind={author.kind} />
    </>
  )
}

/**
 * A table cell's author with a picture (initials while none is known): the
 * creator, or the owner page or account with its tag under the name.
 */
export function PostAuthorCell({
  pageAvatar,
  post,
}: {
  /** The owner page's picture, shown when the channel reported no creator. */
  pageAvatar: string | null
  post: PostAuthorSource & { authorAvatar: string | null }
}) {
  const author = resolvePostAuthor(post)
  const avatar = author.kind === "creator" ? post.authorAvatar : pageAvatar
  return (
    <div className="flex min-w-0 items-center gap-2 text-sm">
      <Avatar aria-hidden="true" className="size-6">
        {avatar ? <AvatarImage alt="" src={avatar} /> : null}
        <AvatarFallback className="text-[0.625rem]">
          {initials(author.name)}
        </AvatarFallback>
      </Avatar>
      <div className="flex min-w-0 flex-col items-start gap-0.5">
        <PostAuthorName name={author.name} />
        <PostAuthorLabel kind={author.kind} />
      </div>
    </div>
  )
}

/** The page (or account) a post is on: its picture, initials while none is known, and its name. */
export function PostPageLabel({
  avatar,
  name,
}: {
  avatar: string | null
  name: string
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 font-medium">
      <Avatar aria-hidden="true" className="size-4">
        {avatar ? <AvatarImage alt="" src={avatar} /> : null}
        <AvatarFallback className="text-[0.5rem]">
          {initials(name)}
        </AvatarFallback>
      </Avatar>
      <PostAuthorName name={name} />
    </span>
  )
}
