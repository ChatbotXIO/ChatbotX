"use client"

import {
  checkoutModes,
  type EcommerceCheckoutSettings,
  externalCheckoutMethods,
  isExternalStoreSource,
  type OrderMessageTemplates,
  orderConfirmationModes,
} from "@chatbotx.io/database/partials"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { InputNumberField } from "@chatbotx.io/ui/components/form/input-number-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { SwitchField } from "@chatbotx.io/ui/components/form/switch-field"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { useForm } from "react-hook-form"
import { PRICE_INPUT_PROPS } from "@/features/products/constants"
import { toastActionError } from "@/lib/errors/safe-action-error-handler"
import type { FieldRule } from "@/lib/validation/use-request-resolver"
import { useInvalidFormToast } from "@/lib/validation/use-request-resolver"
import { updateOrderMessageTemplatesAction } from "../actions/update-order-message-templates.action"
import type { EcommerceSettingsPublicResource } from "../schema/public"
import {
  type InboxOption,
  OrderMessageTemplatesFields,
} from "./order-messages/order-message-templates-fields"
import { SettingRow, SettingsSaveBar } from "./setting-row"
import { useSettingsResolver } from "./use-settings-resolver"
import { useSettingsSave } from "./use-settings-save"

type CheckoutFormValues = Omit<
  EcommerceCheckoutSettings,
  "checkoutLink" | "checkoutFlowId" | "orderConfirmationFlowId"
> & {
  checkoutLink: string
  checkoutFlowId: string | undefined
  orderConfirmationFlowId: string | undefined
}

const REQUIRED_FIELDS = [
  "requireName",
  "requireEmail",
  "requirePhone",
  "requireState",
  "requireZip",
] as const

type CheckoutFormFields = CheckoutFormValues & {
  /** An external store's delivery fee, saved with the shipping group. */
  deliveryCost: number
}

const toRequest = (
  { deliveryCost, ...values }: CheckoutFormFields,
  isExternalStore: boolean,
) => ({
  // An external store has no Shipping tab, so its delivery fee is saved here.
  ...(isExternalStore && {
    shipping: { deliveryCost: Number(deliveryCost) || 0 },
  }),
  checkout: {
    ...values,
    // An emptied number field means no minimum.
    minimumOrderValue: Number(values.minimumOrderValue) || 0,
    checkoutLink: values.checkoutLink.trim() || null,
    checkoutFlowId: values.checkoutFlowId || null,
    orderConfirmationFlowId: values.orderConfirmationFlowId || null,
  },
})

/** The confirmation templates per channel inbox, shown with the built-in confirmation. */
type OrderMessagesProps = {
  templates: OrderMessageTemplates
  whatsappInboxes: InboxOption[]
  zaloInboxes: InboxOption[]
}

export function CheckoutSettingsForm({
  workspaceId,
  settings,
  flowOptions,
  orderMessages,
}: {
  workspaceId: string
  settings: EcommerceSettingsPublicResource
  flowOptions: Array<{ id: string; name: string }>
  orderMessages: OrderMessagesProps
}) {
  const t = useTranslations("ecommerceSettings.checkout")
  const tSettings = useTranslations("ecommerceSettings")
  const tValidation = useTranslations("validation.form")
  const tCommon = useTranslations()
  const { execute, isPending } = useSettingsSave(workspaceId)
  const [templates, setTemplates] = useState(orderMessages.templates)
  const saveTemplates = useAction(
    updateOrderMessageTemplatesAction.bind(null, workspaceId),
    { onError: toastActionError(tSettings("saveError")) },
  )
  const showInvalidToast = useInvalidFormToast()
  /** The service's checks: each checkout mode needs its own target. */
  const rules = (
    values: CheckoutFormValues,
  ): Array<FieldRule<CheckoutFormFields> | false> => [
    values.checkoutMode === "externalLink" &&
      !values.checkoutLink.trim() && {
        field: "checkoutLink",
        message: tValidation("required"),
      },
    values.checkoutMode === "flow" &&
      !values.checkoutFlowId && {
        field: "checkoutFlowId",
        message: tValidation("required"),
      },
    values.orderConfirmationMode === "flow" &&
      !values.orderConfirmationFlowId && {
        field: "orderConfirmationFlowId",
        message: tValidation("required"),
      },
  ]
  const storeSource = settings.general.storeSource
  const isExternalStore = isExternalStoreSource(storeSource)
  const isWooCommerce = storeSource === "woocommerce"
  const resolver = useSettingsResolver(
    (values: CheckoutFormFields) => toRequest(values, isExternalStore),
    rules,
  )

  const form = useForm<CheckoutFormFields>({
    resolver,
    defaultValues: {
      ...settings.checkout,
      checkoutLink: settings.checkout.checkoutLink ?? "",
      checkoutFlowId: settings.checkout.checkoutFlowId ?? undefined,
      orderConfirmationFlowId:
        settings.checkout.orderConfirmationFlowId ?? undefined,
      deliveryCost: settings.shipping.deliveryCost,
    },
  })
  const checkoutMode = form.watch("checkoutMode")
  const orderConfirmationMode = form.watch("orderConfirmationMode")
  const externalCheckoutMethod = form.watch("externalCheckoutMethod")
  const flowSelectOptions = flowOptions.map((flow) => ({
    value: flow.id,
    label: flow.name,
  }))

  const templatesChanged =
    JSON.stringify(templates) !== JSON.stringify(orderMessages.templates)

  const onSubmit = form.handleSubmit(async (values) => {
    // The templates belong to the built-in confirmation: saved first, so a
    // refused template keeps the rest of the group unsaved too.
    if (values.orderConfirmationMode === "default" && templatesChanged) {
      // A thrown request (network) rejects; the hook's onError shows it.
      const result = await saveTemplates
        .executeAsync(templates)
        .catch(() => undefined)
      if (!result?.data) {
        return
      }
    }
    execute(toRequest(values, isExternalStore))
  }, showInvalidToast)

  if (isExternalStore) {
    return (
      <Form {...form}>
        <form className="space-y-4" onSubmit={onSubmit}>
          <SettingRow
            description={t(
              isWooCommerce
                ? "wooCommerceCheckoutMethod.description"
                : "shopifyCheckoutMethod.description",
            )}
            label={t("shopifyCheckoutMethod.label")}
          >
            <SelectField
              name="externalCheckoutMethod"
              options={externalCheckoutMethods.options.map((method) => ({
                value: method,
                label: t(
                  isWooCommerce
                    ? `wooCommerceCheckoutMethod.options.${method}`
                    : `shopifyCheckoutMethod.options.${method}`,
                ),
              }))}
            />
          </SettingRow>
          <SettingRow
            description={t(
              isWooCommerce
                ? "wooCommerceAutoApplyDiscounts.description"
                : "shopifyAutoApplyDiscounts.description",
            )}
            label={t("shopifyAutoApplyDiscounts.label")}
          >
            <SwitchField name="externalAutoApplyDiscounts" />
          </SettingRow>
          {/* WooCommerce's payment page takes the delivery fee set here too. */}
          {externalCheckoutMethod === "inApp" || isWooCommerce ? (
            <SettingRow
              description={t(
                isWooCommerce
                  ? "wooCommerceDeliveryCost.description"
                  : "inAppDeliveryCost.description",
              )}
              label={t("inAppDeliveryCost.label")}
            >
              <InputNumberField
                min={0}
                name="deliveryCost"
                {...PRICE_INPUT_PROPS}
              />
            </SettingRow>
          ) : null}
          <SettingsSaveBar isSaving={isPending} />
        </form>
      </Form>
    )
  }

  return (
    <Form {...form}>
      <form className="space-y-4" onSubmit={onSubmit}>
        <SettingRow
          description={t("checkoutMode.description")}
          label={t("checkoutMode.label")}
        >
          <SelectField
            name="checkoutMode"
            options={checkoutModes.options.map((mode) => ({
              value: mode,
              label: t(`checkoutMode.options.${mode}`),
            }))}
          />
        </SettingRow>
        {checkoutMode === "externalLink" ? (
          <SettingRow
            description={t("checkoutLink.description")}
            label={t("checkoutLink.label")}
          >
            <InputField name="checkoutLink" placeholder="https://" type="url" />
          </SettingRow>
        ) : null}
        {checkoutMode === "flow" ? (
          <SettingRow
            description={t("checkoutFlowId.description")}
            label={t("checkoutFlowId.label")}
          >
            <ComboboxField
              emptyText={tCommon("actions.noRecordFound")}
              name="checkoutFlowId"
              options={flowSelectOptions}
              placeholder={t("checkoutFlowId.placeholder")}
              searchPlaceholder={tCommon("actions.search")}
            />
          </SettingRow>
        ) : null}
        <SettingRow
          description={t("orderConfirmationMode.description")}
          label={t("orderConfirmationMode.label")}
        >
          <SelectField
            name="orderConfirmationMode"
            options={orderConfirmationModes.options.map((mode) => ({
              value: mode,
              label: t(`orderConfirmationMode.options.${mode}`),
            }))}
          />
        </SettingRow>
        {orderConfirmationMode === "default" ? (
          <OrderMessageTemplatesFields
            onChange={setTemplates}
            value={templates}
            whatsappInboxes={orderMessages.whatsappInboxes}
            workspaceId={workspaceId}
            zaloInboxes={orderMessages.zaloInboxes}
          />
        ) : null}
        {orderConfirmationMode === "flow" ? (
          <SettingRow
            description={t("orderConfirmationFlowId.description")}
            label={t("orderConfirmationFlowId.label")}
          >
            <ComboboxField
              emptyText={tCommon("actions.noRecordFound")}
              name="orderConfirmationFlowId"
              options={flowSelectOptions}
              placeholder={t("checkoutFlowId.placeholder")}
              searchPlaceholder={tCommon("actions.search")}
            />
          </SettingRow>
        ) : null}
        <SettingRow
          description={t("minimumOrderValue.description")}
          label={t("minimumOrderValue.label")}
        >
          <InputNumberField
            min={0}
            name="minimumOrderValue"
            {...PRICE_INPUT_PROPS}
          />
        </SettingRow>
        {REQUIRED_FIELDS.map((field) => (
          <SettingRow
            description={t(`requiredFields.${field}.description`)}
            key={field}
            label={t(`requiredFields.${field}.label`)}
          >
            <SwitchField name={field} />
          </SettingRow>
        ))}
        <SettingsSaveBar isSaving={isPending || saveTemplates.isPending} />
      </form>
    </Form>
  )
}
