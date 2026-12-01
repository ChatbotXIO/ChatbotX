import { type UseMutationOptions, useMutation } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useRef, useState } from "react"
import { toast } from "sonner"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"
import {
  type MetaBusinessAgentSection,
  useInvalidateMetaBusinessAgent,
} from "./use-invalidate-meta-business-agent"

type KnowledgeDraftOptions<
  TDraft,
  TCreate,
  TCreated,
  TUpdate,
  TUpdated,
  TRemove,
  TRemoved,
> = {
  /** What "Add" opens. */
  emptyDraft: TDraft
  section: Extract<MetaBusinessAgentSection, "faqs" | "instructions">
  create: UseMutationOptions<TCreated, Error, TCreate>
  update: UseMutationOptions<TUpdated, Error, TUpdate>
  remove: UseMutationOptions<TRemoved, Error, TRemove>
  /** The id of the item a delete was submitted for. */
  removedId: (variables: TRemove) => string
  /** Overrides the default translated message of a failure. */
  errorText?: (failure: Error) => string | null
  onOpenChange: (open: boolean) => void
}

/**
 * The draft/save machinery shared by the FAQ and instruction dialogs: one
 * open draft, its create/update/delete mutations (each saved to Meta right
 * away) and the rules for which finished request may touch the draft.
 */
export function useKnowledgeDraft<
  TDraft extends { id: string | null },
  TCreate,
  TCreated,
  TUpdate,
  TUpdated,
  TRemove,
  TRemoved,
>({
  section,
  emptyDraft,
  create: createOptions,
  update: updateOptions,
  remove: removeOptions,
  removedId,
  errorText,
  onOpenChange,
}: KnowledgeDraftOptions<
  TDraft,
  TCreate,
  TCreated,
  TUpdate,
  TUpdated,
  TRemove,
  TRemoved
>) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const [draft, setDraft] = useState<TDraft | null>(null)
  // Latest draft for the mutation callbacks, which can fire after later renders.
  const draftRef = useRef(draft)
  draftRef.current = draft
  const [error, setError] = useState<string | null>(null)
  // Bumped whenever the draft is replaced or discarded (not on typing), so a
  // finished save only clears the draft it was submitted from.
  const draftGeneration = useRef(0)
  const submittedGeneration = useRef<number | null>(null)

  const replaceDraft = (next: TDraft | null) => {
    draftGeneration.current += 1
    setDraft(next)
    setError(null)
  }
  const failureMessage = (failure: Error) =>
    errorText?.(failure) ?? errorMessage(failure)
  const onSaved = async () => {
    await invalidate(section)
    if (submittedGeneration.current === draftGeneration.current) {
      replaceDraft(null)
    }
    toast.success(t("messages.savedSuccessfully"))
  }
  // A failed write belongs under the draft it started from; once the user
  // moved on, a toast keeps it visible without attaching it to another form.
  // The list is refreshed too: a failed write may still have changed Meta.
  const reportFailure = async (
    failure: Error,
    startedGeneration: number | null,
  ) => {
    if (startedGeneration === draftGeneration.current) {
      setError(failureMessage(failure))
    } else {
      toast.error(failureMessage(failure))
    }
    await invalidate(section)
  }
  const onSaveError = (failure: Error) =>
    reportFailure(failure, submittedGeneration.current)
  const create = useMutation({
    ...createOptions,
    onSuccess: onSaved,
    onError: onSaveError,
  })
  const update = useMutation({
    ...updateOptions,
    onSuccess: onSaved,
    onError: onSaveError,
  })
  const remove = useMutation({
    ...removeOptions,
    onSuccess: async (_result, variables) => {
      await invalidate(section)
      // Only the deleted item's own draft (and its error) goes; another open
      // draft keeps its text and its error.
      if (draftRef.current?.id === removedId(variables)) {
        replaceDraft(null)
      }
      toast.success(t("messages.savedSuccessfully"))
    },
    // The generation each delete started in, so a late failure after the
    // dialog closed or moved to another draft is a toast, not a stale alert.
    onMutate: () => draftGeneration.current,
    onError: (failure, _variables, startedGeneration) =>
      reportFailure(failure, startedGeneration ?? null),
  })

  return {
    draft,
    error,
    isBusy: create.isPending || update.isPending || remove.isPending,
    create,
    update,
    remove,
    replaceDraft,
    startNew: () => replaceDraft(emptyDraft),
    close: () => replaceDraft(null),
    edit: (patch: Partial<TDraft>) =>
      setDraft((current) => (current ? { ...current, ...patch } : current)),
    /** Runs `send` with the open draft and remembers which draft it came from. */
    submit: (send: (current: TDraft) => void) => {
      if (!draftRef.current) {
        return
      }
      submittedGeneration.current = draftGeneration.current
      send(draftRef.current)
    },
    handleOpenChange: (next: boolean) => {
      if (!next) {
        replaceDraft(null)
      }
      onOpenChange(next)
    },
  }
}
