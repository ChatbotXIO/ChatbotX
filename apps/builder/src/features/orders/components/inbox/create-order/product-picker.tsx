"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@chatbotx.io/ui/components/ui/command"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import { discountedUnitPrice } from "@chatbotx.io/utils/money"
import { SearchIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { getProductDetailAction } from "@/features/products/actions/get-product-detail-action"
import { ProductThumbnail } from "@/features/products/components/product-thumbnail"
import type { ProductResource } from "@/features/products/schema/resource"
import { useOrderProductSearch } from "../use-order-product-picker"
import type { DraftLine } from "./use-order-draft"

const variantLabel = (combination: Record<string, string>) =>
  Object.values(combination).join(" / ")

/**
 * Search and add a product; one with variants starts on its first enabled
 * one. The price shown here is a hint: the line is priced by the quote.
 */
export function ProductPicker({
  workspaceId,
  currency,
  storeMoney,
  onPick,
}: {
  workspaceId: string
  currency: string
  storeMoney: (amount: number) => string
  onPick: (line: DraftLine) => void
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
      quantity: 1,
      agreedPrice: null,
    }
    if (!product.variantCount) {
      onPick({ ...base, variantId: null, variants: [] })
      return
    }
    const result = await getProductDetailAction(workspaceId, product.id)
    const variants = (result?.data?.variants ?? [])
      .filter((variant) => variant.isEnabled)
      .map((variant) => ({
        id: variant.id,
        label: variantLabel(variant.combination),
      }))
    const first = variants[0]
    if (!first) {
      toast.error(t("inboxPanel.productUnavailable"))
      return
    }
    onPick({ ...base, variantId: first.id, variants })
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
              {(search.data?.data ?? []).map((product) => (
                <ProductOption
                  currency={currency}
                  key={product.id}
                  onSelect={() => pick(product)}
                  product={product}
                  storeMoney={storeMoney}
                />
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

function ProductOption({
  product,
  currency,
  storeMoney,
  onSelect,
}: {
  product: ProductResource
  currency: string
  storeMoney: (amount: number) => string
  onSelect: () => void
}) {
  const t = useTranslations("orders")
  const tracked = product.inventoryPolicy !== "dont_track"
  const stock = product.variantInventoryTotal ?? product.inventoryQuantity
  return (
    <CommandItem
      disabled={product.status !== "active"}
      onSelect={onSelect}
      value={product.id}
    >
      <ProductThumbnail imageUrl={product.images[0]?.url ?? null} />
      <span className="grid min-w-0 flex-1">
        <span className="truncate font-medium">{product.name}</span>
        <span className="flex gap-2 text-muted-foreground text-xs">
          {product.sku ? <span>{product.sku}</span> : null}
          {tracked ? (
            <span>{t("inboxPanel.stock", { count: stock })}</span>
          ) : null}
        </span>
      </span>
      <span className="shrink-0 text-primary text-xs tabular-nums">
        {storeMoney(
          discountedUnitPrice(product.price, product.discount, currency),
        )}
      </span>
    </CommandItem>
  )
}
