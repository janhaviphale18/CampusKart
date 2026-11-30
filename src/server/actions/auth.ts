import { prisma } from "@/lib/db";
import { badRequest, conflict, unauthorized } from "@/lib/errors";
import { createSession, destroySession, loginWithPassword, requireUser } from "@/lib/auth";
import { hashPassword, verifyPassword } from "@/lib/crypto";
import { rateLimit } from "@/lib/rate-limit";
import { sqlDate, userView } from "../views";
import { clientIp, type Input } from "../request";
import { submitApplication } from "../services/verification";
import { confirmActivation, resendActivation, verificationStatus } from "../services/activation";

type Ctx = { request: Request };

async function settingValue(key: string) {
  const row = await prisma.platformSetting.findUnique({ where: { key } });
  return row?.value ?? null;
}

export const actions = {
  async meta() {
    const [branches, categories, subjects, colleges, locations, farewell] = await Promise.all([
      prisma.branch.findMany({ where: { isActive: true }, orderBy: { code: "asc" } }),
      prisma.category.findMany({ where: { isActive: true }, orderBy: { sortOrder: "asc" } }),
      prisma.subject.findMany({ where: { isActive: true }, orderBy: { code: "asc" } }),
      prisma.college.findMany({ where: { isActive: true }, orderBy: { code: "asc" } }),
      prisma.campusLocation.findMany({ where: { isActive: true }, orderBy: { name: "asc" } }),
      settingValue("farewellBanner"),
    ]);

    return {
      branches: branches.map((branch) => ({
        branch_id: branch.id,
        branch_name: branch.name,
        branch_code: branch.code,
      })),
      categories: categories.map((category) => ({
        category_id: category.id,
        category_name: category.name,
        is_academic: ["books-notes", "academic-equipment"].includes(category.slug),
        is_rentable: true,
        parent_category_id: null,
      })),
      subjects: subjects.map((subject) => ({
        subject_id: subject.id,
        subject_name: subject.name,
        subject_code: subject.code,
        branch_id: subject.branchId ?? "",
        subject_semester: subject.semester ?? "",
      })),
      institutes: colleges.map((college) => ({
        institute_id: college.id,
        institute_name: college.name,
        institute_code: college.code,
      })),
      locations: [...new Set(locations.map((entry) => entry.name))],
      settings: { farewell_banner: farewell === true },
    };
  },

  async settings() {
    const farewell = await settingValue("farewellBanner");
    return { farewell_banner: farewell === true };
  },

  async login(input: Input, ctx: Ctx) {
    const email = input.text("email");
    const password = input.text("password");
    if (!rateLimit(`login:${clientIp(ctx.request)}:${email.toLowerCase()}`, 10, 300)) {
      throw badRequest("Too many login attempts. Please wait five minutes.");
    }

    const user = await loginWithPassword(email, password);
    await createSession(user.id, {
      ip: clientIp(ctx.request),
      userAgent: ctx.request.headers.get("user-agent"),
    });

    const student = await prisma.studentVerification.findUnique({ where: { userId: user.id } });

    return {
      user_id: user.id,
      name: user.name,
      role: user.role,
      verification_status: student ? (student.status === "APPROVED" ? "VERIFIED" : student.status) : null,
      remarks: student?.rejectionNote ?? "",
    };
  },

  async register(input: Input) {
    return submitApplication(input);
  },

  async logout() {
    await destroySession();
    return { ok: true };
  },

  async profile() {
    const session = await requireUser();
    const user = await prisma.user.findUnique({
      where: { id: session.id },
      include: { student: true, phones: true },
    });
    if (!user) throw unauthorized();
    return userView(user);
  },

  async updateProfile(input: Input) {
    const session = await requireUser();
    const firstName = input.text("first_name");
    const lastName = input.text("last_name");
    const semester = input.number("semester", 0);
    if (!firstName || !lastName) throw badRequest("First and last name are required.");

    await prisma.user.update({
      where: { id: session.id },
      data: { firstName: firstName.slice(0, 40), lastName: lastName.slice(0, 40) },
    });
    if (semester) {
      await prisma.studentVerification.updateMany({
        where: { userId: session.id },
        data: { semester, year: Math.ceil(semester / 2) },
      });
    }
    return { ok: true };
  },

  async addPhone(input: Input) {
    const session = await requireUser();
    const number = input.text("phone_no");
    if (!/^\d{10}$/.test(number)) throw badRequest("Enter a 10-digit phone number.");
    await prisma.userPhone.upsert({
      where: { userId_number: { userId: session.id, number } },
      update: {},
      create: { userId: session.id, number },
    });
    return { ok: true };
  },

  async removePhone(input: Input) {
    const session = await requireUser();
    const number = input.text("phone_no");
    const count = await prisma.userPhone.count({ where: { userId: session.id } });
    if (count <= 1) throw badRequest("Keep at least one phone number.");
    await prisma.userPhone.deleteMany({ where: { userId: session.id, number } });
    return { ok: true };
  },

  async changePassword(input: Input) {
    const session = await requireUser();
    const current = input.text("old_password");
    const next = input.text("new_password");
    if (next.length < 8) throw badRequest("Use at least 8 characters.");

    const user = await prisma.user.findUnique({ where: { id: session.id } });
    if (!user || !verifyPassword(current, user.passwordHash)) {
      throw badRequest("That current password is wrong.");
    }
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash: hashPassword(next) } });
    await prisma.session.deleteMany({ where: { userId: user.id } });
    return { ok: true };
  },

  async deleteAccount(input: Input) {
    const session = await requireUser();
    const password = input.text("password");
    const user = await prisma.user.findUnique({ where: { id: session.id } });
    if (!user || !verifyPassword(password, user.passwordHash)) {
      throw badRequest("That password is wrong, so nothing was deleted.");
    }

    const openSales = await prisma.purchase.count({
      where: {
        OR: [{ sellerId: user.id }, { buyerId: user.id }],
        status: { in: ["PENDING", "ACCEPTED", "MEETUP_SCHEDULED", "AWAITING_HANDOVER", "DISPUTED"] },
      },
    });
    if (openSales > 0) throw conflict("Finish your open transactions before deleting the account.");

    await prisma.$transaction([
      prisma.listing.updateMany({ where: { sellerId: user.id }, data: { status: "REMOVED" } }),
      prisma.user.update({
        where: { id: user.id },
        data: {
          status: "DELETED",
          email: `deleted-${user.id}@campuskart.local`,
          firstName: "Deleted",
          lastName: "Student",
        },
      }),
      prisma.session.deleteMany({ where: { userId: user.id } }),
    ]);

    await destroySession();
    return { ok: true, message: "Your account is closed. Your listings were withdrawn." };
  },

  async accountImpact() {
    const session = await requireUser();
    const [listings, purchases, sales] = await Promise.all([
      prisma.listing.count({ where: { sellerId: session.id, status: { in: ["ACTIVE", "RESERVED"] } } }),
      prisma.purchase.count({ where: { buyerId: session.id, status: { in: ["PENDING", "ACCEPTED"] } } }),
      prisma.purchase.count({ where: { sellerId: session.id, status: { in: ["PENDING", "ACCEPTED"] } } }),
    ]);
    return {
      allowed: purchases === 0 && sales === 0,
      real_delete: false,
      closing: { listings, bundles: 0, rentals: 0, requests: purchases, bookings: 0 },
      erasing: { phone_numbers: 0, wishes: 0, recommendations: 0, verification_records: 0, reports: 0, flags: 0, offers: 0 },
    };
  },

  async notifications() {
    const session = await requireUser();
    const since = new Date(Date.now() - 14 * 24 * 3600 * 1000);
    const notes = await prisma.notification.findMany({
      where: { userId: session.id, createdAt: { gt: since } },
      orderBy: { seq: "desc" },
      take: 30,
    });
    return notes.map((note) => ({
      notification_id: note.seq,
      user_id: note.userId,
      type: note.type,
      text: note.title ? `${note.title}: ${note.body}` : note.body,
      link: note.link ?? "#/",
      created_on: sqlDate(note.createdAt),
      read: Boolean(note.readAt),
    }));
  },

  async markNotificationsRead() {
    const session = await requireUser();
    await prisma.notification.updateMany({
      where: { userId: session.id, readAt: null },
      data: { readAt: new Date() },
    });
    return { ok: true };
  },

  async wishlist() {
    const session = await requireUser();
    const wishes = await prisma.wish.findMany({
      where: { userId: session.id, isActive: true },
      orderBy: { createdAt: "desc" },
    });

    const result = [];
    for (const wish of wishes) {
      const matches = await prisma.listing.findMany({
        where: {
          status: "ACTIVE",
          type: "SALE",
          ...(wish.maxPricePaise ? { pricePaise: { lte: wish.maxPricePaise } } : {}),
          ...(wish.categoryId ? { categoryId: wish.categoryId } : {}),
          OR: [
            { title: { contains: wish.keyword, mode: "insensitive" } },
            { description: { contains: wish.keyword, mode: "insensitive" } },
          ],
        },
        include: { images: true, seller: { include: { student: true } }, category: true },
        orderBy: { createdAt: "desc" },
        take: 6,
      });

      const { itemView } = await import("../views");
      result.push({
        wish_id: wish.id,
        keyword: wish.keyword,
        max_price: wish.maxPricePaise ? wish.maxPricePaise / 100 : null,
        category_id: wish.categoryId,
        category_name: null,
        subject_id: wish.subjectId,
        subject_name: null,
        created_on: sqlDate(wish.createdAt),
        matches: matches.map((listing) => ({
          ...itemView(listing),
          is_new: listing.createdAt > wish.createdAt,
        })),
      });
    }
    return result;
  },

  async addWish(input: Input) {
    const session = await requireUser();
    const keyword = input.text("keyword").slice(0, 40);
    if (!keyword) throw badRequest("Write what you are looking for.");
    const maxPrice = input.number("max_price", 0);
    await prisma.wish.create({
      data: {
        userId: session.id,
        keyword,
        maxPricePaise: maxPrice > 0 ? Math.round(maxPrice * 100) : null,
        categoryId: input.optional("category_id"),
        subjectId: input.optional("subject_id"),
      },
    });
    return { ok: true };
  },

  async removeWish(input: Input) {
    const session = await requireUser();
    await prisma.wish.updateMany({
      where: { id: input.text("wish_id"), userId: session.id },
      data: { isActive: false },
    });
    return { ok: true };
  },

  async verificationStatus(input: Input) {
    return verificationStatus(input.text("email"));
  },

  async resendActivation(input: Input) {
    const email = input.text("email");
    if (!rateLimit(`otp:${email}`, 3, 300)) {
      throw badRequest("Please wait before requesting another code.");
    }
    return resendActivation(email);
  },

  async confirmActivation(input: Input) {
    const email = input.text("email");
    if (!rateLimit(`otp-confirm:${email}`, 12, 600)) {
      throw badRequest("Too many attempts. Try again in ten minutes.");
    }
    return confirmActivation(email, input.text("code"));
  },
};
