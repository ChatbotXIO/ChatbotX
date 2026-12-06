-- Additive change to Order only, in its own short transaction so its lock never stacks with another busy
-- table's: a nullable column (no rewrite) and the foreign key of the order-occurrence ledger (a table
-- created empty in this series, so the key is added valid). The lock_timeout makes a busy Order fail the
-- migration instead of queueing writers.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "Order" ADD COLUMN "silentlySyncedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "ConversionOrderOccurrence" ADD CONSTRAINT "ConversionOrderOccurrence_orderId_Order_id_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
