import { toast } from "sonner"

/** One error toast for every action's server error. */
export const showServerError = ({
  error,
}: {
  error: { serverError?: string }
}) => {
  if (error.serverError) {
    toast.error(error.serverError)
  }
}

/** The vendor's own error code when it sent one, else the failure reason. */
export const failureReason = (
  data: { status: string; reason?: string; detail?: string } | undefined,
): string =>
  data?.status === "failed"
    ? (data.detail ?? data.reason ?? "unknown")
    : "unknown"
