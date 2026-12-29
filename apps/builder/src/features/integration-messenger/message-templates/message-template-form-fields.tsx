"use client"

import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import {
  FormField,
  FormItem,
  FormMessage,
} from "@chatbotx.io/ui/components/ui/form"
import {
  AppWindowIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  ImageIcon,
  MessageSquareIcon,
  PhoneIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useMemo, useState } from "react"
import { useFieldArray, useFormContext, useWatch } from "react-hook-form"
import { MediaLibraryTrigger } from "@/features/media-library/components/media-library-trigger"
import { MiniAppSelect } from "@/features/mini-apps/components/mini-app-select"
import { TextWithVariablesField } from "./components/text-with-variables-field"
import {
  extractPlaceholders,
  type UpdateMessengerMessageTemplateRequest,
} from "./schema/mutation"

export type UploadedImage = {
  name: string
  url: string
}

type ButtonType =
  UpdateMessengerMessageTemplateRequest["buttons"][number]["type"]

const headerTypeOptions = [
  { labelKey: "none", value: "none" },
  { labelKey: "text", value: "text" },
  { labelKey: "textAndImage", value: "text_and_image" },
] as const

const buttonTypes: { type: ButtonType; labelKey: string }[] = [
  { type: "POSTBACK", labelKey: "postback" },
  { type: "PHONE_NUMBER", labelKey: "callPhoneNumber" },
  { type: "URL", labelKey: "visitWebsite" },
  { type: "MINI_APP", labelKey: "openMiniApp" },
]

const buttonTypeIcons = {
  POSTBACK: MessageSquareIcon,
  PHONE_NUMBER: PhoneIcon,
  URL: ExternalLinkIcon,
  MINI_APP: AppWindowIcon,
} as const

function TemplateButtonFields({
  index,
  onRemove,
  workspaceId,
}: {
  index: number
  onRemove: () => void
  workspaceId: string
}) {
  const t = useTranslations()
  const form = useFormContext<UpdateMessengerMessageTemplateRequest>()
  const type = useWatch({
    control: form.control,
    name: `buttons.${index}.type`,
  }) as ButtonType | undefined
  const url =
    (useWatch({
      control: form.control,
      name: `buttons.${index}.url`,
    }) as string | undefined) ?? ""
  const variables =
    (useWatch({
      control: form.control,
      name: `buttons.${index}.variables`,
    }) as string[] | undefined) ?? []
  const urlVariableKeys = useMemo(() => extractPlaceholders(url), [url])

  useEffect(() => {
    if (type !== "URL") {
      return
    }

    const nextVariables = urlVariableKeys.map(
      (_key, variableIndex) => variables[variableIndex] ?? "",
    )

    if (
      nextVariables.length !== variables.length ||
      nextVariables.some(
        (variable, variableIndex) => variable !== variables[variableIndex],
      )
    ) {
      form.setValue(`buttons.${index}.variables`, nextVariables, {
        shouldDirty: true,
        shouldValidate: true,
      })
    }
  }, [form, index, type, urlVariableKeys, variables])

  const selectedButtonType = buttonTypes.find((item) => item.type === type)
  const ButtonTypeIcon = type ? buttonTypeIcons[type] : MessageSquareIcon

  return (
    <div className="space-y-3 rounded-md border p-3">
      <div className="flex items-center justify-between gap-3 border-b pb-3">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
            <ButtonTypeIcon className="size-4" />
          </div>
          <div className="min-w-0">
            <div className="text-muted-foreground text-xs">
              {t("messenger.messageTemplate.create.buttonType")}
            </div>
            <div className="truncate font-medium text-sm">
              {selectedButtonType
                ? t(
                    `messenger.messageTemplate.create.${selectedButtonType.labelKey}`,
                  )
                : null}
            </div>
          </div>
        </div>
        <Button
          aria-label={t("actions.delete")}
          className="shrink-0"
          onClick={onRemove}
          size="icon"
          type="button"
          variant="ghost"
        >
          <Trash2Icon className="size-4" />
        </Button>
      </div>

      <InputField
        label={t("messenger.messageTemplate.create.buttonText")}
        name={`buttons.${index}.title`}
        required
      />

      {type === "PHONE_NUMBER" && (
        <InputField
          label={t("fields.phoneNumber.label")}
          name={`buttons.${index}.phoneNumber`}
          required
        />
      )}

      {type === "MINI_APP" && (
        <MiniAppSelect
          name={`buttons.${index}.miniAppId`}
          workspaceId={workspaceId}
        />
      )}

      {type === "URL" && (
        <div className="space-y-3">
          <InputField
            label={t("fields.url.label")}
            name={`buttons.${index}.url`}
            required
          />
          {urlVariableKeys.map((key, variableIndex) => (
            <InputField
              key={key}
              label={key}
              name={`buttons.${index}.variables.${variableIndex}`}
              required
            />
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * The component fields of a template (header, body, buttons): the part of the
 * create form that editing keeps. Reads the surrounding react-hook-form.
 */
export function MessageTemplateFormFields({
  workspaceId,
  initialImage = null,
}: {
  workspaceId: string
  /** The header image already on the template, when editing one. */
  initialImage?: UploadedImage | null
}) {
  const t = useTranslations()
  const form = useFormContext<UpdateMessengerMessageTemplateRequest>()
  const [uploadedImage, setUploadedImage] = useState<UploadedImage | null>(
    initialImage,
  )
  // A stored Meta link may have expired: its preview then falls back to the
  // placeholder (the template keeps the image all the same).
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string | null>(null)
  const previewFailed =
    uploadedImage !== null && failedPreviewUrl === uploadedImage.url
  const headerType = form.watch("headerType")
  const {
    fields: buttons,
    append: appendButton,
    remove: removeButton,
  } = useFieldArray({ control: form.control, name: "buttons" })
  const headerOptions = useMemo(
    () =>
      headerTypeOptions.map((option) => ({
        value: option.value,
        label: t(`messenger.messageTemplate.create.${option.labelKey}`),
      })),
    [t],
  )

  return (
    <>
      <div className="space-y-4">
        <SelectField
          label={t("messenger.messageTemplate.create.headerType")}
          name="headerType"
          options={headerOptions}
          required
        />

        {headerType !== "none" && (
          <TextWithVariablesField
            label={t("messenger.messageTemplate.create.header")}
            maxVariables={1}
            name="headerText"
            variablesName="headerVariables"
          />
        )}

        {headerType === "text_and_image" && (
          <FormField
            control={form.control}
            name="headerImageUrl"
            render={() => (
              <FormItem>
                <div className="flex items-center gap-4 rounded-md border border-dashed bg-muted/30 p-3">
                  <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-background">
                    {uploadedImage && !previewFailed ? (
                      <>
                        {/* biome-ignore lint/performance/noImgElement: uploaded S3 preview may use arbitrary configured storage domains. */}
                        {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: onError only swaps the preview for a placeholder when the image cannot load; the image is not interactive. */}
                        <img
                          alt={t("messenger.messageTemplate.create.image")}
                          className="size-full object-cover"
                          height={64}
                          onError={() => setFailedPreviewUrl(uploadedImage.url)}
                          src={uploadedImage.url}
                          width={64}
                        />
                      </>
                    ) : (
                      <ImageIcon className="size-6 text-muted-foreground" />
                    )}
                  </div>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="truncate font-medium text-sm">
                      {uploadedImage?.name ??
                        t("messenger.messageTemplate.create.noImageSelected")}
                    </div>
                    <div className="text-muted-foreground text-xs">
                      {previewFailed && uploadedImage?.url === initialImage?.url
                        ? t("messenger.messageTemplate.create.imageKept")
                        : t("messenger.messageTemplate.create.imageHint")}
                    </div>
                  </div>

                  <MediaLibraryTrigger
                    onSelect={(file) => {
                      form.setValue("headerImageUrl", file.url, {
                        shouldDirty: true,
                        shouldValidate: true,
                      })
                      setUploadedImage({
                        name: file.name,
                        url: file.url,
                      })
                    }}
                    workspaceId={workspaceId}
                  >
                    <Button size="sm" type="button" variant="outline">
                      <ImageIcon className="size-4" />
                      {t("messenger.messageTemplate.create.image")}
                    </Button>
                  </MediaLibraryTrigger>
                </div>
                <FormMessage />
              </FormItem>
            )}
          />
        )}
      </div>

      <TextWithVariablesField
        label={t("messenger.messageTemplate.create.body")}
        maxVariables={15}
        name="body"
        variablesLayout="stack"
        variablesName="bodyVariables"
      />

      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="font-medium text-sm">
            {t("messenger.messageTemplate.create.buttons")}
          </div>
          {buttons.length < 3 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button size="sm" type="button" variant="secondary">
                    <PlusIcon className="size-4" />
                    {t("messenger.messageTemplate.create.addButton")}
                    <ChevronDownIcon className="size-4" />
                  </Button>
                }
              />
              <DropdownMenuContent align="end">
                {buttonTypes.map((buttonType) => (
                  <DropdownMenuItem
                    key={buttonType.type}
                    onClick={() => {
                      if (buttonType.type === "URL") {
                        appendButton({
                          type: "URL",
                          title: "",
                          url: "",
                          variables: [],
                        })
                        return
                      }

                      if (buttonType.type === "MINI_APP") {
                        appendButton({
                          type: "MINI_APP",
                          title: "",
                          miniAppId: "",
                        })
                        return
                      }

                      if (buttonType.type === "PHONE_NUMBER") {
                        appendButton({
                          type: "PHONE_NUMBER",
                          title: "",
                          phoneNumber: "",
                        })
                        return
                      }

                      appendButton({
                        type: "POSTBACK",
                        title: "",
                      })
                    }}
                  >
                    {(() => {
                      const Icon = buttonTypeIcons[buttonType.type]
                      return <Icon className="size-4" />
                    })()}
                    {t(
                      `messenger.messageTemplate.create.${buttonType.labelKey}`,
                    )}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {buttons.map((button, index) => (
          <TemplateButtonFields
            index={index}
            key={button.id}
            onRemove={() => removeButton(index)}
            workspaceId={workspaceId}
          />
        ))}
      </div>
    </>
  )
}
