"use client"

import { supportedCapabilities } from "@chatbotx.io/business/ai-platform/client"
import {
  type PlatformAiProvider,
  platformAiCapabilities,
  platformAiModelIdSchema,
  platformAiModelNameSchema,
  platformAiProviderModelSchema,
} from "@chatbotx.io/database/partials"
import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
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
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Loader2Icon, PlusIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useId, useState } from "react"
import { toast } from "sonner"
import { addAiPlatformModelAction } from "../../actions/add-model.action"
import { capabilityKeys } from "../../lib/model-types"
import type { AiPlatformScopeKind } from "../../schema/action"

/** What a model added by hand can do. Embedding comes from the suggestions only. */
const addableCapabilities = platformAiCapabilities.exclude([
  "embedding",
]).options
type AddableCapability = (typeof addableCapabilities)[number]

/** Adds one model by hand: its id (fixed once created), name, provider key and abilities. */
export function AddModelDialog({
  scopeKind,
  provider,
  disabled,
}: {
  scopeKind: AiPlatformScopeKind
  provider: PlatformAiProvider
  disabled: boolean
}) {
  const t = useTranslations()
  const router = useRouter()
  const idField = useId()
  const nameField = useId()
  const keyField = useId()
  const [open, setOpen] = useState(false)
  const [model, setModel] = useState("")
  const [name, setName] = useState("")
  const [providerModel, setProviderModel] = useState("")
  const [keyTouched, setKeyTouched] = useState(false)
  const [capabilities, setCapabilities] = useState<AddableCapability[]>([
    "chat",
  ])
  const [error, setError] = useState<string>()
  const { execute, isPending } = useAction(
    addAiPlatformModelAction.bind(null, scopeKind),
    {
      onSuccess: () => {
        toast.success(t("messages.savedSuccessfully"))
        setOpen(false)
        router.refresh()
      },
      onError: ({ error: actionError }) =>
        setError(actionError.serverError ?? t("aiPlatform.models.addFailed")),
    },
  )

  const reset = () => {
    setModel("")
    setName("")
    setProviderModel("")
    setKeyTouched(false)
    setCapabilities(["chat"])
    setError(undefined)
  }

  const submit = () => {
    const valid =
      platformAiModelIdSchema.safeParse(model).success &&
      platformAiModelNameSchema.safeParse(name).success &&
      platformAiProviderModelSchema.safeParse(providerModel).success &&
      supportedCapabilities(provider, capabilities, providerModel)
    if (!valid) {
      setError(t("aiPlatform.models.invalidIdentity"))
      return
    }
    setError(undefined)
    execute({ provider, model, name, providerModel, capabilities })
  }

  return (
    <>
      <Button
        disabled={disabled}
        onClick={() => {
          reset()
          setOpen(true)
        }}
        size="sm"
        type="button"
        variant="outline"
      >
        <PlusIcon className="size-4" />
        {t("aiPlatform.models.addModel")}
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("aiPlatform.models.addTitle")}</DialogTitle>
            <DialogDescription>
              {t("aiPlatform.models.addDescription")}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={idField}>{t("aiPlatform.models.addId")}</Label>
              <Input
                autoComplete="off"
                className="font-mono"
                id={idField}
                maxLength={200}
                onChange={(event) => {
                  setModel(event.target.value)
                  if (!keyTouched) {
                    setProviderModel(event.target.value)
                  }
                }}
                value={model}
              />
              <p className="text-muted-foreground text-xs">
                {t("aiPlatform.models.addIdHint")}
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={nameField}>
                {t("aiPlatform.models.addName")}
              </Label>
              <Input
                id={nameField}
                maxLength={120}
                onChange={(event) => setName(event.target.value)}
                value={name}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={keyField}>{t("aiPlatform.models.addKey")}</Label>
              <Input
                autoComplete="off"
                className="font-mono"
                id={keyField}
                maxLength={200}
                onChange={(event) => {
                  setKeyTouched(true)
                  setProviderModel(event.target.value)
                }}
                value={providerModel}
              />
              <p className="text-muted-foreground text-xs">
                {t("aiPlatform.models.addKeyHint")}
              </p>
            </div>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 font-medium text-sm">
                {t("aiPlatform.models.addCapabilities")}
              </legend>
              <div className="grid grid-cols-2 gap-2">
                {addableCapabilities
                  .filter((capability) =>
                    supportedCapabilities(provider, [capability]),
                  )
                  .map((capability) => (
                    <div className="flex items-center gap-2" key={capability}>
                      <Checkbox
                        checked={capabilities.includes(capability)}
                        disabled={
                          !(
                            capabilities.includes(capability) ||
                            supportedCapabilities(
                              provider,
                              [...capabilities, capability],
                              providerModel,
                            )
                          )
                        }
                        id={`${idField}-${capability}`}
                        onCheckedChange={(checked) =>
                          setCapabilities((current) =>
                            checked
                              ? [...current, capability]
                              : current.filter((own) => own !== capability),
                          )
                        }
                      />
                      <Label htmlFor={`${idField}-${capability}`}>
                        {t(capabilityKeys[capability])}
                      </Label>
                    </div>
                  ))}
              </div>
            </fieldset>
          </div>
          <DialogFooter>
            <Button
              onClick={() => setOpen(false)}
              type="button"
              variant="outline"
            >
              {t("actions.cancel")}
            </Button>
            <Button disabled={isPending} onClick={submit} type="button">
              {isPending && <Loader2Icon className="size-4 animate-spin" />}
              {t("aiPlatform.models.addSubmit")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
