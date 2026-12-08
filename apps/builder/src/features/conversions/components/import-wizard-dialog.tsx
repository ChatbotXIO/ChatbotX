"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { useWorkspaceId } from "@/hooks/routing"
import { startConversionImportAction } from "../actions/import"
import { useInvalidateImports } from "../hooks/use-conversions"
import { useConversionImport } from "../hooks/use-sources"
import { disabledReasonFor } from "../lib/access"
import { type ImportBlocker, importBlockerFor } from "../lib/import-blockers"
import { mappingIssue } from "../lib/import-mapping"
import { importOutcome } from "../lib/import-progress"
import {
  type ImportRefusal,
  importRefusalMessageKey,
} from "../lib/import-refusal"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"
import { ImportFileStep, type UploadedImportFile } from "./import-file-step"
import { ImportMappingStep, type ImportSettings } from "./import-mapping-step"
import { ImportPreviewStep } from "./import-preview-step"

const STEPS = ["file", "map", "preview"] as const
type Step = (typeof STEPS)[number]

const stepTitleKey = {
  file: "conversions.imports.steps.file",
  map: "conversions.imports.steps.map",
  preview: "conversions.imports.steps.preview",
} as const satisfies Record<Step, string>

const blockerKey = {
  destinationBusy: "conversions.imports.blockers.destinationBusy",
  workspaceBusy: "conversions.imports.blockers.workspaceBusy",
} as const satisfies Record<ImportBlocker, string>

type ImportWizardDialogProps = {
  /** The imports the list knows, so a busy destination or workspace is told before anything is uploaded. */
  imports: Parameters<typeof importBlockerFor>[0]
  onClose: () => void
}

const emptySettings = (): ImportSettings => ({
  columnMap: {},
  defaultEvent: "",
  currency: "",
  allowDuplicates: false,
})

/**
 * A conversion import in three steps: where and which file, which column is which,
 * then a preview that stores and sends nothing before the real run.
 */
export function ImportWizardDialog({
  imports,
  onClose,
}: ImportWizardDialogProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const invalidate = useInvalidateImports()
  const reason = disabledReasonFor(access, "import")
  const [step, setStep] = useState<Step>("file")
  const [destinationKey, setDestinationKey] = useState<string | null>(null)
  const [file, setFile] = useState<UploadedImportFile | null>(null)
  const [settings, setSettings] = useState<ImportSettings>(emptySettings)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [previewFailed, setPreviewFailed] = useState(false)

  // What the import is: the one description the preview, the sample test and the run all send.
  const importRequest =
    file && destinationKey
      ? {
          fileId: file.fileId,
          destinationKey,
          columnMap: settings.columnMap,
          event: settings.columnMap.eventName
            ? undefined
            : settings.defaultEvent || undefined,
          currency: settings.currency || undefined,
          allowDuplicates: settings.allowDuplicates,
        }
      : null

  // A refusal comes back as data, worded here; any other failure is `onError`.
  const [refusal, setRefusal] = useState<ImportRefusal | null>(null)
  const preview = useAction(
    startConversionImportAction.bind(null, workspaceId),
    {
      onSuccess: ({ data }) => {
        if (data?.success) {
          setPreviewFailed(false)
          setPreviewId(data.data.importId)
          invalidate()
        } else if (data) {
          setRefusal(data.refusal)
          setPreviewFailed(true)
        }
      },
      onError: () => setPreviewFailed(true),
    },
  )
  const run = useAction(startConversionImportAction.bind(null, workspaceId), {
    onSuccess: ({ data }) => {
      if (data?.success) {
        toast.success(t("conversions.imports.started"))
        invalidate()
        onClose()
      } else if (data) {
        setRefusal(data.refusal)
      }
    },
    onError: () => toast.error(t("conversions.error.actionFailed")),
  })

  const startPreview = () => {
    if (importRequest) {
      setPreviewId(null)
      setPreviewFailed(false)
      setRefusal(null)
      preview.execute({ ...importRequest, dryRun: true })
    }
  }

  const issue = mappingIssue(settings.columnMap, settings.defaultEvent)
  const blocker = importBlockerFor(imports, destinationKey)
  const canLeaveFile = file !== null && destinationKey !== null
  // The run can start only once the preview has finished and found nothing wrong with the file as a whole.
  const previewItem = useConversionImport(previewId).data
  const previewDone = previewItem?.status === "completed"
  // A preview that would send nothing leaves nothing to start.
  const nothingToSend =
    previewItem?.status === "completed" &&
    importOutcome(previewItem.countsByReason).sent === 0

  // A different file has other columns: its mapping and preview start over. The same file
  // (Back from the map) keeps what the seller edited.
  const replaceFile = (uploaded: UploadedImportFile | null) => {
    if (uploaded?.fileId !== file?.fileId) {
      setSettings(emptySettings())
      setPreviewId(null)
      setPreviewFailed(false)
      setRefusal(null)
    }
    setFile(uploaded)
  }

  const next = () => {
    if (step === "file" && file) {
      // The columns recognised by name start the mapping; the seller corrects the rest.
      setSettings((current) => ({
        ...current,
        columnMap:
          Object.keys(current.columnMap).length > 0
            ? current.columnMap
            : file.suggestedColumnMap,
      }))
      setStep("map")
    } else if (step === "map") {
      setStep("preview")
      startPreview()
    }
  }

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("conversions.imports.new")}</DialogTitle>
          <DialogDescription>
            {t("conversions.send.stepOf", {
              step: STEPS.indexOf(step) + 1,
              total: STEPS.length,
              name: t(stepTitleKey[step]),
            })}
          </DialogDescription>
        </DialogHeader>

        {step === "file" ? (
          <ImportFileStep
            destinationKey={destinationKey}
            disabled={reason !== null}
            file={file}
            onDestinationChange={setDestinationKey}
            onFile={replaceFile}
          />
        ) : null}
        {step === "map" && file ? (
          <ImportMappingStep
            disabled={reason !== null}
            headers={file.headers}
            issue={issue}
            onChange={setSettings}
            settings={settings}
          />
        ) : null}
        {step === "preview" ? (
          <ImportPreviewStep
            onRetry={startPreview}
            previewId={previewId}
            sampleRequest={importRequest}
            startFailed={previewFailed}
          />
        ) : null}

        {blocker ? (
          <p className="text-destructive text-sm" role="alert">
            {t(blockerKey[blocker])}
          </p>
        ) : null}
        {step === "preview" && nothingToSend ? (
          <p className="text-muted-foreground text-sm" role="status">
            {t("conversions.imports.preview.nothingToSend")}
          </p>
        ) : null}
        {refusal ? (
          <p className="text-destructive text-sm" role="alert">
            {t(importRefusalMessageKey[refusal])}
          </p>
        ) : null}
        <DialogFooter className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-end">
          <DisabledReasonHint reason={reason} />
          {step === "file" ? (
            <Button onClick={onClose} type="button" variant="outline">
              {t("actions.cancel")}
            </Button>
          ) : (
            <Button
              disabled={run.isPending}
              onClick={() => setStep(step === "preview" ? "map" : "file")}
              type="button"
              variant="outline"
            >
              {t("actions.back")}
            </Button>
          )}
          {step === "preview" ? (
            <Button
              disabled={
                reason !== null ||
                blocker !== null ||
                !previewDone ||
                nothingToSend ||
                run.isPending
              }
              onClick={() => {
                if (importRequest) {
                  setRefusal(null)
                  run.execute({ ...importRequest, dryRun: false })
                }
              }}
              type="button"
            >
              {run.isPending ? <Loader2Icon className="animate-spin" /> : null}
              {t("conversions.imports.start")}
            </Button>
          ) : (
            <Button
              disabled={
                reason !== null ||
                (step === "file" ? !canLeaveFile : issue !== null)
              }
              onClick={next}
              type="button"
            >
              {t(
                step === "file"
                  ? "actions.next"
                  : "conversions.imports.previewButton",
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
