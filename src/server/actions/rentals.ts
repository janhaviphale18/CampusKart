import { prisma } from "@/lib/db";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { requireUser, requireVerified } from "@/lib/auth";
import { storeImage } from "@/lib/storage";
import { notify } from "@/lib/notify";
import type { Input } from "../request";
import { mediaUrl, paged, rupees, sqlDate, trustCard } from "../views";
import { receiptForRental } from "../services/receipts";

const PER_PAGE = 12;
const DAY = 86400000;

type RentalRow = NonNullable<Awaited<ReturnType<typeof loadRental>>>;

const rentalInclude = {
  listing: { include: { images: { orderBy: { sortOrder: "asc" as const } }, category: true } },
  owner: { include: { student: true } },
  renter: { include: { student: true } },
  receipt: true,
} as const;

async function loadRental(id: string) {
  return prisma.rental.findUnique({ where: { id }, include: rentalInclude });
}

function condition(value: string) {
  const upper = value.toUpperCase();
  if (upper === "POOR") return "FAIR" as const;
  if (["NEW", "LIKE_NEW", "GOOD", "FAIR"].includes(upper)) {
    return upper as "NEW" | "LIKE_NEW" | "GOOD" | "FAIR";
  }
  return "GOOD" as const;
}

function rentalStatus(status: string) {
  if (status === "ACTIVE" || status === "OVERDUE") return "HANDED_OVER";
  if (status === "COMPLETED") return "RETURNED";
  return status;
}

function rentalView(rental: RentalRow, booked: Array<{ startDate: Date; endDate: Date }> = []) {
  const listing = rental.listing;
  return {
    rental_item_id: listing.id,
    listing_id: listing.id,
    rental_name: listing.title,
    name: listing.title,
    description: listing.description,
    item_condition: listing.condition,
    pickup_location: listing.campus || listing.meetupInstructions || "",
    status: listing.status === "ACTIVE" ? "AVAILABLE" : listing.status === "REMOVED" ? "REMOVED" : listing.status,
    listed_on: sqlDate(listing.createdAt),
    owner_id: listing.sellerId,
    category_id: listing.categoryId,
    category_name: listing.category?.name ?? "",
    cover: mediaUrl(listing.images[0]?.path),
    images: listing.images.map((image) => mediaUrl(image.path)),
    discount_percent: 0,
    rate_per_day: rupees(listing.rentPricePaise ?? listing.pricePaise),
    deposit_amount: null as number | null,
    max_days: listing.maxDuration ?? 14,
    owner: trustCard(rental.owner),
    booked: booked.map((entry) => ({
      start_date: dateOnly(entry.startDate),
      end_date: dateOnly(entry.endDate),
    })),
  };
}

function dateOnly(value: Date) {
  return new Date(value).toISOString().slice(0, 10);
}

function daysBetween(start: Date, end: Date) {
  return Math.max(1, Math.round((end.getTime() - start.getTime()) / DAY) + 1);
}

function bookingView(rental: RentalRow) {
  const days = daysBetween(rental.startDate, rental.endDate);
  const late = rental.status === "ACTIVE" && rental.endDate.getTime() < Date.now();
  return {
    booking_id: rental.id,
    rental_item_id: rental.listingId,
    renter_id: rental.renterId,
    buyer_id: rental.renterId,
    start_date: dateOnly(rental.startDate),
    end_date: dateOnly(rental.endDate),
    requested_on: sqlDate(rental.createdAt),
    status: late ? "HANDED_OVER" : rentalStatus(rental.status),
    handed_over_on: sqlDate(rental.handoverAt),
    returned_on: sqlDate(rental.returnedAt),
    damage_note: rental.damageNote ?? "",
    late_notified: late,
    rental_name: rental.listing.title,
    cover: mediaUrl(rental.listing.images[0]?.path),
    owner_id: rental.ownerId,
    owner_name: `${rental.owner.firstName} ${rental.owner.lastName}`.trim(),
    renter_name: `${rental.renter.firstName} ${rental.renter.lastName}`.trim(),
    rental_days: days,
    total_rent: rupees(rental.rentPaise),
    deposit_amount: null as number | null,
    rate_per_day: rupees(rental.listing.rentPricePaise ?? rental.listing.pricePaise),
    pickup_location: rental.listing.campus || rental.listing.meetupInstructions || "",
    is_late: late,
    bill_id: rental.receipt?.id ?? null,
  };
}

function parseDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export const actions = {
  async listRentals(input: Input) {
    const page = Math.max(1, input.number("page", 1));
    const search = input.text("q");
    const maxRate = input.number("max_rate", 0);
    const sort = input.text("sort");

    const where = {
      type: "RENT" as const,
      status: "ACTIVE" as const,
      ...(search
        ? {
            OR: [
              { title: { contains: search, mode: "insensitive" as const } },
              { description: { contains: search, mode: "insensitive" as const } },
            ],
          }
        : {}),
      ...(input.text("category_id") ? { categoryId: input.text("category_id") } : {}),
      ...(maxRate > 0 ? { rentPricePaise: { lte: Math.round(maxRate * 100) } } : {}),
    };

    const [total, rows] = await Promise.all([
      prisma.listing.count({ where }),
      prisma.listing.findMany({
        where,
        include: {
          images: { orderBy: { sortOrder: "asc" } },
          category: true,
          seller: { include: { student: true } },
        },
        orderBy: sort === "price_asc" ? { rentPricePaise: "asc" } : { createdAt: "desc" },
        skip: (page - 1) * PER_PAGE,
        take: PER_PAGE,
      }),
    ]);

    const items = rows.map((listing) =>
      rentalView({
        id: listing.id,
        listingId: listing.id,
        renterId: "",
        ownerId: listing.sellerId,
        startDate: listing.createdAt,
        endDate: listing.createdAt,
        rentPaise: listing.rentPricePaise ?? listing.pricePaise,
        status: "PENDING",
        note: null,
        createdAt: listing.createdAt,
        updatedAt: listing.updatedAt,
        acceptedAt: null,
        handoverAt: null,
        returnedAt: null,
        cancelReason: null,
        damageNote: null,
        listing,
        owner: listing.seller,
        renter: listing.seller,
        receipt: null,
      })
    );

    return paged(items, total, page, PER_PAGE);
  },

  async getRental(input: Input) {
    const listing = await prisma.listing.findUnique({
      where: { id: input.text("rental_item_id") },
      include: {
        images: { orderBy: { sortOrder: "asc" } },
        category: true,
        seller: { include: { student: true } },
        rentals: {
          where: { status: { in: ["ACCEPTED", "ACTIVE", "OVERDUE"] } },
          select: { startDate: true, endDate: true },
        },
      },
    });
    if (!listing || listing.type !== "RENT") throw notFound("That rental does not exist.");

    const user = await requireUser().catch(() => null);
    const mine = user
      ? await prisma.rental.findMany({
          where: { listingId: listing.id, renterId: user.id },
          include: rentalInclude,
          orderBy: { createdAt: "desc" },
        })
      : [];

    return {
      rental: rentalView(
        {
          id: "",
          listingId: listing.id,
          renterId: "",
          ownerId: listing.sellerId,
          startDate: listing.createdAt,
          endDate: listing.createdAt,
          rentPaise: listing.rentPricePaise ?? listing.pricePaise,
          status: "PENDING",
          note: null,
          createdAt: listing.createdAt,
          updatedAt: listing.updatedAt,
          acceptedAt: null,
          handoverAt: null,
          returnedAt: null,
          cancelReason: null,
          damageNote: null,
          listing,
          owner: listing.seller,
          renter: listing.seller,
          receipt: null,
        },
        listing.rentals
      ),
      my_bookings: mine.map(bookingView),
    };
  },

  async createRental(input: Input) {
    const user = await requireVerified();
    const title = input.text("rental_name");
    const description = input.text("description");
    const categoryId = input.text("category_id");
    const rate = input.number("rate_per_day", 0);
    const maxDays = Math.round(input.number("max_days", 0));
    const photos = input.files("photos");

    if (!title) throw badRequest("Enter a name for the rental item.");
    if (description.length < 30) throw badRequest("Write at least 30 characters in the description.");
    if (!categoryId) throw badRequest("Select a category.");
    if (!(rate > 0)) throw badRequest("Enter the rent per day.");
    if (maxDays < 1 || maxDays > 30) throw badRequest("The longest rental must be between 1 and 30 days.");
    if (photos.length < 3) throw badRequest("Add at least 3 clear photos.");
    if (photos.length > 5) throw badRequest("Add at most 5 photos.");

    const category = await prisma.category.findUnique({ where: { id: categoryId } });
    if (!category) throw badRequest("Select a valid category.");

    const stored = [];
    for (const [index, photo] of photos.entries()) {
      const saved = await storeImage(photo, "listings");
      stored.push({ ...saved, sortOrder: index });
    }

    const listing = await prisma.listing.create({
      data: {
        sellerId: user.id,
        collegeId: user.collegeId as string,
        categoryId,
        title: title.slice(0, 90),
        description: description.slice(0, 2000),
        type: "RENT",
        condition: condition(input.text("item_condition", "GOOD")),
        pricePaise: Math.round(rate * 100),
        rentPricePaise: Math.round(rate * 100),
        pricingUnit: "DAY",
        minDuration: 1,
        maxDuration: maxDays,
        campus: input.text("pickup_location") || "LAVALE",
        meetupInstructions: input.optional("pickup_location"),
        status: "ACTIVE",
        images: {
          create: stored.map((image) => ({
            path: image.relativePath,
            sortOrder: image.sortOrder,
            width: image.width,
            height: image.height,
          })),
        },
      },
    });

    return { ok: true, rental_item_id: listing.id };
  },

  async withdrawRental(input: Input) {
    const user = await requireVerified();
    const listing = await prisma.listing.findUnique({
      where: { id: input.text("rental_item_id") },
      include: { rentals: { where: { status: { in: ["ACCEPTED", "ACTIVE", "OVERDUE"] } } } },
    });
    if (!listing || listing.type !== "RENT") throw notFound("That rental does not exist.");
    if (listing.sellerId !== user.id) throw forbidden("You can only withdraw your own rental.");
    if (listing.rentals.length) throw conflict("This item has a live booking, so it cannot be withdrawn yet.");

    await prisma.listing.update({ where: { id: listing.id }, data: { status: "REMOVED" } });
    return { ok: true };
  },

  async requestRental(input: Input) {
    const user = await requireVerified();
    const listing = await prisma.listing.findUnique({
      where: { id: input.text("rental_item_id") },
      include: { seller: true },
    });
    if (!listing || listing.type !== "RENT") throw notFound("That rental does not exist.");
    if (listing.status !== "ACTIVE") throw badRequest("That rental is not available right now.");
    if (listing.sellerId === user.id) throw badRequest("This rental item is your own.");

    const start = parseDate(input.text("start_date"));
    const end = parseDate(input.text("end_date"));
    if (!start || !end) throw badRequest("Choose a start date and an end date.");
    if (end.getTime() < start.getTime()) throw badRequest("The end date cannot be before the start date.");
    const days = daysBetween(start, end);
    if (days > (listing.maxDuration ?? 14)) {
      throw badRequest(`This item can be rented for at most ${listing.maxDuration ?? 14} days.`);
    }

    const clash = await prisma.rental.findFirst({
      where: {
        listingId: listing.id,
        status: { in: ["ACCEPTED", "ACTIVE", "OVERDUE"] },
        startDate: { lte: end },
        endDate: { gte: start },
      },
    });
    if (clash) throw conflict("Those dates overlap a confirmed booking. Pick another window.");

    const ratePaise = listing.rentPricePaise ?? listing.pricePaise;
    const rental = await prisma.rental.create({
      data: {
        listingId: listing.id,
        renterId: user.id,
        ownerId: listing.sellerId,
        startDate: start,
        endDate: end,
        rentPaise: ratePaise * days,
        note: input.text("note").slice(0, 200) || null,
      },
    });

    await notify(
      listing.sellerId,
      "RENTAL",
      "New rental request",
      `${user.name} asked to rent ${listing.title} for ${days} day${days === 1 ? "" : "s"}.`,
      "#/my-rentals?tab=owner"
    );

    return { ok: true, booking_id: rental.id };
  },

  async myRentals() {
    const user = await requireUser();
    const [asRenter, asOwner, mine] = await Promise.all([
      prisma.rental.findMany({
        where: { renterId: user.id },
        include: rentalInclude,
        orderBy: { createdAt: "desc" },
      }),
      prisma.rental.findMany({
        where: { ownerId: user.id },
        include: rentalInclude,
        orderBy: { createdAt: "desc" },
      }),
      prisma.listing.findMany({
        where: { sellerId: user.id, type: "RENT" },
        include: {
          images: { orderBy: { sortOrder: "asc" } },
          category: true,
          seller: { include: { student: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
    ]);

    return {
      as_renter: asRenter.map(bookingView),
      as_owner: asOwner.map(bookingView),
      my_rentals: mine.map((listing) =>
        rentalView({
          id: "",
          listingId: listing.id,
          renterId: "",
          ownerId: user.id,
          startDate: listing.createdAt,
          endDate: listing.createdAt,
          rentPaise: listing.rentPricePaise ?? listing.pricePaise,
          status: "PENDING",
          note: null,
          createdAt: listing.createdAt,
          updatedAt: listing.updatedAt,
          acceptedAt: null,
          handoverAt: null,
          returnedAt: null,
          cancelReason: null,
          damageNote: null,
          listing,
          owner: listing.seller,
          renter: listing.seller,
          receipt: null,
        })
      ),
    };
  },

  async decideRental(input: Input) {
    const user = await requireUser();
    const rental = await loadRental(input.text("booking_id"));
    if (!rental) throw notFound("That booking does not exist.");
    if (rental.ownerId !== user.id) throw forbidden("Only the owner can answer this booking.");
    if (rental.status !== "PENDING") throw badRequest("This booking has already been answered.");

    const accept = input.text("decision").toUpperCase() === "ACCEPT";
    await prisma.rental.update({
      where: { id: rental.id },
      data: {
        status: accept ? "ACCEPTED" : "REJECTED",
        acceptedAt: accept ? new Date() : null,
        cancelReason: accept ? null : "Rejected by the owner.",
      },
    });

    await notify(
      rental.renterId,
      "RENTAL",
      accept ? "Booking accepted" : "Booking declined",
      accept
        ? `${rental.listing.title} is booked for you. Meet the owner at ${rental.listing.campus}.`
        : `The owner declined your booking for ${rental.listing.title}.`,
      "#/my-rentals"
    );
    return { ok: true };
  },

  async cancelBooking(input: Input) {
    const user = await requireUser();
    const rental = await loadRental(input.text("booking_id"));
    if (!rental) throw notFound("That booking does not exist.");
    if (rental.renterId !== user.id) throw forbidden("Only the renter can cancel this booking.");
    if (!["PENDING", "ACCEPTED"].includes(rental.status)) {
      throw badRequest("This booking can no longer be cancelled.");
    }

    await prisma.rental.update({
      where: { id: rental.id },
      data: { status: "CANCELLED", cancelReason: "Cancelled by the renter." },
    });
    await notify(
      rental.ownerId,
      "RENTAL",
      "Booking cancelled",
      `${user.name} cancelled the booking for ${rental.listing.title}.`,
      "#/my-rentals?tab=owner"
    );
    return { ok: true };
  },

  async handoverRental(input: Input) {
    const user = await requireUser();
    const rental = await loadRental(input.text("booking_id"));
    if (!rental) throw notFound("That booking does not exist.");
    if (rental.ownerId !== user.id) throw forbidden("Only the owner can mark this handover.");
    if (rental.status !== "ACCEPTED") throw badRequest("Accept the booking before handing the item over.");

    await prisma.rental.update({
      where: { id: rental.id },
      data: { status: "ACTIVE", handoverAt: new Date() },
    });
    await notify(
      rental.renterId,
      "RENTAL",
      "Item handed over",
      `${rental.listing.title} is now with you. Return it by ${dateOnly(rental.endDate)}.`,
      "#/my-rentals"
    );
    return { ok: true };
  },

  async returnRental(input: Input) {
    const user = await requireUser();
    const rental = await loadRental(input.text("booking_id"));
    if (!rental) throw notFound("That booking does not exist.");
    if (rental.ownerId !== user.id) throw forbidden("Only the owner can mark this return.");
    if (!["ACTIVE", "OVERDUE"].includes(rental.status)) throw badRequest("This item has not been handed over yet.");

    const damageNote = input.text("damage_note").slice(0, 150);
    await prisma.rental.update({
      where: { id: rental.id },
      data: { status: "COMPLETED", returnedAt: new Date(), damageNote: damageNote || null },
    });

    const receipt = await receiptForRental(rental.id, damageNote);
    await notify(
      rental.renterId,
      "RECEIPT",
      "Rental complete",
      `${rental.listing.title} was returned. Your rental receipt is ready.`,
      receipt ? `#/bill/${receipt.id}` : "#/my-rentals"
    );
    await notify(
      rental.ownerId,
      "RECEIPT",
      "Rental completed",
      `The rental receipt for ${rental.listing.title} is ready.`,
      receipt ? `#/bill/${receipt.id}` : "#/my-rentals?tab=owner"
    );

    return { ok: true, bill_id: receipt?.id ?? null };
  },
};
