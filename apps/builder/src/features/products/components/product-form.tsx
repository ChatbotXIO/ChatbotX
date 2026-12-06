"use client"

import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { InputNumberField } from "@chatbotx.io/ui/components/form/input-number-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { TextareaField } from "@chatbotx.io/ui/components/form/textarea-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
} from "@chatbotx.io/ui/components/ui/form"
import { ChevronDownIcon, ChevronUpIcon, Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import type { BaseSyntheticEvent } from "react"
import { useMemo, useState } from "react"
import { type UseFormReturn, useWatch } from "react-hook-form"
import { PublicUrlSection } from "@/components/public-url-section"
import { LockedContent } from "@/features/templates/components/locked-editor"
import { PRICE_INPUT_PROPS, PRODUCT_CURRENCIES } from "../constants"
import type { ProductFormRequest } from "../schema/action"
import { ProductImagesSection } from "./product-images-section"
import { ProductMoreOptionsSection } from "./product-more-options-section"
import { ProductVariantsSection } from "./product-variants-section"

type ProductFormProps = {
  workspaceId: string
  form: UseFormReturn<ProductFormRequest>
  handleSubmitWithAction: (event?: BaseSyntheticEvent) => void | Promise<void>
  isEdit?: boolean
  /** Only ever set on an existing product that has been synced with Meta. */
  metaCatalogId?: string | null
  /**
   * An existing product's shop page for a flow button, short
   * (`{{shop_code:…}}` filled per contact), shown like a Mini App's Public URL.
   */
  publicUrl?: string | null
  /** The same page in full (`{{shop_token}}` signed per contact). */
  fullPublicUrl?: string | null
}

export function ProductForm({
  workspaceId,
  form,
  handleSubmitWithAction,
  isEdit = false,
  metaCatalogId = null,
  publicUrl = null,
  fullPublicUrl = null,
}: ProductFormProps) {
  const t = useTranslations()
  const router = useRouter()
  const [showMoreOptions, setShowMoreOptions] = useState(isEdit)

  const inventoryPolicyOptions = useMemo(
    () => [
      { value: "dont_track", label: t("products.inventoryPolicy.dont_track") },
      { value: "track", label: t("products.inventoryPolicy.track") },
    ],
    [t],
  )

  const currencyOptions = useMemo(
    () => PRODUCT_CURRENCIES.map((code) => ({ value: code, label: code })),
    [],
  )

  const longDescription =
    useWatch({ control: form.control, name: "longDescription" }) ?? ""
  const inventoryPolicy = useWatch({
    control: form.control,
    name: "inventoryPolicy",
  })

  return (
    <div className="flex min-h-screen flex-col bg-muted/20">
      <Form {...form}>
        <form
          className="mx-auto w-full max-w-3xl space-y-6 px-6 py-8"
          id="product-form"
          onSubmit={handleSubmitWithAction}
        >
          {/* Basic Info */}
          <LockedContent>
            <Card>
              <CardContent className="space-y-4 pt-6">
                <InputField
                  label={t("fields.name.label")}
                  name="name"
                  placeholder={t("fields.name.placeholder")}
                  required
                />
                <InputField
                  label={t("products.fields.shortDescription.label")}
                  name="shortDescription"
                />
                <div className="space-y-1">
                  <TextareaField
                    label={t("products.fields.longDescription.label")}
                    name="longDescription"
                  />
                  <p className="text-end text-muted-foreground text-xs">
                    {longDescription.length}/840
                  </p>
                </div>
              </CardContent>
            </Card>
          </LockedContent>
          {/* Pricing */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                {t("products.sections.pricing")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <LockedContent>
                <div className="grid grid-cols-3 gap-4">
                  <InputNumberField
                    {...PRICE_INPUT_PROPS}
                    label={t("products.fields.price.label")}
                    min={0}
                    name="price"
                    required
                  />
                  <InputNumberField
                    {...PRICE_INPUT_PROPS}
                    label={t("products.fields.taxes.label")}
                    max={100}
                    min={0}
                    name="taxes"
                    required
                  />
                  <InputNumberField
                    {...PRICE_INPUT_PROPS}
                    label={t("products.fields.discount.label")}
                    max={100}
                    min={0}
                    name="discount"
                    required
                  />
                </div>
              </LockedContent>
              <div className="grid grid-cols-3 gap-4">
                <LockedContent className="">
                  <SelectField
                    label={t("products.fields.currency.label")}
                    name="currency"
                    options={currencyOptions}
                  />
                </LockedContent>
                <InputField
                  description={t("products.fields.productUrl.description")}
                  descriptionType="tooltip"
                  formItemClassName="col-span-2"
                  label={t("products.fields.productUrl.label")}
                  name="productUrl"
                  placeholder={t("products.fields.productUrl.placeholder")}
                  type="url"
                />
              </div>
            </CardContent>
          </Card>
          {/* Images */}
          <LockedContent className="">
            <ProductImagesSection workspaceId={workspaceId} />
          </LockedContent>
          {/* Inventory */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                {t("products.sections.inventory")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <LockedContent className="">
                <InputField
                  label={t("products.fields.sku.label")}
                  name="sku"
                  placeholder={t("products.fields.sku.placeholder")}
                />
              </LockedContent>
              <div className="grid grid-cols-2 gap-4">
                <SelectField
                  label={t("products.fields.inventoryPolicy.label")}
                  name="inventoryPolicy"
                  options={inventoryPolicyOptions}
                />
                {inventoryPolicy === "track" && (
                  <InputNumberField
                    label={t("products.fields.inventoryQuantity.label")}
                    min={0}
                    name="inventoryQuantity"
                  />
                )}
              </div>
              {inventoryPolicy === "track" && (
                <FormField
                  control={form.control}
                  name="allowOutOfStockPurchase"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-center gap-2 space-y-0">
                      <FormControl>
                        <Checkbox
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                      <FormLabel className="font-normal">
                        {t("products.fields.allowOutOfStockPurchase.label")}
                      </FormLabel>
                    </FormItem>
                  )}
                />
              )}
            </CardContent>
          </Card>
          {/* Variants */}
          <LockedContent className="">
            <ProductVariantsSection />
          </LockedContent>
          {/* More Options toggle */}
          <button
            className="mb-2 flex w-full items-center gap-2 font-medium text-primary text-sm hover:underline"
            onClick={() => setShowMoreOptions((prev) => !prev)}
            type="button"
          >
            {showMoreOptions ? (
              <ChevronUpIcon className="size-4" />
            ) : (
              <ChevronDownIcon className="size-4" />
            )}
            {t("products.sections.moreOptions")}
          </button>
          {showMoreOptions && (
            <ProductMoreOptionsSection workspaceId={workspaceId} />
          )}
          {/* Read-only, and absent entirely until a sync has happened: the value
              is decided by Meta, so an empty field here would invite edits that
              cannot be made. */}
          {metaCatalogId ? (
            <Card>
              <CardContent className="flex items-center justify-between gap-4">
                <span className="text-muted-foreground text-sm">
                  {t("products.fields.metaCatalogId.label")}
                </span>
                <span className="font-medium font-mono text-sm tabular-nums">
                  {metaCatalogId}
                </span>
              </CardContent>
            </Card>
          ) : null}
          {/* Pinned like the Mini App editor's bar: the Public URL and Save
              stay at the bottom of the screen however long the form is. */}
          <div className="sticky bottom-0 z-10 -mx-6 flex flex-wrap items-center justify-end gap-3 border-t bg-background px-6 py-3">
            {publicUrl ? (
              <div className="min-w-0 flex-1">
                <PublicUrlSection
                  fullUrl={fullPublicUrl ?? undefined}
                  hint={t("webshopLinks.productLink.hint")}
                  label={t("webshopLinks.productLink.label")}
                  publicUrl={publicUrl}
                />
              </div>
            ) : null}
            <Button
              onClick={() => router.push(`/space/${workspaceId}/products`)}
              type="button"
              variant="ghost"
            >
              {t("actions.cancel")}
            </Button>
            <Button
              disabled={form.formState.isSubmitting}
              form="product-form"
              type="submit"
            >
              {form.formState.isSubmitting && (
                <Loader2Icon className="animate-spin" />
              )}
              {t("actions.save")}
            </Button>
          </div>
        </form>
      </Form>
    </div>
  )
}
