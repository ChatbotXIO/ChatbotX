/** What a prompt reads of a shop product: its facts, not its sales. The one mapping for a product's detail and for the shop list. */
export const productFacts = (product: {
  currency: string
  id: string
  longDescription?: string | null
  name: string
  price: number
  shortDescription?: string | null
}) => ({
  description: product.shortDescription ?? product.longDescription ?? null,
  id: product.id,
  name: product.name,
  price: product.price > 0 ? `${product.price} ${product.currency}` : null,
})
