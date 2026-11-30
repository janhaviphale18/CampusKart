import { prisma } from "@/lib/db";
import { badRequest, forbidden, notFound } from "@/lib/errors";
import { currentUser, requireUser, requireVerified } from "@/lib/auth";
import { storeImage } from "@/lib/storage";
import type { Input } from "../request";
import { fairPrice, itemView, monthsSince, paged, rupees, sqlDate, trustCard } from "../views";

const listingInclude = {
  images: { orderBy: { sortOrder: "asc" as const } },
  seller: { include: { student: true } },
  category: true,
  subject: true,
  branch: true,
} as const;

const PER_PAGE = 12;
const BUNDLE_DISCOUNT = 40;

function condition(value: string) {
  const upper = value.toUpperCase();
  if (upper === "POOR") return "FAIR" as const;
  if (["NEW", "LIKE_NEW", "GOOD", "FAIR"].includes(upper)) {
    return upper as "NEW" | "LIKE_NEW" | "GOOD" | "FAIR";
  }
  return undefined;
}

async function sellerStats(ids: string[]) {
  if (!ids.length) return new Map<string, { sales: number; ratingCount: number; avgRating: number | null }>();
  const [sales, ratings] = await Promise.all([
    prisma.purchase.groupBy({
      by: ["sellerId"],
      where: { sellerId: { in: ids }, status: "COMPLETED" },
      _count: { _all: true },
    }),
    prisma.review.groupBy({
      by: ["subjectId"],
      where: { subjectId: { in: ids } },
      _count: { _all: true },
      _avg: { rating: true },
    }),
  ]);

  const map = new Map<string, { sales: number; ratingCount: number; avgRating: number | null }>();
  for (const id of ids) map.set(id, { sales: 0, ratingCount: 0, avgRating: null });
  for (const row of sales) {
    const entry = map.get(row.sellerId);
    if (entry) entry.sales = row._count._all;
  }
  for (const row of ratings) {
    const entry = map.get(row.subjectId);
    if (entry) {
      entry.ratingCount = row._count._all;
      entry.avgRating = row._avg.rating ? Number(row._avg.rating.toFixed(2)) : null;
    }
  }
  return map;
}

function bundleView(bundle: {
  id: string;
  name: string;
  discountPercent: number;
  status: string;
  createdAt: Date;
  sellerId: string;
  items: Array<{ listing: Parameters<typeof itemView>[0] }>;
  seller: Parameters<typeof trustCard>[0];
}) {
  const items = bundle.items.map((entry) => itemView(entry.listing));
  const total = items.reduce((sum, item) => sum + item.selling_price, 0);
  const bundlePrice = Math.round(total * (1 - bundle.discountPercent / 100));
  return {
    bundle_id: bundle.id,
    bundle_name: bundle.name,
    discount_percent: bundle.discountPercent,
    status: bundle.status,
    created_on: sqlDate(bundle.createdAt),
    seller_id: bundle.sellerId,
    items,
    total_price: total,
    bundle_price: bundlePrice,
    saving: total - bundlePrice,
    seller: trustCard(bundle.seller),
    cover: items[0]?.cover ?? "/images/hero.jpg",
  };
}

const bundleInclude = {
  items: { include: { listing: { include: listingInclude } } },
  seller: { include: { student: true } },
} as const;

export const actions = {
  async home() {
    const user = await currentUser();
    const [itemsOnSale, rentals, sold, justListed, wishes] = await Promise.all([
      prisma.listing.count({ where: { status: "ACTIVE", type: "SALE" } }),
      prisma.listing.count({ where: { status: "ACTIVE", type: "RENT" } }),
      prisma.listing.count({ where: { status: "SOLD" } }),
      prisma.listing.findMany({
        where: { status: "ACTIVE" },
        include: listingInclude,
        orderBy: { createdAt: "desc" },
        take: 8,
      }),
      user ? prisma.wish.count({ where: { userId: user.id, isActive: true } }) : Promise.resolve(0),
    ]);

    const stats = await sellerStats(justListed.map((listing) => listing.sellerId));

    return {
      stats: { items: itemsOnSale + sold + rentals, bundles: 0, rentals },
      just_listed: justListed.map((listing) =>
        itemView(listing, stats.get(listing.sellerId))
      ),
      picked: [],
      kit: user ? { covered: 0, total: 0 } : undefined,
      wishes: user ? { count: wishes, new_matches: 0 } : undefined,
    };
  },

  async listItems(input: Input) {
    const page = Math.max(1, input.number("page", 1));
    const search = input.text("q");
    const minPrice = input.number("min_price", 0);
    const maxPrice = input.number("max_price", 0);
    const sort = input.text("sort");

    const where = {
      status: "ACTIVE" as const,
      type: "SALE" as const,
      ...(search
        ? {
            OR: [
              { title: { contains: search, mode: "insensitive" as const } },
              { description: { contains: search, mode: "insensitive" as const } },
              { brand: { contains: search, mode: "insensitive" as const } },
            ],
          }
        : {}),
      ...(input.text("category_id") ? { categoryId: input.text("category_id") } : {}),
      ...(input.text("branch_id") ? { branchId: input.text("branch_id") } : {}),
      ...(condition(input.text("condition")) ? { condition: condition(input.text("condition")) } : {}),
      ...(input.text("pickup") ? { campus: input.text("pickup") } : {}),
      ...(minPrice > 0 || maxPrice > 0
        ? {
            pricePaise: {
              ...(minPrice > 0 ? { gte: Math.round(minPrice * 100) } : {}),
              ...(maxPrice > 0 ? { lte: Math.round(maxPrice * 100) } : {}),
            },
          }
        : {}),
    };

    const orderBy =
      sort === "price_asc"
        ? { pricePaise: "asc" as const }
        : sort === "price_desc"
          ? { pricePaise: "desc" as const }
          : { createdAt: "desc" as const };

    const [total, rows] = await Promise.all([
      prisma.listing.count({ where }),
      prisma.listing.findMany({
        where,
        include: listingInclude,
        orderBy,
        skip: (page - 1) * PER_PAGE,
        take: PER_PAGE,
      }),
    ]);

    const stats = await sellerStats(rows.map((row) => row.sellerId));
    return paged(
      rows.map((row) => itemView(row, stats.get(row.sellerId))),
      total,
      page,
      PER_PAGE
    );
  },

  async getItem(input: Input) {
    const id = input.text("item_id");
    const row = await prisma.listing.findUnique({ where: { id }, include: listingInclude });
    if (!row) throw notFound("That listing does not exist.");

    await prisma.listing.update({ where: { id }, data: { views: { increment: 1 } } });
    const stats = await sellerStats([row.sellerId]);

    return {
      item: itemView(row, stats.get(row.sellerId)),
      log: [],
      my_request: null,
      swap_choices: [],
    };
  },

  async sellerCard(input: Input) {
    const userId = input.text("user_id");
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { student: true },
    });
    if (!user) throw notFound("That student does not exist.");

    const [items, reviews, stats] = await Promise.all([
      prisma.listing.findMany({
        where: { sellerId: userId, status: { in: ["ACTIVE", "SOLD"] }, type: "SALE" },
        include: listingInclude,
        orderBy: { createdAt: "desc" },
        take: 12,
      }),
      prisma.review.findMany({
        where: { subjectId: userId },
        orderBy: { createdAt: "desc" },
        take: 20,
        include: { author: true },
      }),
      sellerStats([userId]),
    ]);

    return {
      seller: trustCard(user, stats.get(userId)),
      items: items.map((item) => itemView(item, stats.get(userId))),
      reviews: reviews.map((review) => ({
        review_id: review.id,
        stars: review.rating,
        review: review.comment ?? "",
        rated_on: sqlDate(review.createdAt),
        buyer_name: `${review.author.firstName} ${review.author.lastName}`.trim(),
        item_name: "",
      })),
    };
  },

  async fairPrice(input: Input) {
    return fairPrice(
      input.number("original_price", 0),
      input.text("item_condition", "GOOD"),
      input.number("age_in_months", 0)
    );
  },

  async createItem(input: Input) {
    const user = await requireVerified();
    if (!user.collegeId) throw badRequest("Your college is missing from your profile.");

    const title = input.text("item_name");
    const description = input.text("description");
    const categoryId = input.text("category_id");
    const photos = input.files("photos");
    const original = input.number("original_price", 0);
    const selling = input.number("selling_price", 0);

    if (!title) throw badRequest("Enter an item name.");
    if (description.length < 30) throw badRequest("Write at least 30 characters in the description.");
    if (!categoryId) throw badRequest("Select a category.");
    if (!(original > 0)) throw badRequest("Enter the original price.");
    if (!(selling > 0)) throw badRequest("Enter your selling price.");
    if (selling > original) throw badRequest("Your price cannot be above the original price.");
    if (photos.length < 3) throw badRequest("Add at least 3 clear photos.");
    if (photos.length > 5) throw badRequest("Add at most 5 photos.");

    const category = await prisma.category.findUnique({ where: { id: categoryId } });
    if (!category) throw badRequest("Select a valid category.");

    const subjectId = input.optional("subject_id");
    const branchId = input.optional("branch_id");
    let subject = null;
    if (subjectId) {
      subject = await prisma.subject.findUnique({ where: { id: subjectId } });
      if (!subject || !subject.isActive) throw badRequest("Select a valid subject.");
      if (subject.branchId && branchId && subject.branchId !== branchId) {
        throw badRequest("That subject belongs to a different branch.");
      }
    }

    const stored = [];
    for (const [index, photo] of photos.entries()) {
      const saved = await storeImage(photo, "listings");
      stored.push({ ...saved, sortOrder: index });
    }

    const listing = await prisma.listing.create({
      data: {
        sellerId: user.id,
        collegeId: user.collegeId,
        categoryId,
        branchId: subject?.branchId || branchId,
        subjectId: subject?.id ?? null,
        title: title.slice(0, 90),
        description: description.slice(0, 2000),
        type: "SALE",
        condition: condition(input.text("item_condition", "GOOD")) ?? "GOOD",
        brand: input.optional("brand"),
        edition: input.optional("edition"),
        targetSemester: Math.trunc(input.number("target_semester", 0)) || null,
        pricePaise: Math.round(selling * 100),
        originalPricePaise: Math.round(original * 100),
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

    return { ok: true, item_id: listing.id };
  },

  async updateItem(input: Input) {
    const user = await requireVerified();
    const id = input.text("item_id");
    const listing = await prisma.listing.findUnique({ where: { id } });
    if (!listing) throw notFound("That listing does not exist.");
    if (listing.sellerId !== user.id) throw forbidden("You can only edit your own listing.");
    if (listing.status !== "ACTIVE") throw badRequest("You can edit a listing only while it is active.");

    const price = input.number("selling_price", rupees(listing.pricePaise));
    const cap = rupees(listing.originalPricePaise ?? listing.pricePaise);
    if (!(price > 0) || price > cap) throw badRequest(`Price must be above 0 and not above ${cap}.`);

    await prisma.listing.update({
      where: { id },
      data: {
        title: input.text("item_name", listing.title).slice(0, 90),
        description: input.text("description", listing.description).slice(0, 2000),
        pricePaise: Math.round(price * 100),
        condition: condition(input.text("item_condition", listing.condition)) ?? listing.condition,
        campus: input.text("pickup_location", listing.campus),
      },
    });
    return { ok: true };
  },

  async withdrawItem(input: Input) {
    const user = await requireVerified();
    const id = input.text("item_id");
    const listing = await prisma.listing.findUnique({ where: { id } });
    if (!listing) throw notFound("That listing does not exist.");
    if (listing.sellerId !== user.id) throw forbidden("You can only withdraw your own listing.");

    await prisma.$transaction([
      prisma.listing.update({ where: { id }, data: { status: "REMOVED" } }),
      prisma.purchase.updateMany({
        where: { listingId: id, status: "PENDING" },
        data: { status: "CANCELLED", cancelledAt: new Date(), cancelReason: "Seller withdrew the listing." },
      }),
    ]);
    return { ok: true };
  },

  async myItems() {
    const user = await requireVerified();
    const rows = await prisma.listing.findMany({
      where: { sellerId: user.id, type: "SALE" },
      include: listingInclude,
      orderBy: { createdAt: "desc" },
    });

    const [earned, deals, waiting] = await Promise.all([
      prisma.purchase.aggregate({
        where: { sellerId: user.id, status: "COMPLETED" },
        _sum: { agreedPricePaise: true },
      }),
      prisma.purchase.count({ where: { sellerId: user.id, status: "COMPLETED" } }),
      prisma.purchase.groupBy({
        by: ["listingId"],
        where: { sellerId: user.id, status: "PENDING" },
        _count: { _all: true },
      }),
    ]);

    const waitingMap = new Map(waiting.map((row) => [row.listingId, row._count._all]));
    return {
      items: rows.map((row) => ({
        ...itemView(row),
        waiting: waitingMap.get(row.id) ?? 0,
      })),
      total_earned: rupees(earned._sum.agreedPricePaise ?? 0),
      deals,
    };
  },

  async listBundles(input: Input) {
    const page = Math.max(1, input.number("page", 1));
    const search = input.text("q");
    const where = {
      status: "AVAILABLE" as const,
      ...(search ? { name: { contains: search, mode: "insensitive" as const } } : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.bundle.count({ where }),
      prisma.bundle.findMany({
        where,
        include: bundleInclude,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * PER_PAGE,
        take: PER_PAGE,
      }),
    ]);
    return paged(rows.map(bundleView), total, page, PER_PAGE);
  },

  async getBundle(input: Input) {
    const bundle = await prisma.bundle.findUnique({
      where: { id: input.text("bundle_id") },
      include: bundleInclude,
    });
    if (!bundle) throw notFound("That bundle does not exist.");
    return { bundle: bundleView(bundle), my_request: null };
  },

  async myBundles() {
    const user = await requireUser();
    const rows = await prisma.bundle.findMany({
      where: { sellerId: user.id },
      include: bundleInclude,
      orderBy: { createdAt: "desc" },
    });
    return rows.map(bundleView);
  },

  async createBundle(input: Input) {
    const user = await requireVerified();
    const name = input.text("bundle_name");
    const ids = input.list("item_ids");
    if (!name) throw badRequest("Give the bundle a name.");
    if (ids.length < 2) throw badRequest("Pick at least two items.");

    const items = await prisma.listing.findMany({
      where: { id: { in: ids }, sellerId: user.id, status: "ACTIVE" },
    });
    if (items.length !== ids.length) throw badRequest("Only your own available items can go in a bundle.");

    const bundle = await prisma.bundle.create({
      data: {
        sellerId: user.id,
        collegeId: user.collegeId,
        name: name.slice(0, 80),
        discountPercent: BUNDLE_DISCOUNT,
        items: { create: ids.map((id) => ({ listingId: id })) },
      },
    });
    return { ok: true, bundle_id: bundle.id };
  },

  async withdrawBundle(input: Input) {
    const user = await requireVerified();
    const bundle = await prisma.bundle.findUnique({ where: { id: input.text("bundle_id") } });
    if (!bundle) throw notFound("That bundle does not exist.");
    if (bundle.sellerId !== user.id) throw forbidden("You can only withdraw your own bundle.");
    await prisma.bundle.update({ where: { id: bundle.id }, data: { status: "WITHDRAWN" } });
    return { ok: true };
  },

  async semesterKit() {
    const user = await requireVerified();
    const student = await prisma.studentVerification.findUnique({
      where: { userId: user.id },
      include: { branch: true },
    });

    const semester = student?.semester ?? null;
    const branchId = student?.branchId ?? null;
    const branchName = student?.branch?.name ?? student?.course ?? "";
    const empty = {
      semester: semester ?? "",
      branch: branchName,
      covered: 0,
      total: 0,
      cheapest_total: 0,
      bundles: [],
      subjects: [],
    };
    if (!semester || !branchId) return empty;

    const subjects = await prisma.subject.findMany({
      where: { branchId, isActive: true, OR: [{ semester }, { semester: null }] },
      orderBy: { code: "asc" },
    });
    if (!subjects.length) return empty;

    const subjectIds = subjects.map((subject) => subject.id);
    const [listings, bundles] = await Promise.all([
      prisma.listing.findMany({
        where: { subjectId: { in: subjectIds }, status: "ACTIVE", type: "SALE" },
        include: listingInclude,
        orderBy: { pricePaise: "asc" },
      }),
      prisma.bundle.findMany({
        where: {
          status: "AVAILABLE",
          items: { some: { listing: { subjectId: { in: subjectIds }, status: "ACTIVE" } } },
        },
        include: bundleInclude,
        orderBy: { createdAt: "desc" },
        take: 6,
      }),
    ]);

    const bySubject = new Map<string, typeof listings>();
    for (const listing of listings) {
      if (!listing.subjectId) continue;
      const rows = bySubject.get(listing.subjectId) ?? [];
      rows.push(listing);
      bySubject.set(listing.subjectId, rows);
    }
    const coveredByBundle = new Set<string>();
    for (const bundle of bundles) {
      for (const entry of bundle.items) {
        if (entry.listing.subjectId) coveredByBundle.add(entry.listing.subjectId);
      }
    }

    const subjectRows = subjects.map((subject) => {
      const rows = (bySubject.get(subject.id) ?? []).slice(0, 4);
      return {
        subject_id: subject.id,
        subject_name: subject.name,
        subject_code: subject.code,
        items: rows.map((row) => itemView(row)),
        cheapest: rows.length ? rupees(Math.min(...rows.map((row) => row.pricePaise))) : 0,
        via_bundle: !rows.length && coveredByBundle.has(subject.id),
      };
    });

    return {
      semester,
      branch: branchName,
      covered: subjectRows.filter((row) => row.items.length > 0 || row.via_bundle).length,
      total: subjectRows.length,
      cheapest_total: subjectRows.reduce((sum, row) => sum + (row.items.length ? row.cheapest : 0), 0),
      bundles: bundles.map(bundleView),
      subjects: subjectRows,
    };
  },
};

export { PER_PAGE, BUNDLE_DISCOUNT, monthsSince };
