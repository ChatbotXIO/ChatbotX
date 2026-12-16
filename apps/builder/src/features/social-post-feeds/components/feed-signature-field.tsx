"use client"

import { Label } from "@chatbotx.io/ui/components/ui/label"
import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useEffect, useRef } from "react"
import { orpc } from "@/lib/orpc/query"

const NONE = ""

/**
 * The signature appended to every post the feed creates. A feed keeps its own
 * choice: a NEW feed starts on the workspace's default signature (once, like
 * the composer), and the server never adds the default to feed posts itself.
 */
export const FeedSignatureField = ({
  isNewFeed,
  onChange,
  signatureId,
  workspaceId,
}: {
  isNewFeed: boolean
  onChange: (signatureId: string | null) => void
  signatureId: string | null
  workspaceId: string
}) => {
  const t = useTranslations()
  const signatures = useQuery(
    orpc.postSnippetsAPIs.privateListPostSnippetsAPI.queryOptions({
      input: { kind: "signature", workspaceId },
    }),
  )
  const items = signatures.data?.items ?? []
  const fallback = items.find((item) => item.isDefault)
  const preselected = useRef(false)
  useEffect(() => {
    if (preselected.current || !(isNewFeed && signatures.data)) {
      return
    }
    preselected.current = true
    if (fallback && signatureId === null) {
      onChange(fallback.id)
    }
  }, [fallback, isNewFeed, onChange, signatureId, signatures.data])
  // A chosen signature that was deleted since still shows, so it can be cleared.
  const missing =
    signatureId !== null &&
    signatures.isSuccess &&
    !items.some((item) => item.id === signatureId)

  return (
    <div className="space-y-2">
      <Label htmlFor="feed-signature">{t("posts.feeds.form.signature")}</Label>
      <select
        className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        disabled={signatures.isPending}
        id="feed-signature"
        onChange={(event) => onChange(event.target.value || null)}
        value={signatureId ?? NONE}
      >
        <option value={NONE}>{t("posts.feeds.form.signatureNone")}</option>
        {items.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
        {missing ? (
          <option value={signatureId}>
            {t("posts.feeds.form.signatureMissing")}
          </option>
        ) : null}
      </select>
      <p className="text-muted-foreground text-xs">
        {t("posts.feeds.form.signatureHelp")}
      </p>
    </div>
  )
}
