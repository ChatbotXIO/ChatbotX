import {
  and,
  type DatabaseClient,
  db,
  eq,
  ne,
  sql,
} from "@chatbotx.io/database/client"
import {
  type CurrencyPosition,
  type ExternalStoreSource,
  ORDER_AD_SIGNALS_DEFAULTS,
  type OrderAdSignals,
  type OrderMessageTemplates,
  type StoreSource,
} from "@chatbotx.io/database/partials"
import {
  ecommerceOrderCounterModel,
  ecommerceSettingsModel,
  productModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"

/** Every settings column. Always written whole, never left to a default. */
export type EcommerceSettingsValues = Omit<
  typeof ecommerceSettingsModel.$inferInsert,
  "id" | "workspaceId" | "createdAt" | "updatedAt"
>

export const ecommerceSettingsRepository = {
  async find(workspaceId: string, tx: DatabaseClient = db) {
    return await tx.query.ecommerceSettingsModel.findFirst({
      where: { workspaceId },
    })
  },

  /**
   * Creates the row from the given values when the workspace has none, else
   * returns the one that is there. `created` says which, so a caller that
   * copies into a new row never claims one another writer created first.
   */
  async insertOrFind(
    input: { workspaceId: string; values: EcommerceSettingsValues },
    tx: DatabaseClient = db,
  ): Promise<{
    row: typeof ecommerceSettingsModel.$inferSelect | undefined
    created: boolean
  }> {
    const [inserted] = await tx
      .insert(ecommerceSettingsModel)
      .values({
        id: createId(),
        workspaceId: input.workspaceId,
        ...input.values,
      })
      .onConflictDoNothing({ target: ecommerceSettingsModel.workspaceId })
      .returning()
    if (inserted) {
      return { row: inserted, created: true }
    }
    return {
      row: await tx.query.ecommerceSettingsModel.findFirst({
        where: { workspaceId: input.workspaceId },
      }),
      created: false,
    }
  },

  /** The order confirmation templates, `{}` without a settings row. */
  async findOrderMessageTemplates(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<OrderMessageTemplates> {
    const row = await tx.query.ecommerceSettingsModel.findFirst({
      where: { workspaceId },
      columns: { orderMessageTemplates: true },
    })
    return row?.orderMessageTemplates ?? {}
  },

  /**
   * Saves only the order confirmation templates. A workspace with no settings
   * row gets one from `defaults` (the default settings) with them.
   */
  async setOrderMessageTemplates(
    input: {
      workspaceId: string
      templates: OrderMessageTemplates
      defaults: EcommerceSettingsValues
    },
    tx: DatabaseClient = db,
  ) {
    await tx
      .insert(ecommerceSettingsModel)
      .values({
        id: createId(),
        workspaceId: input.workspaceId,
        ...input.defaults,
        orderMessageTemplates: input.templates,
      })
      .onConflictDoUpdate({
        target: ecommerceSettingsModel.workspaceId,
        set: { orderMessageTemplates: input.templates },
      })
  },

  /** Which ad platforms hear of a paid order; the defaults without a settings row. */
  async findAdSignals(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<OrderAdSignals> {
    const row = await tx.query.ecommerceSettingsModel.findFirst({
      where: { workspaceId },
      columns: { adSignals: true },
    })
    return { ...ORDER_AD_SIGNALS_DEFAULTS, ...row?.adSignals }
  },

  /**
   * Saves only the ad signals. A workspace with no settings row gets one from
   * `defaults` (the default settings) with them.
   */
  async setAdSignals(
    input: {
      workspaceId: string
      adSignals: OrderAdSignals
      defaults: EcommerceSettingsValues
    },
    tx: DatabaseClient = db,
  ) {
    await tx
      .insert(ecommerceSettingsModel)
      .values({
        id: createId(),
        workspaceId: input.workspaceId,
        ...input.defaults,
        adSignals: input.adSignals,
      })
      .onConflictDoUpdate({
        target: ecommerceSettingsModel.workspaceId,
        set: { adSignals: input.adSignals, updatedAt: new Date() },
      })
  },

  /** Only the store source; a workspace with no settings row has nothing to switch. */
  async setStoreSource(
    input: { workspaceId: string; storeSource: StoreSource },
    tx: DatabaseClient = db,
  ) {
    await tx
      .update(ecommerceSettingsModel)
      .set({ storeSource: input.storeSource, updatedAt: new Date() })
      .where(eq(ecommerceSettingsModel.workspaceId, input.workspaceId))
  },

  /**
   * The currency prices are shown and orders charged in, taken from the
   * external store the workspace sells from — only while it still does
   * (`storeSource` is that store), so a switch made meanwhile is kept.
   * Returns whether a row changed.
   */
  async setCurrencyFromStore(
    input: {
      workspaceId: string
      storeSource: ExternalStoreSource
      currency: string
      currencySymbol: string | null
      currencyPosition?: CurrencyPosition
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(ecommerceSettingsModel)
      .set({
        currency: input.currency,
        currencySymbol: input.currencySymbol,
        ...(input.currencyPosition
          ? { currencyPosition: input.currencyPosition }
          : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(ecommerceSettingsModel.workspaceId, input.workspaceId),
          eq(ecommerceSettingsModel.storeSource, input.storeSource),
        ),
      )
      .returning({ id: ecommerceSettingsModel.id })
    return rows.length > 0
  },

  /** Reads the row and holds its lock until the transaction ends. */
  async findForUpdate(workspaceId: string, tx: DatabaseClient) {
    const [row] = await tx
      .select()
      .from(ecommerceSettingsModel)
      .where(eq(ecommerceSettingsModel.workspaceId, workspaceId))
      .for("update")
    return row
  },

  async upsert(
    input: { workspaceId: string; values: EcommerceSettingsValues },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .insert(ecommerceSettingsModel)
      .values({
        id: createId(),
        workspaceId: input.workspaceId,
        ...input.values,
      })
      .onConflictDoUpdate({
        target: ecommerceSettingsModel.workspaceId,
        set: input.values,
      })
      .returning()
    return row
  },

  /**
   * Hands out the next order number. The upsert holds the counter row lock
   * until the surrounding transaction ends, so two orders in one workspace get
   * consecutive numbers and a rolled-back order gives its number back. Must
   * run inside the transaction that inserts the order.
   */
  async nextOrderNumber(workspaceId: string, tx: DatabaseClient) {
    const [row] = await tx
      .insert(ecommerceOrderCounterModel)
      .values({ workspaceId, lastNumber: 1 })
      .onConflictDoUpdate({
        target: ecommerceOrderCounterModel.workspaceId,
        set: {
          lastNumber: sql`${ecommerceOrderCounterModel.lastNumber} + 1`,
        },
      })
      .returning({ lastNumber: ecommerceOrderCounterModel.lastNumber })
    if (!row) {
      throw new Error("Failed to allocate an order number")
    }
    return row.lastNumber
  },

  async countProductsInOtherCurrency(
    input: { workspaceId: string; currency: string },
    tx: DatabaseClient = db,
  ) {
    return await tx.$count(
      productModel,
      and(
        eq(productModel.workspaceId, input.workspaceId),
        ne(sql`upper(${productModel.currency})`, input.currency.toUpperCase()),
      ),
    )
  },
}
