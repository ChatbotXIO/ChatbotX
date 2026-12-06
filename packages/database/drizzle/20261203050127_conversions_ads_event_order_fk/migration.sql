-- The foreign keys to the busy Order table (AdsConversionEvent -> Order and MetaCapiEvent -> Order), in their
-- own short transaction: they take a lock on Order, which must never be held while AdsConversionRule or Import
-- are locked (the previous migration) or another busy table (Contact, Workspace) is. Added NOT VALID and
-- validated in the last migration of this series. The lock_timeout makes a busy table fail the migration
-- instead of queueing writers.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "AdsConversionEvent" ADD CONSTRAINT "AdsConversionEvent_storeOrderId_Order_id_fkey" FOREIGN KEY ("storeOrderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD CONSTRAINT "MetaCapiEvent_storeOrderId_Order_id_fkey" FOREIGN KEY ("storeOrderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;