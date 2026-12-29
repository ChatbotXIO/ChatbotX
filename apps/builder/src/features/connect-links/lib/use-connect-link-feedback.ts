import { ORPCError } from "@orpc/client"
import { useQueryClient } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"

/** Every failure the dialog knows, as the sentence a person reads. The server's English message is never shown. */
const ERROR_KEY_BY_CODE = {
  connectLinkBundleStale: "errorStale",
  connectLinkBundleLimitReached: "errorLimitReached",
  connectLinkNoChannelAvailable: "errorNoChannel",
  connectLinkUnavailable: "errorUnavailable",
  connectLinkProviderNotConnectable: "errorProviderNotConnectable",
  connectLinkIssuerNotAdmin: "errorNotAdmin",
  notFound: "errorNotFound",
} as const

type KnownErrorCode = keyof typeof ERROR_KEY_BY_CODE

const isKnownErrorCode = (code: string): code is KnownErrorCode =>
  code in ERROR_KEY_BY_CODE

/** The link may have changed or gone elsewhere: what is on screen must be read again. */
const STALE_ERROR_CODES: ReadonlySet<string> = new Set<KnownErrorCode>([
  "connectLinkBundleStale",
  "connectLinkUnavailable",
  "connectLinkProviderNotConnectable",
  "notFound",
])

export const connectLinkErrorKey = (error: unknown) =>
  error instanceof ORPCError && isKnownErrorCode(error.code)
    ? ERROR_KEY_BY_CODE[error.code]
    : "errorGeneric"

/** Reads the list and the open link again (invariant 21: a mutation never leaves the query cache behind). */
export const useInvalidateConnectLinks = () => {
  const queryClient = useQueryClient()
  return () =>
    queryClient.invalidateQueries({
      queryKey: orpc.connectLinkBundlesAPI.key(),
    })
}

/** Tells the person what went wrong, and reloads the screen when it shows an out-of-date link. */
export const useReportConnectLinkError = () => {
  const t = useTranslations("connectLinkDialog")
  const invalidate = useInvalidateConnectLinks()
  return (error: unknown) => {
    toast.error(t(connectLinkErrorKey(error)))
    if (error instanceof ORPCError && STALE_ERROR_CODES.has(error.code)) {
      return invalidate()
    }
  }
}
