-- Purchase now carries the request/offer lifecycle the UI already renders.
ALTER TABLE "Purchase"
  ADD COLUMN "requestType" TEXT NOT NULL DEFAULT 'BUY',
  ADD COLUMN "bundleId" TEXT,
  ADD COLUMN "offeredListingId" TEXT,
  ADD COLUMN "offeredPricePaise" INTEGER,
  ADD COLUMN "counterPricePaise" INTEGER,
  ADD COLUMN "counterAccepted" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "message" TEXT,
  ADD COLUMN "expiresAt" TIMESTAMP(3),
  ADD COLUMN "decidedAt" TIMESTAMP(3);

-- Receipts serve both sales and rentals.
ALTER TABLE "TransactionReceipt" ALTER COLUMN "purchaseId" DROP NOT NULL;
ALTER TABLE "TransactionReceipt" ADD COLUMN "rentalId" TEXT;
CREATE UNIQUE INDEX "TransactionReceipt_rentalId_key" ON "TransactionReceipt"("rentalId");
ALTER TABLE "TransactionReceipt"
  ADD CONSTRAINT "TransactionReceipt_rentalId_fkey"
  FOREIGN KEY ("rentalId") REFERENCES "Rental"("id") ON DELETE SET NULL ON UPDATE CASCADE;
