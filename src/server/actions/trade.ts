import { prisma } from "@/lib/db";
import { badRequest, conflict, forbidden, notFound, tooMany } from "@/lib/errors";
import { requireUser, requireVerified } from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/notify";
import { createOtp, otpExpiry, otpMatches } from "@/lib/otp";
import { signedUrl } from "@/lib/storage";
import type { Input } from "../request";
import { mediaUrl, rupees, sqlDate } from "../views";
import { receiptForSale, receiptForRental, receiptView } from "../services/receipts";

const REQUEST_DAYS = 3;
const HANDOVER_MINUTES = () =>
  Number(process.env.HANDOVER_OTP_TTL_MINUTES || process.env.HANDOVER_OTP_MINUTES || 30);
const MAX_HANDOVER_ATTEMPTS = () => Number(process.env.HANDOVER_OTP_MAX_ATTEMPTS || 5);

type Snapshot = {
  targetKind?: "ITEM" | "BUNDLE";
  targetId?: string;
  targetName?: string;
  targetPrice?: number;
  targetCover?: string;
  bundleName?: string;
  bundleListingIds?: string[];
  lines?: Array<{ name: string; price: number }>;
  discountPercent?: number;
  swappedFor?: string | null;
};

type PurchaseRow = Awaited<ReturnType<typeof loadPurchase>>;

const purchaseInclude = {
  listing: { include: { images: { orderBy: { sortOrder: "asc" as const } }, seller: true } },
  buyer: { include: { student: true } },
  seller: { include: { student: true } },
  offeredListing: false,
  receipt: true,
  review: true,
} as const;

async function loadPurchase(id: string) {
  return prisma.purchase.findUnique({
    where: { id },
    include: {
      listing: { include: { images: { orderBy: { sortOrder: "asc" as const } } } },
      buyer: { include: { student: true } },
      seller: { include: { student: true } },
      receipt: true,
      review: true,
      otp: true,
    },
  });
}

function snapshotOf(purchase: { snapshot: unknown }): Snapshot {
  return (purchase.snapshot || {}) as Snapshot;
}

function displayStatus(purchase: {
  status: string;
  counterPricePaise: number | null;
  counterAccepted: boolean;
  cancelReason: string | null;
  expiresAt: Date | null;
}) {
  if (purchase.status === "COMPLETED") return "ACCEPTED";
  if (purchase.status === "CANCELLED") {
    return purchase.cancelReason?.startsWith("Rejected") ? "REJECTED" : "CANCELLED";
  }
  if (purchase.status === "PENDING") {
    if (purchase.expiresAt && purchase.expiresAt.getTime() < Date.now()) return "EXPIRED";
    if (purchase.counterPricePaise && !purchase.counterAccepted) return "COUNTERED";
  }
  return purchase.status;
}

function requestView(purchase: NonNullable<PurchaseRow>, side: "buyer" | "seller") {
  const snapshot = snapshotOf(purchase);
  const status = displayStatus(purchase);
  const sellerName = `${purchase.seller.firstName} ${purchase.seller.lastName}`.trim();
  const buyerName = `${purchase.buyer.firstName} ${purchase.buyer.lastName}`.trim();

  return {
    request_id: purchase.id,
    buyer_id: purchase.buyerId,
    seller_id: purchase.sellerId,
    request_type: purchase.requestType,
    message: purchase.message ?? "",
    offered_price: purchase.offeredPricePaise ? rupees(purchase.offeredPricePaise) : null,
    counter_price: purchase.counterPricePaise ? rupees(purchase.counterPricePaise) : null,
    counter_accepted: purchase.counterAccepted,
    agreed_price: purchase.agreedPricePaise ? rupees(purchase.agreedPricePaise) : null,
    offered_item_id: purchase.offeredListingId,
    item_id: purchase.listingId,
    bundle_id: purchase.bundleId,
    status,
    decided_on: sqlDate(purchase.decidedAt),
    handover_location: purchase.meetupLocation ?? "",
    handover_time: sqlDate(purchase.meetupAt),
    requested_on: sqlDate(purchase.createdAt),
    expires_on: sqlDate(purchase.expiresAt),
    target: {
      kind: snapshot.targetKind ?? (purchase.bundleId ? "BUNDLE" : "ITEM"),
      id: snapshot.targetId ?? purchase.bundleId ?? purchase.listingId,
      name: snapshot.targetName ?? purchase.listing.title,
      price: snapshot.targetPrice ?? rupees(purchase.agreedPricePaise),
      cover: snapshot.targetCover ?? mediaUrl(purchase.listing.images[0]?.path),
    },
    sold: purchase.status === "COMPLETED",
    bill_id: purchase.receipt?.id ?? null,
    pass: null as string | null,
    ...(side === "buyer"
      ? {
          seller: { user_id: purchase.sellerId, name: sellerName },
          offered_item_name: snapshot.swappedFor ?? null,
          rated: Boolean(purchase.review),
        }
      : {
          buyer_name: buyerName,
          buyer_semester: purchase.buyer.student?.semester ?? null,
          offered_item: purchase.offeredListingId ? null : null,
        }),
  };
}

async function offeredItemView(id: string | null) {
  if (!id) return null;
  const listing = await prisma.listing.findUnique({ where: { id }, include: { images: true } });
  if (!listing) return null;
  return {
    item_id: listing.id,
    item_name: listing.title,
    selling_price: rupees(listing.pricePaise),
    status: listing.status === "ACTIVE" ? "AVAILABLE" : listing.status,
  };
}

function parseMoment(value: string): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

async function targetFor(input: Input, user: { id: string }) {
  const bundleId = input.text("bundle_id");
  if (bundleId) {
    const bundle = await prisma.bundle.findUnique({
      where: { id: bundleId },
      include: {
        seller: true,
        items: { include: { listing: { include: { images: { orderBy: { sortOrder: "asc" } } } } } },
      },
    });
    if (!bundle) throw notFound("That bundle does not exist.");
    if (bundle.status !== "AVAILABLE") throw badRequest("That bundle is no longer available.");
    if (bundle.sellerId === user.id) throw badRequest("This bundle is already yours.");
    const items = bundle.items.map((item) => item.listing).filter((listing) => listing.status === "ACTIVE");
    if (items.length < 2) throw badRequest("Some items in this bundle are no longer available.");
    const total = items.reduce((sum, item) => sum + rupees(item.pricePaise), 0);
    const bundlePrice = Math.round(total * (1 - bundle.discountPercent / 100));
    return {
      listingId: items[0].id,
      sellerId: bundle.sellerId,
      bundleId: bundle.id,
      pricePaise: bundlePrice * 100,
      snapshot: {
        targetKind: "BUNDLE",
        targetId: bundle.id,
        targetName: bundle.name,
        targetPrice: bundlePrice,
        targetCover: mediaUrl(items[0].images[0]?.path),
        bundleName: bundle.name,
        bundleListingIds: items.map((item) => item.id),
        lines: items.map((item) => ({ name: item.title, price: rupees(item.pricePaise) })),
        discountPercent: bundle.discountPercent,
      } satisfies Snapshot,
    };
  }

  const itemId = input.text("item_id");
  if (!itemId) throw badRequest("Choose an item or bundle first.");
  const listing = await prisma.listing.findUnique({
    where: { id: itemId },
    include: { images: { orderBy: { sortOrder: "asc" } } },
  });
  if (!listing) throw notFound("That listing does not exist.");
  if (listing.type !== "SALE") throw badRequest("That listing is a rental. Book it from its own page.");
  if (listing.status !== "ACTIVE") throw badRequest("That item is no longer available.");
  if (listing.sellerId === user.id) throw badRequest("This item is already yours.");

  return {
    listingId: listing.id,
    sellerId: listing.sellerId,
    bundleId: null,
    pricePaise: listing.pricePaise,
    snapshot: {
      targetKind: "ITEM",
      targetId: listing.id,
      targetName: listing.title,
      targetPrice: rupees(listing.pricePaise),
      targetCover: mediaUrl(listing.images[0]?.path),
      lines: [{ name: listing.title, price: rupees(listing.pricePaise) }],
      discountPercent: 0,
    } satisfies Snapshot,
  };
}

export const actions = {
  async sendRequest(input: Input) {
    const user = await requireVerified();
    const target = await targetFor(input, user);
    const type = input.text("request_type", "BUY").toUpperCase();
    if (!["BUY", "OFFER", "SWAP"].includes(type)) throw badRequest("Choose how you want to buy.");

    const prior = await prisma.purchase.findFirst({
      where: {
        buyerId: user.id,
        listingId: target.listingId,
        status: { in: ["PENDING", "ACCEPTED"] },
        ...(target.bundleId ? { bundleId: target.bundleId } : {}),
      },
    });
    if (prior) throw conflict("You already have an open request for this item.");

    let offeredPricePaise: number | null = null;
    let offeredListingId: string | null = null;
    let swappedFor: string | null = null;
    let agreedPaise = target.pricePaise;

    if (type === "OFFER") {
      const offer = input.number("offered_price", 0);
      if (!(offer > 0)) throw badRequest("Enter the price you want to offer.");
      if (offer * 100 > target.pricePaise) throw badRequest("Your offer cannot be above the asking price.");
      offeredPricePaise = Math.round(offer * 100);
      agreedPaise = offeredPricePaise;
    }

    if (type === "SWAP") {
      const swapId = input.text("offered_item_id");
      if (!swapId) throw badRequest("Choose which of your items you want to swap.");
      const offered = await prisma.listing.findUnique({ where: { id: swapId } });
      if (!offered || offered.sellerId !== user.id) throw badRequest("You can only swap your own item.");
      if (offered.status !== "ACTIVE") throw badRequest("That item of yours is no longer available.");
      if (offered.id === target.listingId) throw badRequest("Choose a different item to swap.");
      offeredListingId = offered.id;
      swappedFor = offered.title;
      agreedPaise = 0;
    }

    const message = input.text("message").slice(0, 100);
    const purchase = await prisma.purchase.create({
      data: {
        listingId: target.listingId,
        bundleId: target.bundleId,
        buyerId: user.id,
        sellerId: target.sellerId,
        agreedPricePaise: agreedPaise,
        requestType: type,
        offeredListingId,
        offeredPricePaise,
        message: message || null,
        expiresAt: new Date(Date.now() + REQUEST_DAYS * 86400000),
        snapshot: {
          ...target.snapshot,
          swappedFor,
        },
      },
    });

    await notify(
      target.sellerId,
      "PURCHASE",
      type === "SWAP" ? "New swap request" : type === "OFFER" ? "New price offer" : "New buy request",
      `${user.name} sent a request for ${target.snapshot.targetName}.`,
      "#/requests?tab=inbox"
    );

    return { ok: true, request_id: purchase.id };
  },

  async myRequests() {
    const user = await requireUser();
    await expireOld(user.id);
    const rows = await prisma.purchase.findMany({
      where: { buyerId: user.id },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        listing: { include: { images: { orderBy: { sortOrder: "asc" } } } },
        buyer: { include: { student: true } },
        seller: { include: { student: true } },
        receipt: true,
        review: true,
        otp: true,
      },
    });
    return rows.map((row) => requestView(row, "buyer"));
  },

  async incomingRequests() {
    const user = await requireUser();
    await expireOld(user.id);
    const rows = await prisma.purchase.findMany({
      where: { sellerId: user.id },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        listing: { include: { images: { orderBy: { sortOrder: "asc" } } } },
        buyer: { include: { student: true } },
        seller: { include: { student: true } },
        receipt: true,
        review: true,
        otp: true,
      },
    });

    const views = [];
    for (const row of rows) {
      const view = requestView(row, "seller");
      const offered = await offeredItemView(row.offeredListingId);
      views.push({ ...view, offered_item: offered });
    }
    return views;
  },

  async decideRequest(input: Input) {
    const user = await requireVerified();
    const purchase = await loadPurchase(input.text("request_id"));
    if (!purchase) throw notFound("That request does not exist.");
    if (purchase.sellerId !== user.id) throw forbidden("Only the seller can answer this request.");
    if (purchase.status !== "PENDING") throw badRequest("This request has already been answered.");

    const decision = input.text("decision").toUpperCase();
    const buyerLabel = `${purchase.buyer.firstName} ${purchase.buyer.lastName}`.trim();

    if (decision === "REJECT") {
      await prisma.purchase.update({
        where: { id: purchase.id },
        data: {
          status: "CANCELLED",
          cancelReason: "Rejected by the seller.",
          decidedAt: new Date(),
        },
      });
      await notify(purchase.buyerId, "PURCHASE", "Request declined", `${buyerLabel}, the seller declined your request.`, "#/requests");
      return { ok: true };
    }

    if (decision === "COUNTER") {
      if (purchase.requestType !== "OFFER") throw badRequest("You can only counter a price offer.");
      if (purchase.counterPricePaise != null) throw badRequest("You already sent a counter for this request.");
      const counter = input.number("counter_price", 0);
      const counterPaise = Math.round(counter * 100);
      const snapshot = snapshotOf(purchase);
      const askingPaise = snapshot.targetPrice ? snapshot.targetPrice * 100 : purchase.agreedPricePaise;
      const floorPaise = purchase.offeredPricePaise ?? 0;
      if (!(counter > 0) || counterPaise > askingPaise || counterPaise < floorPaise) {
        throw badRequest("Enter a counter price between the buyer's offer and the asking price.");
      }
      await prisma.purchase.update({
        where: { id: purchase.id },
        data: { counterPricePaise: counterPaise, decidedAt: new Date() },
      });
      await notify(purchase.buyerId, "OFFER", "Seller countered", `Your offer for ${snapshot.targetName} was countered at Rs. ${counter}.`, "#/requests");
      return { ok: true };
    }

    if (decision !== "ACCEPT") throw badRequest("Unknown decision.");

    const location = input.text("handover_location");
    if (!location) throw badRequest("Choose a handover place.");
    const when = parseMoment(input.text("handover_time"));
    if (!when) throw badRequest("Choose a handover time.");

    const snapshot = snapshotOf(purchase);
    const agreedPricePaise =
      purchase.requestType === "OFFER"
        ? purchase.offeredPricePaise ?? purchase.agreedPricePaise
        : purchase.requestType === "SWAP"
          ? 0
          : snapshot.targetPrice
            ? snapshot.targetPrice * 100
            : purchase.agreedPricePaise;

    await prisma.$transaction(async (tx) => {
      await tx.purchase.update({
        where: { id: purchase.id },
        data: {
          status: "ACCEPTED",
          agreedPricePaise,
          meetupLocation: location,
          meetupAt: when,
          decidedAt: new Date(),
        },
      });
      if (purchase.bundleId) {
        await tx.bundle.update({ where: { id: purchase.bundleId }, data: { status: "REQUESTED" } });
      } else {
        await tx.listing.update({ where: { id: purchase.listingId }, data: { status: "RESERVED" } });
      }
    });

    const others = await prisma.purchase.findMany({
      where: {
        listingId: purchase.listingId,
        id: { not: purchase.id },
        status: "PENDING",
        ...(purchase.bundleId ? { bundleId: purchase.bundleId } : {}),
      },
    });
    for (const other of others) {
      await prisma.purchase.update({
        where: { id: other.id },
        data: { status: "CANCELLED", cancelReason: "Item was taken by another buyer." },
      });
      await notify(other.buyerId, "PURCHASE", "Item taken", `${snapshot.targetName} was accepted by another buyer.`, "#/requests");
    }

    await notify(
      purchase.buyerId,
      "PURCHASE",
      "Request accepted",
      `Your request for ${snapshot.targetName} was accepted. Meet at ${location}.`,
      "#/requests"
    );

    return { ok: true };
  },

  async respondCounter(input: Input) {
    const user = await requireUser();
    const purchase = await loadPurchase(input.text("request_id"));
    if (!purchase) throw notFound("That request does not exist.");
    if (purchase.buyerId !== user.id) throw forbidden("This is not your request.");
    if (purchase.status !== "PENDING" || !purchase.counterPricePaise) {
      throw badRequest("There is no counter offer to answer.");
    }

    const accept = input.truthy("accept") || input.text("accept") === "true";
    if (!accept) {
      await prisma.purchase.update({
        where: { id: purchase.id },
        data: { status: "CANCELLED", cancelReason: "Buyer declined the counter offer.", decidedAt: new Date() },
      });
      await notify(purchase.sellerId, "OFFER", "Counter declined", `${user.name} declined your counter.`, "#/requests?tab=inbox");
      return { ok: true };
    }

    await prisma.purchase.update({
      where: { id: purchase.id },
      data: {
        status: "ACCEPTED",
        counterAccepted: true,
        agreedPricePaise: purchase.counterPricePaise,
        decidedAt: new Date(),
      },
    });
    await notify(
      purchase.sellerId,
      "OFFER",
      "Counter accepted",
      `${user.name} accepted your counter. Choose a handover place and time.`,
      "#/requests?tab=inbox"
    );
    return { ok: true };
  },

  async cancelRequest(input: Input) {
    const user = await requireUser();
    const purchase = await loadPurchase(input.text("request_id"));
    if (!purchase) throw notFound("That request does not exist.");
    if (purchase.buyerId !== user.id) throw forbidden("This is not your request.");
    if (!["PENDING", "ACCEPTED"].includes(purchase.status)) throw badRequest("This request cannot be cancelled now.");
    if (purchase.status === "ACCEPTED") throw badRequest("This deal is accepted. Ask the seller to cancel it.");

    await prisma.purchase.update({
      where: { id: purchase.id },
      data: { status: "CANCELLED", cancelReason: "Cancelled by the buyer.", cancelledAt: new Date() },
    });
    await notify(purchase.sellerId, "PURCHASE", "Request cancelled", `${user.name} cancelled their request.`, "#/requests?tab=inbox");
    return { ok: true };
  },

  async handoverCode(input: Input) {
    const user = await requireUser();
    const purchase = await loadPurchase(input.text("request_id"));
    if (!purchase) throw notFound("That request does not exist.");
    if (purchase.buyerId !== user.id) throw forbidden("Only the buyer can show the handover code.");
    if (!["ACCEPTED", "MEETUP_SCHEDULED", "AWAITING_HANDOVER"].includes(purchase.status)) {
      throw badRequest("The seller has to accept your request first.");
    }
    if (!rateLimit(`handover:${purchase.id}`, 10, 600)) {
      throw tooMany("Too many codes requested. Wait a few minutes.");
    }

    const scope = `handover:${purchase.id}`;
    const { code, hash } = createOtp(scope);
    await prisma.transactionOtp.upsert({
      where: { purchaseId: purchase.id },
      update: { codeHash: hash, expiresAt: otpExpiry(HANDOVER_MINUTES()), attempts: 0, usedAt: null },
      create: {
        purchaseId: purchase.id,
        codeHash: hash,
        expiresAt: otpExpiry(HANDOVER_MINUTES()),
        maxAttempts: MAX_HANDOVER_ATTEMPTS(),
      },
    });
    await audit(user.id, "HANDOVER_CODE", "Purchase", purchase.id);
    return { ok: true, request_id: purchase.id, code, expires_in_minutes: HANDOVER_MINUTES() };
  },

  async markSold(input: Input) {
    const user = await requireVerified();
    const purchase = await loadPurchase(input.text("request_id"));
    if (!purchase) throw notFound("That request does not exist.");
    if (purchase.sellerId !== user.id) throw forbidden("Only the seller can complete this sale.");
    if (purchase.status !== "ACCEPTED") throw badRequest("Accept the request before completing the sale.");

    const code = input.text("pass").trim();
    if (!/^\d{6}$/.test(code)) throw badRequest("Enter the buyer's 6-digit handover code.");

    const otp = await prisma.transactionOtp.findUnique({ where: { purchaseId: purchase.id } });
    if (!otp || otp.usedAt) throw badRequest("Ask the buyer to show a fresh handover code.");
    if (otp.expiresAt.getTime() < Date.now()) throw badRequest("That handover code expired. Ask the buyer for a new one.");
    if (otp.attempts >= otp.maxAttempts) throw tooMany("Too many wrong codes. Ask the buyer for a new one.");

    const matched = otpMatches(`handover:${purchase.id}`, code, otp.codeHash);
    await prisma.transactionOtp.update({
      where: { id: otp.id },
      data: { attempts: { increment: 1 }, usedAt: matched ? new Date() : null },
    });
    if (!matched) {
      const remaining = otp.maxAttempts - otp.attempts - 1;
      throw badRequest(
        remaining > 0
          ? `That handover code is wrong. ${remaining} attempt${remaining === 1 ? "" : "s"} left.`
          : "That handover code is wrong. Ask the buyer for a new one."
      );
    }

    const payment = input.text("payment_method", "CASH").toUpperCase();
    const snapshot = snapshotOf(purchase);
    const now = new Date();

    await prisma.$transaction(async (tx) => {
      await tx.purchase.update({
        where: { id: purchase.id },
        data: {
          status: "COMPLETED",
          completedAt: now,
          paymentMethod: payment === "UPI" ? "UPI" : "CASH",
        },
      });
      if (snapshot.bundleListingIds?.length) {
        await tx.listing.updateMany({
          where: { id: { in: snapshot.bundleListingIds } },
          data: { status: "SOLD", soldAt: now },
        });
        await tx.bundle.updateMany({
          where: { id: purchase.bundleId ?? "__none__" },
          data: { status: "SOLD" },
        });
      } else {
        await tx.listing.update({
          where: { id: purchase.listingId },
          data: { status: "SOLD", soldAt: now },
        });
      }
      await tx.purchase.updateMany({
        where: { listingId: purchase.listingId, id: { not: purchase.id }, status: { in: ["PENDING", "ACCEPTED"] } },
        data: { status: "CANCELLED", cancelReason: "Item was sold to another buyer." },
      });
    });

    const receipt = await receiptForSale(purchase.id);
    await notify(purchase.buyerId, "RECEIPT", "Purchase complete", `Your receipt for ${snapshot.targetName} is ready.`, receipt ? `#/bill/${receipt.id}` : "#/requests");
    await notify(purchase.sellerId, "RECEIPT", "Sale complete", `Receipt for ${snapshot.targetName} is ready.`, receipt ? `#/bill/${receipt.id}` : "#/requests?tab=inbox");

    return { ok: true, bill_id: receipt?.id ?? null };
  },

  async bill(input: Input) {
    const user = await requireUser();
    const receipt = await prisma.transactionReceipt.findUnique({
      where: { id: input.text("bill_id") },
      include: { purchase: true, rental: true },
    });
    if (!receipt) throw notFound("That bill does not exist.");

    const allowed =
      user.role === "ADMIN" ||
      user.role === "SUPER_ADMIN" ||
      receipt.purchase?.buyerId === user.id ||
      receipt.purchase?.sellerId === user.id ||
      receipt.rental?.renterId === user.id ||
      receipt.rental?.ownerId === user.id;
    if (!allowed) throw forbidden("This bill belongs to someone else.");

    const view = await receiptView(receipt.id);
    if (!view) throw notFound("That bill does not exist.");
    return {
      ...view,
      pdf_path: signedUrl(receipt.pdfPath, 600),
      buyer_id: receipt.purchase?.buyerId ?? receipt.rental?.renterId ?? null,
      seller_id: receipt.purchase?.sellerId ?? receipt.rental?.ownerId ?? null,
    };
  },

  async rate(input: Input) {
    const user = await requireUser();
    const purchase = await loadPurchase(input.text("request_id"));
    if (!purchase) throw notFound("That deal does not exist.");
    if (purchase.buyerId !== user.id) throw forbidden("Only the buyer can rate this deal.");
    if (purchase.status !== "COMPLETED") throw badRequest("You can rate a deal after it is complete.");
    if (purchase.review) throw conflict("You already rated this deal.");

    const stars = Math.round(input.number("stars", 0));
    if (stars < 1 || stars > 5) throw badRequest("Choose between 1 and 5 stars.");
    const comment = input.text("review").slice(0, 100);

    await prisma.review.create({
      data: {
        purchaseId: purchase.id,
        authorId: user.id,
        subjectId: purchase.sellerId,
        rating: stars,
        comment: comment || null,
      },
    });
    await notify(purchase.sellerId, "TRANSACTION", "New rating", `${user.name} rated you ${stars} star${stars === 1 ? "" : "s"}.`, `#/seller/${purchase.sellerId}`);
    return { ok: true };
  },

  async report(input: Input) {
    const user = await requireVerified();
    const itemId = input.text("item_id");
    const listing = await prisma.listing.findUnique({ where: { id: itemId } });
    if (!listing) throw notFound("That item does not exist.");
    if (listing.sellerId === user.id) throw badRequest("You cannot report your own listing.");
    if (!rateLimit(`report:${user.id}`, 8, 3600)) throw tooMany("You have reported several items. The admin team is looking.");

    const open = await prisma.report.findFirst({
      where: { reporterId: user.id, targetType: "LISTING", targetId: itemId, status: { in: ["OPEN", "UNDER_REVIEW"] } },
    });
    if (open) throw conflict("You already reported this item.");

    await prisma.report.create({
      data: {
        reporterId: user.id,
        targetType: "LISTING",
        targetId: itemId,
        reason: input.text("reason", "OTHER").toUpperCase().slice(0, 40),
        details: input.text("details").slice(0, 100) || null,
      },
    });
    return { ok: true };
  },

  async clearoutPreview() {
    const user = await requireVerified();
    const rows = await prisma.listing.findMany({
      where: { sellerId: user.id, status: "ACTIVE", type: "SALE" },
      orderBy: { createdAt: "asc" },
      include: { images: true },
    });

    return rows.map((listing) => {
      const price = rupees(listing.pricePaise);
      const floor = Math.max(1, Math.round(price * 0.4));
      const days = Math.floor((Date.now() - listing.createdAt.getTime()) / 86400000);
      const steps = Math.max(0, Math.floor(days / 14));
      const newPrice = Math.max(floor, Math.round(price * Math.pow(0.95, steps)));
      return {
        item_id: listing.id,
        item_name: listing.title,
        original_price: rupees(listing.originalPricePaise ?? listing.pricePaise),
        current_price: price,
        new_price: newPrice,
        floor_price: floor,
        days_listed: days,
        eligible: newPrice < price,
        reason: newPrice < price ? "" : "Price is already at the clearout floor.",
      };
    });
  },

  async clearoutApply(input: Input) {
    const user = await requireVerified();
    const ids = input.list("item_ids");
    if (!ids.length) throw badRequest("Tick at least one item to reduce.");

    const rows = await prisma.listing.findMany({
      where: { id: { in: ids }, sellerId: user.id, status: "ACTIVE", type: "SALE" },
    });
    let updated = 0;
    for (const listing of rows) {
      const price = rupees(listing.pricePaise);
      const floor = Math.max(1, Math.round(price * 0.4));
      const days = Math.floor((Date.now() - listing.createdAt.getTime()) / 86400000);
      const steps = Math.max(0, Math.floor(days / 14));
      const newPrice = Math.max(floor, Math.round(price * Math.pow(0.95, steps)));
      if (newPrice >= price) continue;
      await prisma.listing.update({ where: { id: listing.id }, data: { pricePaise: newPrice * 100 } });
      updated += 1;
    }
    return { ok: true, updated };
  },
};

async function expireOld(userId: string) {
  await prisma.purchase.updateMany({
    where: {
      OR: [{ buyerId: userId }, { sellerId: userId }],
      status: "PENDING",
      expiresAt: { lt: new Date() },
    },
    data: { status: "EXPIRED", cancelledAt: new Date(), cancelReason: "No answer within three days." },
  });
}
