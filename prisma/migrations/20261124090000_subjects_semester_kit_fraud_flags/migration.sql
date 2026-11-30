-- Semester kit needs semester-scoped subjects; academic listings keep the
-- edition and target semester the sell form already collects.
ALTER TABLE "Subject"
  ADD COLUMN "semester" INTEGER,
  ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX "Subject_branchId_semester_isActive_idx"
  ON "Subject"("branchId", "semester", "isActive");

ALTER TABLE "Listing"
  ADD COLUMN "edition" TEXT,
  ADD COLUMN "targetSemester" INTEGER;

-- Fraud flags are raised from real platform signals and reviewed by an admin.
CREATE TABLE "FraudFlag" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "note" TEXT,
  "raisedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewedById" TEXT,
  "reviewedAt" TIMESTAMP(3),
  CONSTRAINT "FraudFlag_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FraudFlag_userId_reason_key" ON "FraudFlag"("userId", "reason");
CREATE INDEX "FraudFlag_status_raisedAt_idx" ON "FraudFlag"("status", "raisedAt");

ALTER TABLE "FraudFlag"
  ADD CONSTRAINT "FraudFlag_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FraudFlag"
  ADD CONSTRAINT "FraudFlag_reviewedById_fkey"
  FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
