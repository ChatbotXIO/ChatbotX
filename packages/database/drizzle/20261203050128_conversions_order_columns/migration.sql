-- The Order column and every foreign key to Order, in one short transaction that locks no other hot table.
-- The two event tables are locked first, so busy Order is never held while one of them is waited for, and
-- Order takes its strongest lock once (no lock upgrade, which could deadlock with a live order write). The
-- keys of the event tables are NOT VALID and validated in the last migration of this series; the key of the
-- ledger (created empty in this series) is valid at once.
LOCK TABLE "AdsConversionEvent", "MetaCapiEvent" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
ALTER TABLE "Order" ADD COLUMN "silentlySyncedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "ConversionOrderOccurrence" ADD CONSTRAINT "ConversionOrderOccurrence_orderId_Order_id_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsConversionEvent" ADD CONSTRAINT "AdsConversionEvent_storeOrderId_Order_id_fkey" FOREIGN KEY ("storeOrderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD CONSTRAINT "MetaCapiEvent_storeOrderId_Order_id_fkey" FOREIGN KEY ("storeOrderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
