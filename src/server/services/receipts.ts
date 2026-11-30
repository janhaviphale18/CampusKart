import { createWriteStream } from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import { prisma } from "@/lib/db";
import { rupees, sqlDate } from "../views";
import { storagePaths, ensureStorage } from "@/lib/storage";
import { reference } from "@/lib/crypto";

export type BillLine = { name: string; price: number };

export type BillSnapshot = {
  kind: "SALE" | "RENTAL";
  title: string;
  issued_on: string;
  buyer: string;
  buyer_email: string;
  seller: string;
  seller_email: string;
  lines: BillLine[];
  amount: number;
  deposit_amount: number | null;
  place: string;
  date: string;
  request_type: string;
  swapped_for: string | null;
  discount_percent: number;
  damage_note: string | null;
};

async function writePdf(receiptNo: string, snapshot: BillSnapshot): Promise<string> {
  await ensureStorage();
  const fileName = `${receiptNo}.pdf`;
  const relativePath = `receipts/${fileName}`;
  const target = path.join(storagePaths.receipts, fileName);

  await new Promise<void>((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 54 });
    const stream = doc.pipe(createWriteStream(target));
    stream.on("finish", () => resolve());
    stream.on("error", reject);
    doc.on("error", reject);

    doc.font("Helvetica-Bold").fontSize(20).text("CampusKart", { continued: false });
    doc.font("Helvetica").fontSize(9).fillColor("#555555");
    doc.text("Verified student marketplace - campus pickup only");
    doc.moveDown(1);
    doc.fillColor("#111111").font("Helvetica-Bold").fontSize(15).text(
      snapshot.kind === "RENTAL" ? "Rental receipt" : "Sale receipt"
    );
    doc.font("Helvetica").fontSize(10).text(`Receipt ${receiptNo}`);
    doc.text(`Issued ${snapshot.issued_on}`);
    doc.moveDown(1);

    doc.font("Helvetica-Bold").text(snapshot.title);
    doc.font("Helvetica");
    doc.moveDown(0.5);
    doc.text(`Buyer:  ${snapshot.buyer} <${snapshot.buyer_email}>`);
    doc.text(`Seller: ${snapshot.seller} <${snapshot.seller_email}>`);
    doc.moveDown(1);

    doc.font("Helvetica-Bold").text("Items");
    doc.moveDown(0.3);
    for (const line of snapshot.lines) {
      doc.font("Helvetica").text(`${line.name}`, { continued: true });
      doc.text(`Rs. ${line.price.toLocaleString("en-IN")}`, { align: "right" });
    }

    doc.moveDown(0.7);
    if (snapshot.discount_percent > 0) {
      doc.text(`Bundle discount: ${snapshot.discount_percent}%`, { align: "right" });
    }
    doc.font("Helvetica-Bold").text(`Total: Rs. ${snapshot.amount.toLocaleString("en-IN")}`, {
      align: "right",
    });
    if (snapshot.deposit_amount != null) {
      doc.font("Helvetica").text(
        `Refundable deposit: Rs. ${snapshot.deposit_amount.toLocaleString("en-IN")}`,
        { align: "right" }
      );
    }

    doc.moveDown(1);
    doc.font("Helvetica").text(`Handover: ${snapshot.place || "Campus pickup"}`);
    doc.text(`Date: ${snapshot.date}`);
    if (snapshot.swapped_for) doc.text(`Swapped for: ${snapshot.swapped_for}`);
    if (snapshot.damage_note) doc.text(`Damage note: ${snapshot.damage_note}`);
    doc.moveDown(1.5);
    doc.fontSize(8).fillColor("#666666").text(
      "Payment was settled in person by cash or UPI. CampusKart does not process payments and held no money for this deal.",
      { width: 460 }
    );
    doc.end();
  });

  return relativePath;
}

export async function receiptForSale(purchaseId: string) {
  const purchase = await prisma.purchase.findUnique({
    where: { id: purchaseId },
    include: {
      buyer: true,
      seller: true,
      listing: { include: { images: { orderBy: { sortOrder: "asc" } } } },
      receipt: true,
    },
  });
  if (!purchase) return null;
  if (purchase.receipt) return purchase.receipt;

  const snapshot = purchase.snapshot as {
    lines?: BillLine[];
    bundleName?: string;
    discountPercent?: number;
    title?: string;
    swappedFor?: string | null;
  };
  const lines = snapshot.lines?.length
    ? snapshot.lines
    : [{ name: purchase.listing.title, price: rupees(purchase.agreedPricePaise) }];

  const summary: BillSnapshot = {
    kind: "SALE",
    title: snapshot.bundleName ? `Bundle: ${snapshot.bundleName}` : purchase.listing.title,
    issued_on: sqlDate(new Date()) ?? "",
    buyer: `${purchase.buyer.firstName} ${purchase.buyer.lastName}`.trim(),
    buyer_email: purchase.buyer.email,
    seller: `${purchase.seller.firstName} ${purchase.seller.lastName}`.trim(),
    seller_email: purchase.seller.email,
    lines,
    amount: rupees(purchase.agreedPricePaise),
    deposit_amount: null,
    place: purchase.meetupLocation ?? purchase.listing.campus,
    date: sqlDate(purchase.completedAt ?? purchase.createdAt) ?? "",
    request_type: purchase.requestType,
    swapped_for: snapshot.swappedFor ?? null,
    discount_percent: snapshot.discountPercent ?? 0,
    damage_note: null,
  };

  const receiptNo = reference("CK-S");
  const pdfPath = await writePdf(receiptNo, summary);
  return prisma.transactionReceipt.create({
    data: { purchaseId: purchase.id, receiptNo, pdfPath, snapshot: summary },
  });
}

export async function receiptForRental(rentalId: string, damageNote = "") {
  const rental = await prisma.rental.findUnique({
    where: { id: rentalId },
    include: { listing: true, renter: true, owner: true, receipt: true },
  });
  if (!rental) return null;
  if (rental.receipt) return rental.receipt;

  const days = Math.max(
    1,
    Math.round((rental.endDate.getTime() - rental.startDate.getTime()) / 86400000) + 1
  );
  const summary: BillSnapshot = {
    kind: "RENTAL",
    title: rental.listing.title,
    issued_on: sqlDate(new Date()) ?? "",
    buyer: `${rental.renter.firstName} ${rental.renter.lastName}`.trim(),
    buyer_email: rental.renter.email,
    seller: `${rental.owner.firstName} ${rental.owner.lastName}`.trim(),
    seller_email: rental.owner.email,
    lines: [{ name: `${rental.listing.title} - ${days} day${days === 1 ? "" : "s"}`, price: rupees(rental.rentPaise) }],
    amount: rupees(rental.rentPaise),
    deposit_amount: null,
    place: rental.listing.campus || rental.listing.meetupInstructions || "",
    date:
      sqlDate(rental.startDate)?.slice(0, 10) +
      " to " +
      (sqlDate(rental.endDate)?.slice(0, 10) ?? ""),
    request_type: "RENTAL",
    swapped_for: null,
    discount_percent: 0,
    damage_note: damageNote || null,
  };

  const receiptNo = reference("CK-R");
  const pdfPath = await writePdf(receiptNo, summary);
  return prisma.transactionReceipt.create({
    data: { rentalId: rental.id, receiptNo, pdfPath, snapshot: summary },
  });
}

export async function receiptView(receiptId: string) {
  const receipt = await prisma.transactionReceipt.findUnique({ where: { id: receiptId } });
  if (!receipt) return null;
  const snapshot = receipt.snapshot as BillSnapshot;
  return {
    bill_id: receipt.id,
    bill_no: receipt.receiptNo,
    issued_on: receipt.generatedAt,
    amount: snapshot.amount,
    deposit_amount: snapshot.deposit_amount,
    pdf_path: receipt.pdfPath,
    buyer_emailed_on: null,
    seller_emailed_on: null,
    request_id: receipt.purchaseId,
    booking_id: receipt.rentalId,
    kind: snapshot.kind,
    buyer: snapshot.buyer,
    seller: snapshot.seller,
    buyer_email: snapshot.buyer_email,
    seller_email: snapshot.seller_email,
    lines: snapshot.lines,
    title: snapshot.title,
    place: snapshot.place,
    date: snapshot.date,
    request_type: snapshot.request_type,
    swapped_for: snapshot.swapped_for,
    discount_percent: snapshot.discount_percent,
    damage_note: snapshot.damage_note,
    buyer_id: null,
    seller_id: null,
  };
}
