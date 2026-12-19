"use client"

import { platformAiSuggestedModels } from "@chatbotx.io/ai/models"
import type {
  PlatformAiCapability,
  PlatformAiCatalogEntry,
} from "@chatbotx.io/business/ai-platform/client"
import type { PlatformAiProvider } from "@chatbotx.io/database/partials"
import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { Loader2Icon, SparklesIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { addAiPlatformSuggestedModelsAction } from "../../actions/add-suggested-models.action"
import type { AiPlatformScopeKind } from "../../schema/action"

const capabilityKeys = {
  chat: "aiPlatform.capabilities.chat",
  imageInput: "aiPlatform.capabilities.imageInput",
  fileInput: "aiPlatform.capabilities.fileInput",
  imageGenerate: "aiPlatform.capabilities.imageGenerate",
  imageEdit: "aiPlatform.capabilities.imageEdit",
  speechToText: "aiPlatform.capabilities.speechToText",
  textToSpeech: "aiPlatform.capabilities.textToSpeech",
  embedding: "aiPlatform.capabilities.embedding",
} as const satisfies Record<PlatformAiCapability, string>

/**
 * Lists the models this provider is suggested with and adds the ones the
 * admin ticks. Nothing is added without a pick; a model already in the list is
 * shown as added. Only ids are sent: the server owns the suggestions.
 */
export function SuggestModelsDialog({
  scopeKind,
  provider,
  entries,
  disabled,
}: {
  scopeKind: AiPlatformScopeKind
  provider: PlatformAiProvider
  entries: PlatformAiCatalogEntry[]
  disabled: boolean
}) {
  const t = useTranslations()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string>()
  const { execute, isPending } = useAction(
    addAiPlatformSuggestedModelsAction.bind(null, scopeKind),
    {
      onSuccess: () => {
        toast.success(t("messages.savedSuccessfully"))
        setOpen(false)
        router.refresh()
      },
      onError: ({ error: actionError }) =>
        setError(
          actionError.serverError ?? t("aiPlatform.models.suggestFailed"),
        ),
    },
  )

  const suggestions = platformAiSuggestedModels[provider]
  const existing = new Set(entries.map((entry) => entry.model))
  const addable = suggestions.filter(
    (suggestion) => !existing.has(suggestion.model),
  )
  const selectedCount = addable.filter((suggestion) =>
    selected.has(suggestion.model),
  ).length
  const allSelected = addable.length > 0 && selectedCount === addable.length

  const openDialog = () => {
    setError(undefined)
    // Everything not added yet starts ticked: the suggestions are the minimum.
    setSelected(new Set(addable.map((suggestion) => suggestion.model)))
    setOpen(true)
  }

  return (
    <>
      <Button
        disabled={disabled}
        onClick={openDialog}
        size="sm"
        type="button"
        variant="outline"
      >
        <SparklesIcon className="size-4" />
        {t("aiPlatform.models.suggest")}
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t("aiPlatform.models.suggestTitle")}</DialogTitle>
            <DialogDescription>
              {t("aiPlatform.models.suggestDescription")}
            </DialogDescription>
          </DialogHeader>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {addable.length === 0 && (
            <p className="text-muted-foreground text-sm">
              {t("aiPlatform.models.suggestNone")}
            </p>
          )}
          <div className="min-h-0 overflow-auto rounded-md border">
            <Table>
              <TableHeader className="sticky top-0 z-10 bg-background">
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label={t("actions.selectAll")}
                      checked={allSelected}
                      disabled={addable.length === 0}
                      indeterminate={selectedCount > 0 && !allSelected}
                      onCheckedChange={(checked) =>
                        setSelected(
                          checked
                            ? new Set(addable.map((entry) => entry.model))
                            : new Set(),
                        )
                      }
                    />
                  </TableHead>
                  <TableHead>{t("aiPlatform.models.model")}</TableHead>
                  <TableHead>{t("aiPlatform.models.suggestUse")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {suggestions.map((suggestion) => {
                  const added = existing.has(suggestion.model)
                  return (
                    <TableRow key={suggestion.model}>
                      <TableCell>
                        <Checkbox
                          aria-label={suggestion.name}
                          checked={added || selected.has(suggestion.model)}
                          disabled={added}
                          onCheckedChange={(checked) =>
                            setSelected((current) => {
                              const next = new Set(current)
                              if (checked) {
                                next.add(suggestion.model)
                              } else {
                                next.delete(suggestion.model)
                              }
                              return next
                            })
                          }
                        />
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col gap-0.5">
                          <span className="font-medium">{suggestion.name}</span>
                          <span className="font-mono text-muted-foreground text-xs">
                            {suggestion.model}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1">
                          {suggestion.capabilities.map((capability) => (
                            <Badge key={capability} variant="outline">
                              {t(capabilityKeys[capability])}
                            </Badge>
                          ))}
                          {added && (
                            <Badge variant="secondary">
                              {t("aiPlatform.models.suggestAdded")}
                            </Badge>
                          )}
                        </div>
                        {suggestion.suggestedDefaultFor && !added && (
                          <p className="mt-1 text-muted-foreground text-xs">
                            {t("aiPlatform.models.suggestDefaultFor", {
                              capabilities: suggestion.suggestedDefaultFor
                                .map((capability) =>
                                  t(capabilityKeys[capability]),
                                )
                                .join(", "),
                            })}
                          </p>
                        )}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
          <DialogFooter>
            <Button
              onClick={() => setOpen(false)}
              type="button"
              variant="outline"
            >
              {t("actions.cancel")}
            </Button>
            <Button
              disabled={isPending || selectedCount === 0}
              onClick={() => {
                setError(undefined)
                execute({
                  provider,
                  models: addable
                    .filter((suggestion) => selected.has(suggestion.model))
                    .map((suggestion) => suggestion.model),
                })
              }}
              type="button"
            >
              {isPending && <Loader2Icon className="size-4 animate-spin" />}
              {t("aiPlatform.models.suggestAdd", { count: selectedCount })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
