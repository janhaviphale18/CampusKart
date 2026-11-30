import { prisma } from "@/lib/db";
import { badRequest, conflict, notFound } from "@/lib/errors";
import { requireRole } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { signedUrl } from "@/lib/storage";
import { notify } from "@/lib/notify";
import { fairPrice, monthsSince, rupees, sqlDate } from "../views";
import type { Input } from "../request";
import { approveApplication, rejectApplication } from "../services/verification";
import { sendActivationOtp } from "../services/activation";

const FRAUD_WINDOW_DAYS = 30;

/**
 * Recomputes fraud signals from live platform data. Every signal maps to one
 * row per (student, reason); reviews are preserved, so a cleared flag is not
 * reopened unless an admin leaves it open.
 */
async function detectFraudFlags() {
  const since = new Date(Date.now() - FRAUD_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const signals: Array<{ userId: string; reason: string }> = [];

  const openReports = await prisma.report.findMany({
    where: {
      status: { in: ["OPEN", "UNDER_REVIEW"] },
      targetType: "LISTING",
      createdAt: { gte: since },
    },
    select: { targetId: true },
  });
  if (openReports.length) {
    const listings = await prisma.listing.findMany({
      where: { id: { in: [...new Set(openReports.map((report) => report.targetId))] } },
      select: { id: true, sellerId: true },
    });
    const sellerByListing = new Map(listings.map((listing) => [listing.id, listing.sellerId]));
    const reportsBySeller = new Map<string, number>();
    for (const report of openReports) {
      const sellerId = sellerByListing.get(report.targetId);
      if (!sellerId) continue;
      reportsBySeller.set(sellerId, (reportsBySeller.get(sellerId) ?? 0) + 1);
    }
    for (const [userId, count] of reportsBySeller) {
      if (count >= 3) signals.push({ userId, reason: "REPEATED_REPORTS" });
    }
  }

  const declined = await prisma.purchase.groupBy({
    by: ["buyerId"],
    where: {
      status: "CANCELLED",
      cancelReason: { startsWith: "Rejected" },
      decidedAt: { gte: since },
    },
    _count: { _all: true },
  });
  for (const row of declined) {
    if (row._count._all >= 5) signals.push({ userId: row.buyerId, reason: "MANY_REJECTIONS" });
  }

  const activeListings = await prisma.listing.findMany({
    where: { status: "ACTIVE", type: "SALE", originalPricePaise: { not: null } },
    select: { sellerId: true, pricePaise: true, originalPricePaise: true, condition: true, createdAt: true },
  });
  const overpricedSellers = new Set<string>();
  for (const listing of activeListings) {
    const guide = fairPrice(
      rupees(listing.originalPricePaise),
      listing.condition,
      monthsSince(listing.createdAt)
    );
    if (listing.pricePaise > guide.high * 100 * 1.5) overpricedSellers.add(listing.sellerId);
  }
  for (const userId of overpricedSellers) signals.push({ userId, reason: "PRICE_ABOVE_GUIDE" });

  if (!signals.length) return;
  await prisma.$transaction(
    signals.map((signal) =>
      prisma.fraudFlag.upsert({
        where: { userId_reason: { userId: signal.userId, reason: signal.reason } },
        update: {},
        create: signal,
      })
    )
  );
}

export const actions = {
  async adminOverview() {
    await requireRole("ADMIN", "SUPER_ADMIN");
    await detectFraudFlags();
    const [students, activeListings, sold, pendingReviews, openReports, openFlags, value] = await Promise.all([
      prisma.user.count({ where: { role: "STUDENT", status: "ACTIVE" } }),
      prisma.listing.count({ where: { status: "ACTIVE" } }),
      prisma.purchase.count({ where: { status: "COMPLETED" } }),
      prisma.registrationApplication.count({ where: { status: "PENDING_ID_REVIEW" } }),
      prisma.report.count({ where: { status: "OPEN" } }),
      prisma.fraudFlag.count({ where: { status: "OPEN" } }),
      prisma.purchase.aggregate({ where: { status: "COMPLETED" }, _sum: { agreedPricePaise: true } }),
    ]);

    const [byCategoryRows, byStatusRows] = await Promise.all([
      prisma.listing.groupBy({ by: ["categoryId"], _count: { _all: true } }),
      prisma.listing.groupBy({ by: ["status"], _count: { _all: true } }),
    ]);
    const categories = await prisma.category.findMany();
    const names = new Map(categories.map((category) => [category.id, category.name]));

    return {
      students,
      items_on_sale: activeListings,
      items_sold: sold,
      value_sold: (value._sum.agreedPricePaise ?? 0) / 100,
      open_reports: openReports,
      pending_verifications: pendingReviews,
      open_flags: openFlags,
      by_category: byCategoryRows.map((row) => ({
        name: names.get(row.categoryId) ?? "Other",
        count: row._count._all,
      })),
      by_status: byStatusRows.map((row) => ({ name: row.status, count: row._count._all })),
    };
  },

  async adminVerifications() {
    await requireRole("ADMIN", "SUPER_ADMIN");
    const [applications, students] = await Promise.all([
      prisma.registrationApplication.findMany({
        where: { status: { in: ["PENDING_ID_REVIEW", "OCR_FAILED", "IDENTITY_FAILED"] } },
        include: { college: true, branch: true, fields: true },
        orderBy: { submittedAt: "asc" },
      }),
      prisma.studentVerification.findMany({
        include: { user: true, college: true, branch: true },
        orderBy: { createdAt: "desc" },
      }),
    ]);

    const pending = applications.map((application) => ({
      user_id: `app:${application.id}`,
      application_id: application.id,
      name: application.fullName,
      email: application.email,
      college_id: application.studentNumber,
      name_on_id: application.fullName.toUpperCase(),
      gender: application.gender,
      age: application.age,
      year: application.year,
      semester: application.semester,
      branch_code: application.branch?.name ?? application.course,
      institute_code: application.college?.code ?? "",
      branch_id: application.branchId,
      institute_id: application.collegeId,
      verification_status: application.status,
      verification_method: "OCR + ADMIN",
      remarks:
        application.status === "PENDING_ID_REVIEW"
          ? application.ocrConfidence
            ? `OCR confidence ${Math.round(application.ocrConfidence)}%`
            : ""
          : String((application.failureDetail as { message?: string } | null)?.message ?? application.failureCode),
      registered_on: sqlDate(application.submittedAt),
      id_card_path: application.idCardPath,
      id_card_url: signedUrl(application.idCardPath, 600),
      fields: application.fields,
      ocr_confidence: application.ocrConfidence,
    }));

    const view = (student: (typeof students)[number]) => ({
      user_id: student.userId,
      name: `${student.user.firstName} ${student.user.lastName}`.trim(),
      first_name: student.user.firstName,
      last_name: student.user.lastName,
      email: student.user.email,
      role: student.user.role,
      is_active: student.user.status === "ACTIVE",
      registered_on: sqlDate(student.user.createdAt),
      college_id: student.studentNumber,
      name_on_id: `${student.user.firstName} ${student.user.lastName}`.toUpperCase(),
      gender: student.gender,
      age: student.age,
      year: student.year,
      semester: student.semester,
      verification_status: student.status === "APPROVED" ? "VERIFIED" : student.status,
      verification_method: "ADMIN",
      remarks: student.rejectionNote ?? "",
      branch_id: student.branchId,
      branch_code: student.branch?.name ?? student.course,
      institute_id: student.collegeId,
      institute_code: student.college.code,
      id_card_path: student.idCardPath,
    });

    return {
      pending,
      verified: students.filter((student) => student.status === "APPROVED").map(view),
      rejected: students.filter((student) => student.status === "REJECTED").map(view),
    };
  },

  async verifyStudent(input: Input) {
    const admin = await requireRole("ADMIN", "SUPER_ADMIN");
    const id = input.text("user_id");
    const status = input.text("status");
    const remarks = input.text("remarks");
    if (!["VERIFIED", "REJECTED"].includes(status)) throw badRequest("Unknown status.");

    if (id.startsWith("app:")) {
      const applicationId = id.slice(4);
      if (status === "REJECTED") {
        await rejectApplication(admin.id, applicationId, remarks);
        return { ok: true };
      }
      await approveApplication(admin.id, applicationId);
      try {
        await sendActivationOtp(applicationId);
      } catch (error) {
        console.error("[verification] activation email", error);
      }
      return { ok: true };
    }

    const student = await prisma.studentVerification.findUnique({ where: { userId: id } });
    if (!student) throw notFound("Student not found.");
    if (status === "REJECTED" && !remarks) throw badRequest("Add a remark so the student knows why.");

    await prisma.studentVerification.update({
      where: { userId: id },
      data: {
        status: status === "VERIFIED" ? "APPROVED" : "REJECTED",
        rejectionNote: remarks || null,
        approvedById: admin.id,
        approvedAt: new Date(),
      },
    });
    await audit(admin.id, status === "VERIFIED" ? "VERIFY_STUDENT" : "REVOKE_STUDENT", "Student", id, {
      remarks,
    });
    await notify(
      id,
      "VERIFICATION",
      status === "VERIFIED" ? "Verification approved" : "Verification revoked",
      status === "VERIFIED" ? "Your student verification is active." : remarks
    );
    return { ok: true };
  },

  async adminUsers(input: Input) {
    await requireRole("ADMIN", "SUPER_ADMIN");
    const search = input.text("q");
    const users = await prisma.user.findMany({
      where: {
        role: { in: ["STUDENT", "ADMIN", "SUPER_ADMIN"] },
        ...(search
          ? {
              OR: [
                { firstName: { contains: search, mode: "insensitive" } },
                { lastName: { contains: search, mode: "insensitive" } },
                { email: { contains: search, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      include: { student: true },
      orderBy: { createdAt: "desc" },
      take: 100,
    });

    return users.map((user) => ({
      user_id: user.id,
      name: `${user.firstName} ${user.lastName}`.trim(),
      email: user.email,
      is_active: user.status === "ACTIVE",
      status: user.status,
      role: user.role,
      verification_status:
        user.student?.status === "APPROVED" ? "VERIFIED" : (user.student?.status ?? "PENDING"),
      college_id: user.student?.studentNumber ?? "",
      semester: user.student?.semester ?? "",
    }));
  },

  async setActive(input: Input) {
    const admin = await requireRole("ADMIN", "SUPER_ADMIN");
    const userId = input.text("user_id");
    const active = input.text("is_active") === "1" || input.truthy("is_active");
    const target = await prisma.user.findUnique({ where: { id: userId } });
    if (!target) throw notFound("User not found.");
    if (target.id === admin.id) throw badRequest("You cannot block your own account.");
    if (target.role === "SUPER_ADMIN" && admin.role !== "SUPER_ADMIN") {
      throw badRequest("Only a super admin can change another super admin.");
    }

    await prisma.user.update({
      where: { id: userId },
      data: { status: active ? "ACTIVE" : "SUSPENDED" },
    });
    if (!active) await prisma.session.deleteMany({ where: { userId } });
    await audit(admin.id, active ? "UNBLOCK_USER" : "BLOCK_USER", "User", userId);
    return { ok: true };
  },

  async activityLog() {
    await requireRole("ADMIN", "SUPER_ADMIN");
    const rows = await prisma.adminAuditLog.findMany({
      include: { actor: true },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    return rows.map((row) => ({
      performed_at: sqlDate(row.createdAt),
      admin_name: `${row.actor.firstName} ${row.actor.lastName}`.trim(),
      action: row.action,
      target_type: row.entityType,
      target_id: row.entityId,
      remark: row.details ? JSON.stringify(row.details) : "",
    }));
  },

  async adminReports() {
    await requireRole("ADMIN", "SUPER_ADMIN");
    const reports = await prisma.report.findMany({
      include: { reporter: true, handledBy: true },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    const listingIds = reports.filter((report) => report.targetType === "LISTING").map((report) => report.targetId);
    const listings = await prisma.listing.findMany({
      where: { id: { in: listingIds } },
      include: { seller: true },
    });
    const map = new Map(listings.map((listing) => [listing.id, listing]));

    return reports.map((report) => {
      const listing = map.get(report.targetId);
      return {
        report_id: report.id,
        reporter_id: report.reporterId,
        item_id: report.targetId,
        item_name: listing?.title ?? `${report.targetType.toLowerCase()} report`,
        item_status: listing?.status ?? "",
        seller_name: listing ? `${listing.seller.firstName} ${listing.seller.lastName}`.trim() : "",
        reporter_name: `${report.reporter.firstName} ${report.reporter.lastName}`.trim(),
        reason: report.reason,
        details: report.details,
        reported_on: sqlDate(report.createdAt),
        status: report.status,
        resolved_by: report.handledBy ? `${report.handledBy.firstName} ${report.handledBy.lastName}` : null,
        resolved_on: sqlDate(report.resolvedAt),
        action_taken: report.resolution,
      };
    });
  },

  async resolveReport(input: Input) {
    const admin = await requireRole("ADMIN", "SUPER_ADMIN");
    const report = await prisma.report.findUnique({ where: { id: input.text("report_id") } });
    if (!report) throw notFound("Report not found.");
    const status = input.text("status") === "RESOLVED" ? "RESOLVED" : "DISMISSED";
    const resolution = input.text("action_taken");

    await prisma.report.update({
      where: { id: report.id },
      data: { status, resolution, handledById: admin.id, resolvedAt: new Date() },
    });

    if (input.truthy("remove_item") && report.targetType === "LISTING") {
      await prisma.listing.updateMany({
        where: { id: report.targetId },
        data: { status: "REMOVED" },
      });
    }
    await audit(admin.id, "RESOLVE_REPORT", "Report", report.id, { status, resolution });
    return { ok: true };
  },

  async adminOversight() {
    await requireRole("ADMIN", "SUPER_ADMIN");
    const [rentals, bundles] = await Promise.all([
      prisma.listing.findMany({
        where: { type: "RENT" },
        include: { seller: true, images: true, category: true },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
      prisma.bundle.findMany({
        include: { seller: true, items: { include: { listing: { include: { images: true, seller: { include: { student: true } }, category: true } } } } },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    ]);

    const rentalRows = await prisma.rental.findMany({
      where: {
        listingId: { in: rentals.map((rental) => rental.id) },
        damageNote: { not: null },
      },
      include: { renter: true },
      orderBy: { returnedAt: "desc" },
    });
    const notesByListing = new Map<string, Array<{ note: string; renter_name: string; returned_on: string }>>();
    for (const row of rentalRows) {
      if (!row.damageNote) continue;
      const list = notesByListing.get(row.listingId) ?? [];
      list.push({
        note: row.damageNote,
        renter_name: `${row.renter.firstName} ${row.renter.lastName}`.trim(),
        returned_on: sqlDate(row.returnedAt ?? row.updatedAt) ?? "",
      });
      notesByListing.set(row.listingId, list);
    }

    return {
      rentals: rentals.map((rental) => ({
        rental_item_id: rental.id,
        rental_name: rental.title,
        status: rental.status,
        owner_name: `${rental.seller.firstName} ${rental.seller.lastName}`.trim(),
        damage_notes: notesByListing.get(rental.id) ?? [],
      })),
      bundles: bundles.map((bundle) => ({
        bundle_id: bundle.id,
        bundle_name: bundle.name,
        seller_name: `${bundle.seller.firstName} ${bundle.seller.lastName}`.trim(),
        items: bundle.items,
        bundle_price:
          Math.round(
            bundle.items.reduce((sum, item) => sum + item.listing.pricePaise / 100, 0) *
              (1 - bundle.discountPercent / 100) *
              100
          ) / 100,
      })),
    };
  },

  async adminRemoveRental(input: Input) {
    const admin = await requireRole("ADMIN", "SUPER_ADMIN");
    await prisma.listing.updateMany({ where: { id: input.text("rental_item_id") }, data: { status: "REMOVED" } });
    await audit(admin.id, "REMOVE_RENTAL", "Listing", input.text("rental_item_id"));
    return { ok: true };
  },

  async adminRemoveBundle(input: Input) {
    const admin = await requireRole("ADMIN", "SUPER_ADMIN");
    await prisma.bundle.updateMany({ where: { id: input.text("bundle_id") }, data: { status: "WITHDRAWN" } });
    await audit(admin.id, "REMOVE_BUNDLE", "Bundle", input.text("bundle_id"));
    return { ok: true };
  },

  async fraudFlags() {
    await requireRole("ADMIN", "SUPER_ADMIN");
    await detectFraudFlags();
    const flags = await prisma.fraudFlag.findMany({
      include: { user: { include: { student: true } } },
      orderBy: [{ status: "asc" }, { raisedAt: "desc" }],
      take: 200,
    });
    return flags.map((flag) => ({
      flag_id: flag.id,
      user_id: flag.userId,
      student_name: `${flag.user.firstName} ${flag.user.lastName}`.trim(),
      is_active: flag.user.status === "ACTIVE",
      semester: flag.user.student?.semester ?? "",
      reason: flag.reason,
      status: flag.status,
      note: flag.note ?? "",
      raised_on: sqlDate(flag.raisedAt),
    }));
  },

  async reviewFlag(input: Input) {
    const admin = await requireRole("ADMIN", "SUPER_ADMIN");
    const flag = await prisma.fraudFlag.findUnique({
      where: { id: input.text("flag_id") },
      include: { user: true },
    });
    if (!flag) throw notFound("That flag does not exist.");
    if (flag.status !== "OPEN") throw conflict("That flag has already been reviewed.");

    const action = input.text("action").toUpperCase();
    if (action !== "CLEAR" && action !== "BLOCK") throw badRequest("Unknown review action.");
    if (action === "BLOCK") {
      if (flag.userId === admin.id) throw badRequest("You cannot block your own account.");
      if (flag.user.role === "SUPER_ADMIN" && admin.role !== "SUPER_ADMIN") {
        throw badRequest("Only a super admin can block another super admin.");
      }
    }

    await prisma.fraudFlag.update({
      where: { id: flag.id },
      data: {
        status: action === "BLOCK" ? "BLOCKED" : "CLEARED",
        note: input.text("note").slice(0, 200) || null,
        reviewedById: admin.id,
        reviewedAt: new Date(),
      },
    });
    if (action === "BLOCK") {
      await prisma.user.update({ where: { id: flag.userId }, data: { status: "SUSPENDED" } });
      await prisma.session.deleteMany({ where: { userId: flag.userId } });
    }
    await audit(admin.id, action === "BLOCK" ? "BLOCK_USER" : "CLEAR_FRAUD_FLAG", "FraudFlag", flag.id);
    return { ok: true };
  },

  async adminSubjects() {
    await requireRole("ADMIN", "SUPER_ADMIN");
    const subjects = await prisma.subject.findMany({
      include: { branch: true, _count: { select: { listings: true } } },
      orderBy: [{ semester: "asc" }, { code: "asc" }],
    });
    return subjects.map((subject) => ({
      subject_id: subject.id,
      subject_code: subject.code,
      subject_name: subject.name,
      branch_id: subject.branchId ?? "",
      branch_code: subject.branch?.code ?? "",
      semester: subject.semester ?? "",
      is_active: subject.isActive,
      listings: subject._count?.listings ?? 0,
    }));
  },

  async saveSubject(input: Input) {
    const admin = await requireRole("ADMIN", "SUPER_ADMIN");
    const code = input.text("code").toUpperCase();
    const name = input.text("name");
    const branchId = input.optional("branch_id");
    const semester = Math.trunc(input.number("semester", 0)) || null;
    if (!/^[A-Z0-9-]{2,16}$/.test(code)) throw badRequest("Use a short subject code like CS201.");
    if (!name) throw badRequest("Enter the subject name.");
    if (branchId) {
      const branch = await prisma.branch.findUnique({ where: { id: branchId } });
      if (!branch) throw badRequest("Choose a valid branch.");
    }
    if (semester != null && (semester < 1 || semester > 8)) throw badRequest("Semester must be between 1 and 8.");

    const clash = await prisma.subject.findUnique({ where: { code } });
    if (clash) throw conflict("A subject with that code already exists.");

    const subject = await prisma.subject.create({
      data: { code, name: name.slice(0, 80), branchId, semester },
    });
    await audit(admin.id, "CREATE_SUBJECT", "Subject", subject.id, { code, name });
    return { ok: true, subject_id: subject.id };
  },

  async setSubjectActive(input: Input) {
    const admin = await requireRole("ADMIN", "SUPER_ADMIN");
    const id = input.text("subject_id");
    const active = input.truthy("is_active");
    await prisma.subject.update({ where: { id }, data: { isActive: active } });
    await audit(admin.id, "TOGGLE_SUBJECT", "Subject", id, { active });
    return { ok: true };
  },

  async setSettings(input: Input) {
    const admin = await requireRole("ADMIN", "SUPER_ADMIN");
    const value = input.truthy("farewell_banner");
    await prisma.platformSetting.upsert({
      where: { key: "farewellBanner" },
      update: { value },
      create: { key: "farewellBanner", value },
    });
    await audit(admin.id, "UPDATE_SETTINGS", "PlatformSetting", "farewellBanner", { value });
    return { ok: true };
  },

  async adminColleges() {
    await requireRole("ADMIN", "SUPER_ADMIN");
    const colleges = await prisma.college.findMany({
      include: { domains: true, locations: true, fieldMaps: true },
      orderBy: { name: "asc" },
    });
    return colleges.map((college) => ({
      college_id: college.id,
      name: college.name,
      code: college.code,
      campus: college.campus,
      aliases: college.aliases,
      is_active: college.isActive,
      domains: college.domains.map((domain) => ({
        domain_id: domain.id,
        domain: domain.domain,
        is_active: domain.isActive,
      })),
      locations: college.locations.map((location) => ({
        location_id: location.id,
        name: location.name,
        campus: location.campus,
      })),
      field_maps: college.fieldMaps.map((map) => ({
        field: map.field,
        label_patterns: map.labelPatterns,
        required: map.required,
      })),
    }));
  },

  async saveCollege(input: Input) {
    const admin = await requireRole("ADMIN", "SUPER_ADMIN");
    const id = input.optional("college_id");
    const name = input.text("name");
    const code = input.text("code").toUpperCase();

    if (id && !name && !code) {
      const college = await prisma.college.update({
        where: { id },
        data: { isActive: input.truthy("is_active") },
      });
      await audit(admin.id, "TOGGLE_COLLEGE", "College", id, { active: college.isActive });
      return { ok: true, college_id: id };
    }

    const campus = input.text("campus", "LAVALE").toUpperCase();
    const aliases = input.text("aliases").split(",").map((entry) => entry.trim()).filter(Boolean);
    if (!name || !code) throw badRequest("Enter the college name and code.");
    if (!/^[A-Z0-9-]{2,12}$/.test(code)) throw badRequest("Use a short code like SIT or SIBM.");

    const clash = await prisma.college.findFirst({
      where: { OR: [{ name }, { code }], ...(id ? { id: { not: id } } : {}) },
    });
    if (clash) throw badRequest("A college with that name or code already exists.");

    const college = id
      ? await prisma.college.update({
          where: { id },
          data: { name, code, campus, aliases, isActive: input.truthy("is_active") },
        })
      : await prisma.college.create({
          data: { name, code, campus, aliases, isActive: input.truthy("is_active") },
        });

    await audit(admin.id, id ? "UPDATE_COLLEGE" : "CREATE_COLLEGE", "College", college.id, { name, code });
    return { ok: true, college_id: college.id };
  },

  async saveCollegeDomain(input: Input) {
    const admin = await requireRole("ADMIN", "SUPER_ADMIN");
    const collegeId = input.text("college_id");
    const domain = input.text("domain").toLowerCase().replace(/^@/, "");
    if (!collegeId) throw badRequest("Choose a college.");
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw badRequest("Enter a domain like college.edu.in.");

    const exists = await prisma.collegeEmailDomain.findUnique({ where: { domain } });
    if (exists) throw badRequest("That email domain is already assigned.");

    await prisma.collegeEmailDomain.create({ data: { collegeId, domain } });
    await audit(admin.id, "ADD_COLLEGE_DOMAIN", "College", collegeId, { domain });
    return { ok: true };
  },

  async setCollegeDomainActive(input: Input) {
    const admin = await requireRole("ADMIN", "SUPER_ADMIN");
    const id = input.text("domain_id");
    const active = input.truthy("is_active");
    await prisma.collegeEmailDomain.update({ where: { id }, data: { isActive: active } });
    await audit(admin.id, "TOGGLE_COLLEGE_DOMAIN", "CollegeEmailDomain", id, { active });
    return { ok: true };
  },

  async saveCampusLocation(input: Input) {
    const admin = await requireRole("ADMIN", "SUPER_ADMIN");
    const collegeId = input.optional("college_id");
    const name = input.text("name");
    const campus = input.text("campus", "LAVALE").toUpperCase();
    const notes = input.text("notes");
    if (!name) throw badRequest("Enter the place name.");

    const existing = await prisma.campusLocation.findFirst({ where: { name, campus } });
    if (existing) throw badRequest("That place already exists on this campus.");

    const location = await prisma.campusLocation.create({
      data: { collegeId, name, campus, notes: notes || null },
    });
    await audit(admin.id, "ADD_CAMPUS_LOCATION", "CampusLocation", location.id, { name, campus });
    return { ok: true, location_id: location.id };
  },

  async saveCollegeFieldMap(input: Input) {
    const admin = await requireRole("ADMIN", "SUPER_ADMIN");
    const collegeId = input.text("college_id");
    const field = input.text("field");
    const allowed = ["fullName", "studentNumber", "college", "course", "academicYear"];
    if (!allowed.includes(field)) throw badRequest("Choose a field to map.");
    const patterns = input.text("label_patterns").split(",").map((entry) => entry.trim()).filter(Boolean);

    await prisma.collegeIdFieldMap.upsert({
      where: { collegeId_field: { collegeId, field } },
      update: { labelPatterns: patterns, required: input.truthy("required") },
      create: { collegeId, field, labelPatterns: patterns, required: input.truthy("required") },
    });
    await audit(admin.id, "UPDATE_FIELD_MAP", "College", collegeId, { field, patterns });
    return { ok: true };
  },
};
