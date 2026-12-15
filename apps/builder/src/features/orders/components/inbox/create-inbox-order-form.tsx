"use client"

import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Separator } from "@chatbotx.io/ui/components/ui/separator"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { useDebouncedCallback } from "@chatbotx.io/ui/hooks/use-debounced-callback"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertTriangleIcon,
  CreditCardIcon,
  PackageIcon,
  UserRoundIcon,
} from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useId, useState } from "react"
import { toast } from "sonner"
import { toastActionError } from "@/lib/errors/safe-action-error-handler"
import { orpc } from "@/lib/orpc/query"
import { createInboxOrderAction } from "../../actions/inbox-order.action"
import { formatOrderMoney } from "../../lib/order-money"
import { MoneyInput } from "./create-order/money-input"
import { OrderLineRow } from "./create-order/order-line-row"
import { ProductPicker } from "./create-order/product-picker"
import { quoteLineFor, useOrderDraft } from "./create-order/use-order-draft"

const PHONE_LOOKUP_DEBOUNCE_MS = 400
const MIN_PHONE_LENGTH = 6

/**
 * The Inbox's "Create order" tab: the customer of the open conversation, the
 * products and agreed prices, delivery and payment, then one call to the same
 * `orderService.place` that `orders.create` uses. Every amount shown is the
 * server's (`orders.quote`). The order starts pending; accepting it sends
 * the customer the confirmation.
 */
export function CreateInboxOrderForm({
  workspaceId,
  conversationId,
  contactId,
  defaultName,
  defaultPhone,
  onCreated,
}: {
  workspaceId: string
  conversationId: string
  contactId: string
  defaultName: string
  defaultPhone: string
  onCreated: () => void
}) {
  const t = useTranslations("orders")
  const queryClient = useQueryClient()
  const fieldId = useId()
  const draft = useOrderDraft({ workspaceId, defaultName, defaultPhone })
  const { customer, setCustomer } = draft

  const formContext = useQuery(
    orpc.ordersAPI.getOrderFormContextAPI.queryOptions({
      input: { workspaceId },
      staleTime: 60_000,
    }),
  )
  const store = formContext.data
  const currency = store?.currency ?? "USD"
  const money = (amount: number) =>
    store ? formatOrderMoney(amount, store.currency, store) : String(amount)

  const quote = draft.quote?.data
  const quoteError = draft.quote?.error
  const totals = quote?.totals
  const due = draft.bankTransfer ? 0 : (totals?.total ?? 0)
  const totalQuantity = draft.lines.reduce(
    (sum, line) => sum + line.quantity,
    0,
  )

  const create = useAction(
    createInboxOrderAction.bind(null, workspaceId, conversationId),
    {
      onSuccess: ({ data }) => {
        toast.success(t("inboxPanel.created", { number: data?.number ?? "" }))
        queryClient.invalidateQueries({
          queryKey: orpc.ordersAPI.listContactOrdersAPI.key(),
        })
        queryClient.invalidateQueries({
          queryKey: orpc.ordersAPI.findOrderByPhoneAPI.key(),
        })
        draft.reset()
        onCreated()
      },
      onError: toastActionError(t("inboxPanel.createError")),
    },
  )

  const submit = () => {
    if (draft.lines.length === 0) {
      toast.error(t("inboxPanel.noProducts"))
      return
    }
    create.execute(draft.toCreateInput())
  }

  return (
    <div className="flex flex-col gap-3 text-sm">
      <FormSection icon={UserRoundIcon} title={t("inboxPanel.customer")}>
        <CustomerFields
          customer={customer}
          onChange={setCustomer}
          workspaceId={workspaceId}
        />
      </FormSection>

      <FormSection icon={PackageIcon} title={t("inboxPanel.products")}>
        <div className="overflow-hidden rounded-md border">
          <div className="grid grid-cols-[minmax(0,1fr)_3.5rem_6rem_1.75rem] gap-2 bg-muted px-2 py-1.5 font-medium text-muted-foreground text-xs">
            <span>{t("columns.name")}</span>
            <span className="text-end">
              {t("inboxPanel.quantityShort", { count: totalQuantity })}
            </span>
            <span className="text-end">{t("inboxPanel.unitPrice")}</span>
            <span />
          </div>
          {draft.lines.length === 0 ? (
            <p className="px-2 py-6 text-center text-muted-foreground text-xs">
              {t("inboxPanel.noProducts")}
            </p>
          ) : (
            <ul className="divide-y">
              {draft.lines.map((line) => (
                <OrderLineRow
                  currency={currency}
                  key={line.key}
                  line={line}
                  onChange={(patch) => draft.updateLine(line.key, patch)}
                  onRemove={() => draft.removeLine(line.key)}
                  quoted={quoteLineFor(quote, line)}
                  storeMoney={money}
                />
              ))}
            </ul>
          )}
        </div>
        {quote && quote.unavailable.length > 0 ? (
          <QuoteAlert>
            {quote.unavailable
              .map((item) => item.name ?? item.productId)
              .join(", ")}
            {": "}
            {t("inboxPanel.productUnavailable")}
          </QuoteAlert>
        ) : null}
        <ProductPicker
          currency={currency}
          onPick={draft.addLine}
          storeMoney={money}
          workspaceId={workspaceId}
        />
      </FormSection>

      <FormSection icon={CreditCardIcon} title={t("inboxPanel.payment")}>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <Label className="font-normal">
            <Checkbox
              checked={draft.freeShipping}
              onCheckedChange={(checked) =>
                draft.setFreeShipping(checked === true)
              }
            />
            {t("inboxPanel.freeShipping")}
          </Label>
          <Label className="font-normal">
            <Checkbox
              checked={draft.bankTransfer}
              onCheckedChange={(checked) =>
                draft.setBankTransfer(checked === true)
              }
            />
            {t("inboxPanel.bankTransferPaid")}
          </Label>
        </div>
        <AmountRow
          label={t("inboxPanel.orderValue")}
          value={money(totals?.subtotal ?? 0)}
        />
        <AmountField
          currency={currency}
          disabled={draft.freeShipping}
          id={`${fieldId}-shipping`}
          label={t("fields.deliveryCost")}
          onChange={draft.setShippingFee}
          placeholder={
            draft.freeShipping ? money(0) : money(store?.deliveryCost ?? 0)
          }
          value={draft.freeShipping ? null : draft.shippingFee}
        />
        <AmountField
          currency={currency}
          id={`${fieldId}-discount`}
          label={t("fields.discount")}
          onChange={draft.setDiscount}
          placeholder={money(0)}
          value={draft.discount}
        />
        {totals && totals.discountTotal > 0 ? (
          <AmountRow
            label={t("inboxPanel.productDiscount")}
            value={`− ${money(totals.discountTotal)}`}
          />
        ) : null}
        {totals && totals.taxTotal + totals.serviceFeeTotal > 0 ? (
          <AmountRow
            label={t("fields.otherTaxes")}
            value={money(totals.taxTotal + totals.serviceFeeTotal)}
          />
        ) : null}
        {totals ? (
          <AmountRow label={t("fields.total")} value={money(totals.total)} />
        ) : null}
        {draft.bankTransfer && totals ? (
          <AmountRow
            label={t("paymentMethods.bankTransfer")}
            value={`− ${money(totals.total)}`}
          />
        ) : null}
        {quoteError ? (
          <QuoteAlert>
            {errorCodeOf(quoteError) === "orderDiscountTooLarge"
              ? t("inboxPanel.discountTooLarge")
              : t("inboxPanel.quoteError")}
          </QuoteAlert>
        ) : null}
      </FormSection>

      <div className="grid gap-1.5">
        <Label htmlFor={`${fieldId}-note`}>{t("fields.note")}</Label>
        <Textarea
          id={`${fieldId}-note`}
          maxLength={2000}
          onChange={(event) => draft.setNote(event.target.value)}
          rows={2}
          value={draft.note}
        />
      </div>

      <Separator />
      <div className="flex items-baseline justify-between">
        <span className="text-muted-foreground">{t("inboxPanel.due")}</span>
        <span className="font-semibold text-destructive text-lg tabular-nums">
          {money(due)}
        </span>
      </div>
      <p className="text-muted-foreground text-xs">
        {t("inboxPanel.confirmHint")}
      </p>
      <div className="grid grid-cols-2 gap-2">
        <Button
          disabled={create.isPending}
          onClick={draft.reset}
          type="button"
          variant="secondary"
        >
          {t("inboxPanel.reset")}
        </Button>
        <Button
          disabled={
            create.isPending ||
            !contactId ||
            Boolean(quoteError) ||
            !draft.isQuoteCurrent
          }
          onClick={submit}
          type="button"
        >
          {t("inboxPanel.create")}
        </Button>
      </div>
    </div>
  )
}

/** The oRPC error code of a failed quote, when the server named one. */
const errorCodeOf = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined

/** Name, phone and address, with a warning when the phone already ordered. */
function CustomerFields({
  workspaceId,
  customer,
  onChange,
}: {
  workspaceId: string
  customer: ReturnType<typeof useOrderDraft>["customer"]
  onChange: (customer: ReturnType<typeof useOrderDraft>["customer"]) => void
}) {
  const t = useTranslations("orders")
  const format = useFormatter()
  // The phone the duplicate check looks up, once the member stops typing.
  const [debouncedPhone, setDebouncedPhone] = useState(customer.phone.trim())
  const lookUpPhone = useDebouncedCallback(
    (next: string) => setDebouncedPhone(next.trim()),
    PHONE_LOOKUP_DEBOUNCE_MS,
  )
  const samePhone = useQuery(
    orpc.ordersAPI.findOrderByPhoneAPI.queryOptions({
      input: { workspaceId, phone: debouncedPhone },
      enabled: debouncedPhone.length >= MIN_PHONE_LENGTH,
      refetchOnWindowFocus: false,
    }),
  )
  const earlierOrder = samePhone.data?.order
  const field = (key: keyof typeof customer) => ({
    "aria-label": t(`fields.${key}`),
    placeholder: t(`fields.${key}`),
    value: customer[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
      onChange({ ...customer, [key]: event.target.value }),
  })

  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <Input {...field("name")} />
        <Input
          {...field("phone")}
          inputMode="tel"
          onChange={(event) => {
            onChange({ ...customer, phone: event.target.value })
            lookUpPhone(event.target.value)
          }}
        />
      </div>
      <Input {...field("street")} />
      <div className="grid grid-cols-2 gap-2">
        <Input {...field("city")} />
        <Input {...field("state")} />
      </div>
      {earlierOrder ? (
        <Alert variant="destructive">
          <AlertTriangleIcon />
          <AlertDescription>
            {t("inboxPanel.phoneUsed", {
              number: earlierOrder.number,
              date: format.dateTime(new Date(earlierOrder.createdAt), {
                dateStyle: "short",
                timeStyle: "short",
              }),
            })}
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  )
}

function QuoteAlert({ children }: { children: React.ReactNode }) {
  return (
    <Alert variant="destructive">
      <AlertTriangleIcon />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  )
}

function FormSection({
  icon: Icon,
  title,
  children,
}: {
  icon: typeof UserRoundIcon
  title: string
  children: React.ReactNode
}) {
  return (
    <section className="grid gap-2 rounded-md border bg-card p-3">
      <h3 className="flex items-center gap-2 font-medium">
        <Icon aria-hidden className="size-4 text-muted-foreground" />
        {title}
      </h3>
      {children}
    </section>
  )
}

function AmountRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between">
      <span>{label}</span>
      <span className="font-medium tabular-nums">{value}</span>
    </div>
  )
}

function AmountField({
  id,
  label,
  value,
  currency,
  placeholder,
  onChange,
  disabled,
}: {
  id: string
  label: string
  value: number | null
  currency: string
  placeholder?: string
  onChange: (value: number | null) => void
  disabled?: boolean
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <Label className="font-normal" htmlFor={id}>
        {label}
      </Label>
      <MoneyInput
        className="w-32 text-end tabular-nums"
        currency={currency}
        disabled={disabled}
        id={id}
        onValueChange={onChange}
        placeholder={placeholder}
        value={value}
      />
    </div>
  )
}
