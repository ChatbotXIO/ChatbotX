"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { CopyIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { useCopyToClipboard } from "usehooks-ts"

function CopyableUrl({
  label,
  url,
  copyLabel,
}: {
  label: string
  url: string
  copyLabel: string
}) {
  const t = useTranslations()
  const [, copy] = useCopyToClipboard()

  const handleCopy = () => {
    copy(url)
      .then(() => {
        toast.success(t("messages.copiedToClipboard"))
      })
      .catch(() => {
        toast.error(t("messages.copyFailed"))
      })
  }

  // A grid row (`contents`): the parent grid lines the labels, inputs and
  // copy buttons up in columns, whatever each label's length.
  return (
    <div className="contents">
      <p className="font-medium text-sm">{label}</p>
      <Input className="min-w-0" readOnly value={url} />
      <Button
        aria-label={copyLabel}
        onClick={handleCopy}
        size="icon"
        type="button"
        variant="secondary"
      >
        <CopyIcon className="size-4" />
      </Button>
    </div>
  )
}

const URL_GRID_CLASS =
  "grid min-w-0 grid-cols-[auto_minmax(0,28rem)_auto] items-center justify-start gap-2"

/**
 * Read-only public link with a copy button, shown at the bottom of an edit
 * page. With `fullUrl`, `publicUrl` is the short link and both are offered,
 * each with its own copy button.
 */
export function PublicUrlSection({
  publicUrl,
  fullUrl,
  label,
  hint,
}: {
  publicUrl: string
  fullUrl?: string
  label: string
  hint: string
}) {
  const t = useTranslations()

  if (!fullUrl) {
    return (
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className={URL_GRID_CLASS}>
          <CopyableUrl
            copyLabel={t("actions.copyUrl")}
            label={label}
            url={publicUrl}
          />
        </div>
        <p className="text-muted-foreground text-xs">{hint}</p>
      </div>
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="font-medium text-sm">{label}</p>
      <div className={URL_GRID_CLASS}>
        <CopyableUrl
          copyLabel={t("publicLinks.copyShortLink")}
          label={t("publicLinks.shortLink")}
          url={publicUrl}
        />
        <CopyableUrl
          copyLabel={t("publicLinks.copyFullLink")}
          label={t("publicLinks.fullLink")}
          url={fullUrl}
        />
      </div>
      <p className="text-muted-foreground text-xs">
        {hint} {t("publicLinks.hint")}
      </p>
    </div>
  )
}
