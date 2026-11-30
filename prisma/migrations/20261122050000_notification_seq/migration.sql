ALTER TABLE "Notification" ADD COLUMN "seq" SERIAL NOT NULL;
CREATE UNIQUE INDEX "Notification_seq_key" ON "Notification"("seq");