"use client"

import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@chatbotx.io/ui/components/ui/command"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { Separator } from "@chatbotx.io/ui/components/ui/separator"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { useDebouncedCallback } from "@chatbotx.io/ui/hooks/use-debounced-callback"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertTriangleIcon,
  CreditCardIcon,
  PackageIcon,
  SearchIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useId, useState } from "react"
import { toast } from "sonner"
import { getProductDetailAction } from "@/features/products/actions/get-product-detail-action"
import { ProductThumbnail } from "@/features/products/components/product-thumbnail"
import type { ProductResource } from "@/features/products/schema/resource"
import { toastActionError } from "@/lib/errors/safe-action-error-handler"
import { orpc } from "@/lib/orpc/query"
import { createInboxOrderAction } from "../../actions/inbox-order.action"
import { formatOrderMoney } from "../../lib/order-money"
import { useOrderProductSearch } from "./use-order-product-picker"

type OrderLine = {
  key: string
  productId: string
  name: string
  imageUrl: string | null
  variantId: string | null
  variants: Array<{ id: string; label: string; price: number }>
  quantity: number
  unitPrice: number
}

type CustomerDraft = {
  name: string
  phone: string
  street: string
  city: string
  state: string
}

/** A typed amount: digits only, so "2.400.000" and "2,400,000" both read as 2400000. */
const parseAmount = (value: string): number => {
  const digits = value.replace(/[^\d]/g, "")
  return digits ? Number(digits) : 0
}

const parseQuantity = (value: string): number =>
  Math.min(10_000, Math.max(1, parseAmount(value) || 1))

const variantLabel = (combination: Record<string, string>) =>
  Object.values(combination).join(" / ")

/** The price a product line starts at: its price after its own discount. */
const startingPrice = (price: number, discountPercent: number) =>
  Math.max(0, Math.round(price * (1 - discountPercent / 100)))

/**
 * The Inbox's "Create order" tab: the customer of the open conversation, the
 * products and agreed prices, delivery and payment, then one call to the same
 * `orderService.place` that `orders.create` uses. The order starts pending;
 * accepting it sends the customer the confirmation.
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
  const format = useFormatter()
  const queryClient = useQueryClient()
  const fieldId = useId()
  const emptyCustomer: CustomerDraft = {
    name: defaultName,
    phone: defaultPhone,
    street: "",
    city: "",
    state: "",
  }
  const [customer, setCustomer] = useState<CustomerDraft>(emptyCustomer)
  const [lines, setLines] = useState<OrderLine[]>([])
  const [freeShipping, setFreeShipping] = useState(true)
  const [shippingFee, setShippingFee] = useState(0)
  const [discount, setDiscount] = useState(0)
  const [bankTransfer, setBankTransfer] = useState(false)
  const [note, setNote] = useState("")

  const formContext = useQuery(
    orpc.ordersAPI.getOrderFormContextAPI.queryOptions({
      input: { workspaceId },
      staleTime: 60_000,
    }),
  )
  const store = formContext.data
  const money = (amount: number) =>
    store ? formatOrderMoney(amount, store.currency, store) : String(amount)

  // The phone the duplicate check looks up, once the member stops typing.
  const [debouncedPhone, setDebouncedPhone] = useState(defaultPhone.trim())
  const lookUpPhone = useDebouncedCallback(
    (next: string) => setDebouncedPhone(next.trim()),
    400,
  )
  const samePhone = useQuery(
    orpc.ordersAPI.listContactOrdersAPI.queryOptions({
      input: { workspaceId, phone: debouncedPhone },
      enabled: debouncedPhone.length >= 6,
      refetchOnWindowFocus: false,
    }),
  )
  const earlierOrder = samePhone.data?.data[0]

  const subtotal = lines.reduce(
    (sum, line) => sum + line.quantity * line.unitPrice,
    0,
  )
  const shippingTotal = freeShipping ? 0 : shippingFee
  const total = Math.max(0, subtotal + shippingTotal - discount)
  const due = bankTransfer ? 0 : total
  const totalQuantity = lines.reduce((sum, line) => sum + line.quantity, 0)

  const updateLine = (key: string, patch: Partial<OrderLine>) =>
    setLines((current) =>
      current.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    )

  const reset = () => {
    setCustomer(emptyCustomer)
    setLines([])
    setFreeShipping(true)
    setShippingFee(0)
    setDiscount(0)
    setBankTransfer(false)
    setNote("")
  }

  const create = useAction(
    createInboxOrderAction.bind(null, workspaceId, conversationId),
    {
      onSuccess: ({ data }) => {
        toast.success(t("inboxPanel.created", { number: data?.number ?? "" }))
        queryClient.invalidateQueries({
          queryKey: orpc.ordersAPI.listContactOrdersAPI.key(),
        })
        reset()
        onCreated()
      },
      onError: toastActionError(t("inboxPanel.createError")),
    },
  )

  const submit = () => {
    if (lines.length === 0) {
      toast.error(t("inboxPanel.noProducts"))
      return
    }
    const hasAddress = Boolean(
      customer.street.trim() || customer.city.trim() || customer.state.trim(),
    )
    create.execute({
      items: lines.map((line) => ({
        productId: line.productId,
        variantId: line.variantId,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
      })),
      customerName: customer.name.trim() || null,
      customerPhone: customer.phone.trim() || null,
      shippingAddress: hasAddress
        ? {
            line1: customer.street.trim() || null,
            city: customer.city.trim() || null,
            state: customer.state.trim() || null,
          }
        : null,
      shippingTotal,
      discountAmount: discount > 0 ? discount : null,
      paymentMethod: bankTransfer ? "bankTransfer" : "cod",
      markPaid: bankTransfer,
      note: note.trim() || null,
    })
  }

  return (
    <div className="flex flex-col gap-3 text-sm">
      <FormSection icon={UserRoundIcon} title={t("inboxPanel.customer")}>
        <div className="grid grid-cols-2 gap-2">
          <Input
            aria-label={t("fields.name")}
            onChange={(event) =>
              setCustomer({ ...customer, name: event.target.value })
            }
            placeholder={t("fields.name")}
            value={customer.name}
          />
          <Input
            aria-label={t("fields.phone")}
            inputMode="tel"
            onChange={(event) => {
              setCustomer({ ...customer, phone: event.target.value })
              lookUpPhone(event.target.value)
            }}
            placeholder={t("fields.phone")}
            value={customer.phone}
          />
        </div>
        <Input
          aria-label={t("fields.street")}
          onChange={(event) =>
            setCustomer({ ...customer, street: event.target.value })
          }
          placeholder={t("fields.street")}
          value={customer.street}
        />
        <div className="grid grid-cols-2 gap-2">
          <Input
            aria-label={t("fields.city")}
            onChange={(event) =>
              setCustomer({ ...customer, city: event.target.value })
            }
            placeholder={t("fields.city")}
            value={customer.city}
          />
          <Input
            aria-label={t("fields.state")}
            onChange={(event) =>
              setCustomer({ ...customer, state: event.target.value })
            }
            placeholder={t("fields.state")}
            value={customer.state}
          />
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
          {lines.length === 0 ? (
            <p className="px-2 py-6 text-center text-muted-foreground text-xs">
              {t("inboxPanel.noProducts")}
            </p>
          ) : (
            <ul className="divide-y">
              {lines.map((line) => (
                <OrderLineRow
                  key={line.key}
                  line={line}
                  lineTotal={money(line.quantity * line.unitPrice)}
                  onChange={(patch) => updateLine(line.key, patch)}
                  onRemove={() =>
                    setLines((current) =>
                      current.filter((item) => item.key !== line.key),
                    )
                  }
                />
              ))}
            </ul>
          )}
        </div>
        <ProductPicker
          onPick={(line) =>
            setLines((current) => {
              const same = current.find(
                (item) =>
                  item.productId === line.productId &&
                  item.variantId === line.variantId,
              )
              return same
                ? current.map((item) =>
                    item.key === same.key
                      ? { ...item, quantity: item.quantity + 1 }
                      : item,
                  )
                : [...current, line]
            })
          }
          storeMoney={money}
          workspaceId={workspaceId}
        />
      </FormSection>

      <FormSection icon={CreditCardIcon} title={t("inboxPanel.payment")}>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <Label className="font-normal">
            <Checkbox
              checked={freeShipping}
              onCheckedChange={(checked) => setFreeShipping(checked === true)}
            />
            {t("inboxPanel.freeShipping")}
          </Label>
          <Label className="font-normal">
            <Checkbox
              checked={bankTransfer}
              onCheckedChange={(checked) => setBankTransfer(checked === true)}
            />
            {t("inboxPanel.bankTransferPaid")}
          </Label>
        </div>
        <AmountRow label={t("inboxPanel.orderValue")} value={money(subtotal)} />
        <AmountField
          disabled={freeShipping}
          id={`${fieldId}-shipping`}
          label={t("fields.deliveryCost")}
          onChange={setShippingFee}
          value={shippingTotal}
        />
        <AmountField
          id={`${fieldId}-discount`}
          label={t("fields.discount")}
          onChange={setDiscount}
          value={discount}
        />
        {bankTransfer ? (
          <AmountRow
            label={t("paymentMethods.bankTransfer")}
            value={`− ${money(total)}`}
          />
        ) : null}
      </FormSection>

      <div className="grid gap-1.5">
        <Label htmlFor={`${fieldId}-note`}>{t("fields.note")}</Label>
        <Textarea
          id={`${fieldId}-note`}
          maxLength={2000}
          onChange={(event) => setNote(event.target.value)}
          rows={2}
          value={note}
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
          onClick={reset}
          type="button"
          variant="secondary"
        >
          {t("inboxPanel.reset")}
        </Button>
        <Button
          disabled={create.isPending || !contactId}
          onClick={submit}
          type="button"
        >
          {t("inboxPanel.create")}
        </Button>
      </div>
    </div>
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
  onChange,
  disabled,
}: {
  id: string
  label: string
  value: number
  onChange: (value: number) => void
  disabled?: boolean
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <Label className="font-normal" htmlFor={id}>
        {label}
      </Label>
      <Input
        className="w-32 text-end tabular-nums"
        disabled={disabled}
        id={id}
        inputMode="numeric"
        onChange={(event) => onChange(parseAmount(event.target.value))}
        value={value.toLocaleString()}
      />
    </div>
  )
}

function OrderLineRow({
  line,
  lineTotal,
  onChange,
  onRemove,
}: {
  line: OrderLine
  lineTotal: string
  onChange: (patch: Partial<OrderLine>) => void
  onRemove: () => void
}) {
  const t = useTranslations("orders")
  return (
    <li className="grid gap-1.5 px-2 py-2">
      <div className="grid grid-cols-[minmax(0,1fr)_3.5rem_6rem_1.75rem] items-center gap-2">
        <span className="break-words font-medium">{line.name}</span>
        <Input
          aria-label={t("columns.quantity")}
          className="h-8 px-1.5 text-end tabular-nums"
          inputMode="numeric"
          onChange={(event) =>
            onChange({ quantity: parseQuantity(event.target.value) })
          }
          value={String(line.quantity)}
        />
        <Input
          aria-label={t("inboxPanel.unitPrice")}
          className="h-8 px-1.5 text-end tabular-nums"
          inputMode="numeric"
          onChange={(event) =>
            onChange({ unitPrice: parseAmount(event.target.value) })
          }
          value={line.unitPrice.toLocaleString()}
        />
        <Button
          aria-label={t("inboxPanel.removeLine")}
          className="size-7"
          onClick={onRemove}
          size="icon"
          type="button"
          variant="ghost"
        >
          <XIcon />
        </Button>
      </div>
      <div className="flex items-center justify-between gap-2">
        {line.variants.length > 0 ? (
          <Select
            items={line.variants.map((variant) => ({
              value: variant.id,
              label: variant.label,
            }))}
            onValueChange={(next) => {
              const variant = line.variants.find((item) => item.id === next)
              if (variant) {
                onChange({ variantId: variant.id, unitPrice: variant.price })
              }
            }}
            value={line.variantId ?? undefined}
          >
            <SelectTrigger
              aria-label={t("inboxPanel.chooseVariant")}
              className="h-8 min-w-0 flex-1"
              size="sm"
            >
              <SelectValue placeholder={t("inboxPanel.chooseVariant")} />
            </SelectTrigger>
            <SelectContent>
              {line.variants.map((variant) => (
                <SelectItem key={variant.id} value={variant.id}>
                  {variant.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span />
        )}
        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
          {lineTotal}
        </span>
      </div>
    </li>
  )
}

/** Search and add a product; one with variants starts on its first enabled one. */
function ProductPicker({
  workspaceId,
  storeMoney,
  onPick,
}: {
  workspaceId: string
  storeMoney: (amount: number) => string
  onPick: (line: OrderLine) => void
}) {
  const t = useTranslations("orders")
  const tActions = useTranslations("actions")
  const [open, setOpen] = useState(false)
  const { keyword, setKeyword, search } = useOrderProductSearch({
    workspaceId,
    open,
  })

  const pick = async (product: ProductResource) => {
    setOpen(false)
    const base = {
      key: `${product.id}:${Date.now()}`,
      productId: product.id,
      name: product.name,
      imageUrl: product.images[0]?.url ?? null,
      quantity: 1,
    }
    if (!product.variantCount) {
      onPick({
        ...base,
        variantId: null,
        variants: [],
        unitPrice: startingPrice(product.price, product.discount),
      })
      return
    }
    const result = await getProductDetailAction(workspaceId, product.id)
    const detail = result?.data
    const variants = (detail?.variants ?? [])
      .filter((variant) => variant.isEnabled)
      .map((variant) => ({
        id: variant.id,
        label: variantLabel(variant.combination),
        price: startingPrice(variant.price, product.discount),
      }))
    const first = variants[0]
    if (!first) {
      toast.error(t("inboxPanel.productUnavailable"))
      return
    }
    onPick({
      ...base,
      variantId: first.id,
      variants,
      unitPrice: first.price,
    })
  }

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            className="w-full justify-start font-normal text-muted-foreground"
            type="button"
            variant="outline"
          >
            <SearchIcon aria-hidden className="size-4" />
            {t("inboxPanel.searchProducts")}
          </Button>
        }
      />
      <PopoverContent align="start" className="w-(--anchor-width) p-0">
        <Command shouldFilter={false}>
          <CommandInput
            onValueChange={setKeyword}
            placeholder={tActions("search")}
            value={keyword}
          />
          <CommandList>
            <CommandEmpty>
              {search.isLoading
                ? tActions("loading")
                : tActions("noRecordFound")}
            </CommandEmpty>
            <CommandGroup>
              {(search.data?.data ?? []).map((product) => {
                const tracked = product.inventoryPolicy !== "dont_track"
                const stock =
                  product.variantInventoryTotal ?? product.inventoryQuantity
                return (
                  <CommandItem
                    disabled={product.status !== "active"}
                    key={product.id}
                    onSelect={() => pick(product)}
                    value={product.id}
                  >
                    <ProductThumbnail
                      imageUrl={product.images[0]?.url ?? null}
                    />
                    <span className="grid min-w-0 flex-1">
                      <span className="truncate font-medium">
                        {product.name}
                      </span>
                      <span className="flex gap-2 text-muted-foreground text-xs">
                        {product.sku ? <span>{product.sku}</span> : null}
                        {tracked ? (
                          <span>{t("inboxPanel.stock", { count: stock })}</span>
                        ) : null}
                      </span>
                    </span>
                    <span className="shrink-0 text-primary text-xs tabular-nums">
                      {storeMoney(
                        startingPrice(product.price, product.discount),
                      )}
                    </span>
                  </CommandItem>
                )
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
