-- The foreign keys to the busy Contact table, in their own short transaction so no other busy table is
-- locked meanwhile: the MetaCapiEvent -> Contact key (NOT VALID, validated in the last migration of this
-- series) and the key of the new, empty ContactConversion table (valid at once). The lock_timeout makes a
-- busy table fail the migration instead of queueing writers.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD CONSTRAINT "MetaCapiEvent_contactId_Contact_id_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;--> statement-breakpoint
ALTER TABLE "ContactConversion" ADD CONSTRAINT "ContactConversion_contactId_Contact_id_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;