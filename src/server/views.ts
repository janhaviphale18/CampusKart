import type {
  Branch,
  Category,
  College,
  Listing,
  ListingImage,
  StudentVerification,
  Subject,
  User,
} from "@prisma/client";

type SellerUser = User & { student?: StudentVerification | null };
export type ListingRow = Listing & {
  images: ListingImage[];
  seller: SellerUser;
  category: Category;
  college?: College | null;
  subject?: Subject | null;
  branch?: Branch | null;
};

export type SellerStats = {
  sales: number;
  ratingCount: number;
  avgRating: number | null;
  replyHours: number | null;
};

const pad = (value: number) => String(value).padStart(2, "0");

export function sqlDate(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(
    date.getUTCHours()
  )}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

export function rupees(paise: number | null | undefined): number {
  return Number(((paise || 0) / 100).toFixed(2));
}

export function mediaUrl(path: string | null | undefined): string {
  return path ? `/api/files/${path}` : "/images/hero.jpg";
}

export function monthsSince(value: Date | string): number {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 0;
  const months = (Date.now() - date.getTime()) / (1000 * 60 * 60 * 24 * 30.44);
  return Math.max(0, Math.floor(months));
}

export function fairPrice(originalPrice: number, condition: string, ageInMonths: number) {
  let factor = 0.5;
  if (condition === "NEW") factor = 0.85;
  else if (condition === "GOOD") factor = 0.65;
  else if (condition === "FAIR") factor = 0.45;
  else if (condition === "POOR") factor = 0.3;
  if (!(originalPrice > 0)) return { low: 0, suggested: 0, high: 0 };

  const scale = originalPrice * factor * (1 - Math.min(ageInMonths, 48) * 0.004);
  const round5 = (value: number) => Math.round(value / 5) * 5;
  const suggested = Math.min(originalPrice, round5(scale));
  return {
    low: Math.min(suggested, round5(scale * 0.85)),
    high: Math.min(originalPrice, round5(scale * 1.15)),
    suggested,
  };
}

export function trustCard(user: SellerUser, stats?: Partial<SellerStats>) {
  return {
    user_id: user.id,
    name: `${user.firstName} ${user.lastName}`.trim(),
    semester: user.student?.semester ?? null,
    branch: user.student?.course ?? null,
    institute: user.collegeId ?? null,
    verification_status: user.student?.status ?? null,
    member_since: sqlDate(user.createdAt),
    sales_count: stats?.sales ?? 0,
    rating_count: stats?.ratingCount ?? 0,
    avg_rating: stats?.avgRating ?? null,
    reply_hours: stats?.replyHours ?? null,
  };
}

export function itemView(listing: ListingRow, sellerStats?: Partial<SellerStats>) {
  const selling = rupees(listing.pricePaise);
  const original = rupees(listing.originalPricePaise ?? listing.pricePaise);
  const age = monthsSince(listing.createdAt);

  return {
    item_id: listing.id,
    listing_id: listing.id,
    item_name: listing.title,
    name: listing.title,
    description: listing.description,
    item_condition: listing.condition,
    pickup_location: listing.campus || listing.meetupInstructions || "",
    status: listing.status === "ACTIVE" ? "AVAILABLE" : listing.status,
    listed_on: sqlDate(listing.createdAt),
    seller_id: listing.sellerId,
    owner_id: listing.sellerId,
    category_id: listing.categoryId,
    category_name: listing.category?.name ?? "",
    cover: mediaUrl(listing.images[0]?.path),
    images: listing.images.map((image) => mediaUrl(image.path)),
    image_count: listing.images.length,
    discount_percent: 0,
    item_kind: listing.subjectId ? "ACADEMIC" : "GENERAL",
    original_price: original,
    selling_price: selling,
    bundle_id: null,
    brand: listing.brand,
    age_in_months: age,
    fair: fairPrice(original, listing.condition, age),
    seller: trustCard(listing.seller, sellerStats),
    relevance: null,
    last_price_drop_on: null,
    bundle: null,
    subject_id: listing.subjectId ?? null,
    subject_name: listing.subject?.name ?? null,
    branch_id: listing.branchId,
    branch_code: listing.branch?.code ?? null,
    target_semester: listing.targetSemester ?? null,
    edition: listing.edition ?? null,
  };
}

export function userView(
  user: User & { student?: StudentVerification | null; phones?: Array<{ number: string }> }
) {
  const student = user.student ?? null;
  return {
    user_id: user.id,
    first_name: user.firstName,
    last_name: user.lastName,
    name: `${user.firstName} ${user.lastName}`.trim(),
    email: user.email,
    role: user.role,
    is_active: user.status === "ACTIVE",
    registered_on: sqlDate(user.createdAt),
    phones: (user.phones ?? []).map((phone) => phone.number),
    student: student
      ? {
          user_id: user.id,
          first_name: user.firstName,
          last_name: user.lastName,
          name: `${user.firstName} ${user.lastName}`.trim(),
          email: user.email,
          role: user.role,
          is_active: user.status === "ACTIVE",
          registered_on: sqlDate(user.createdAt),
          college_id: student.studentNumber,
          name_on_id: `${user.firstName} ${user.lastName}`.toUpperCase(),
          gender: student.gender,
          age: student.age,
          year: student.year,
          semester: student.semester,
          verification_status:
            student.status === "APPROVED" ? "VERIFIED" : student.status,
          verification_method: "ADMIN",
          remarks: student.rejectionNote ?? "",
          branch_id: student.branchId,
          branch_code: student.course,
          institute_id: student.collegeId,
          institute_code: student.collegeId,
          id_card_path: student.idCardPath,
        }
      : null,
  };
}

export function paged<T>(items: T[], total: number, page: number, perPage: number) {
  return { items, total, page, pages: Math.max(1, Math.ceil(total / perPage)) };
}
