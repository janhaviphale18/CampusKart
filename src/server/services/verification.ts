import { prisma } from "@/lib/db";
import { badRequest, conflict, notFound, tooMany } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import { hashPassword } from "@/lib/crypto";
import { compareIdentity, extractFields } from "@/lib/identity";
import { blurScore, OcrUnavailableError, prepareForOcr, recognise } from "@/lib/ocr";
import { readStored, storeImage } from "@/lib/storage";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/notify";
import type { Input } from "../request";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function setting(key: string): Promise<unknown> {
  const row = await prisma.platformSetting.findUnique({ where: { key } });
  return row?.value ?? null;
}

export async function submitApplication(input: Input) {
  const fullName = input.text("full_name").replace(/\s+/g, " ");
  const email = input.text("email").toLowerCase();
  const password = input.text("password");
  const collegeId = input.text("institute_id");
  const branchId = input.optional("branch_id");
  const studentNumber = input.text("college_id");
  const year = input.number("year", 0);
  const semester = input.number("semester", 0);
  const age = input.number("age", 0);
  const gender = input.text("gender");
  const phone = input.text("phone_no");

  const registrationOpen = await setting("registrationOpen");
  if (registrationOpen === false) throw badRequest("Registration is closed right now.");

  if (!fullName || fullName.split(" ").length < 2) {
    throw badRequest("Enter your full name exactly as it appears on your ID card.");
  }
  if (!EMAIL_RE.test(email)) throw badRequest("Enter a valid email address.");
  if (password.length < 8) throw badRequest("Password must be at least 8 characters.");
  if (!collegeId) throw badRequest("Select your college.");
  if (!studentNumber) throw badRequest("Enter your college ID or PRN.");

  const college = await prisma.college.findUnique({
    where: { id: collegeId },
    include: { domains: { where: { isActive: true } }, fieldMaps: true },
  });
  if (!college || !college.isActive) throw badRequest("Select a valid college.");

  const enforceDomain = (await setting("requireCollegeEmailDomain")) === true;
  if (enforceDomain) {
    if (!college.domains.length) {
      throw badRequest(
        `College email domains are not configured for ${college.name} yet. Please contact the administrator.`
      );
    }
    const domainOk = college.domains.some((entry) => email.endsWith(`@${entry.domain}`));
    if (!domainOk) {
      throw badRequest(
        `Use your ${college.code} college email (${college.domains.map((d) => "@" + d.domain).join(", ")}).`
      );
    }
  }

  if (!rateLimit(`register:${email}`, 5, 600)) {
    throw tooMany("Too many registration attempts. Please wait a few minutes.");
  }

  const existingUser = await prisma.user.findUnique({ where: { email } });
  if (existingUser && existingUser.status === "ACTIVE") {
    throw conflict("This email is already registered.");
  }

  const existingByNumber = await prisma.studentVerification.findFirst({
    where: { collegeId, studentNumber },
    include: { user: true },
  });
  if (existingByNumber) throw conflict("This college ID / PRN is already registered.");

  const card = input.file("id_card");
  if (!card) throw badRequest("Upload a clear photo of your student ID card.");
  const stored = await storeImage(card, "id-cards");

  const previous = await prisma.registrationApplication.findFirst({
    where: {
      OR: [{ email }, { collegeId, studentNumber }],
    },
  });
  if (
    previous &&
    (previous.status === "PENDING_ID_REVIEW" || previous.status === "PENDING_EMAIL_OTP")
  ) {
    throw conflict("Your application is already with the admin team for review.");
  }

  const buffer = await readStored(stored.relativePath);
  if (!buffer) throw badRequest("The uploaded ID card could not be saved.");

  const branch = branchId ? await prisma.branch.findUnique({ where: { id: branchId } }) : null;

  const application = previous
    ? await prisma.registrationApplication.update({
        where: { id: previous.id },
        data: {
          fullName,
          email,
          passwordHash: hashPassword(password),
          collegeId,
          branchId: branch?.id ?? null,
          studentNumber,
          course: branch?.name ?? "Not specified",
          academicYear: year ? `Year ${year}` : null,
          year: year || null,
          semester: semester || null,
          gender: gender || null,
          age: age || null,
          phone: phone || null,
          idCardPath: stored.relativePath,
          idCardMime: stored.mime,
          idCardSize: stored.size,
          termsAccepted: input.truthy("terms"),
          status: "DRAFT",
          identityStatus: "NOT_CHECKED",
          failureCode: null,
          failureDetail: undefined,
          decidedAt: null,
          decidedById: null,
          userId: null,
          submittedAt: new Date(),
        },
      })
    : await prisma.registrationApplication.create({
        data: {
          reference: referenceCode(),
          fullName,
          email,
          passwordHash: hashPassword(password),
          collegeId,
          branchId: branch?.id ?? null,
          studentNumber,
          course: branch?.name ?? "Not specified",
          academicYear: year ? `Year ${year}` : null,
          year: year || null,
          semester: semester || null,
          gender: gender || null,
          age: age || null,
          phone: phone || null,
          idCardPath: stored.relativePath,
          idCardMime: stored.mime,
          idCardSize: stored.size,
          termsAccepted: input.truthy("terms"),
        },
      });

  const blur = await blurScore(buffer);
  if (blur < 4) {
    return fail(application.id, {
      code: "BLURRY_IMAGE",
      message:
        "That ID card photo is too blurry to check. Take a new photo in good light, with the card flat and fully in frame.",
      fields: [],
    });
  }

  let text = "";
  let confidence = 0;
  try {
    const prepared = await prepareForOcr(buffer);
    const result = await recognise(prepared);
    text = result.text;
    confidence = result.confidence;
  } catch (error) {
    return fail(application.id, {
      code: error instanceof OcrUnavailableError ? "OCR_UNAVAILABLE" : "OCR_FAILED",
      message:
        "We could not read your ID card. Upload a clearer photo where all text is visible and straight.",
      fields: [],
    });
  }

  const extracted = extractFields(text);
  const required = requiredFields(college.fieldMaps);
  const outcome = compareIdentity({
    entered: {
      fullName,
      studentNumber,
      collegeName: college.name,
      collegeAliases: college.aliases,
      course: branch?.name ?? "",
      academicYear: year ? String(year) : null,
    },
    extracted,
    ocrConfidence: confidence,
    minimumConfidence: Number(process.env.OCR_MIN_CONFIDENCE || 55),
    requiredFields: required,
  });

  if (outcome.unreadable) {
    return fail(application.id, {
      code: "OCR_UNREADABLE",
      message:
        "The text on that ID card could not be read reliably. Upload a sharper, well-lit photo with no glare.",
      fields: outcome.fields,
      text,
      confidence,
    });
  }

  if (!outcome.matched) {
    const problems = outcome.mismatched.map(
      (field) =>
        `${label(field.field)} mismatch: you entered "${field.entered}" but the card shows "${
          field.extracted ?? "nothing readable"
        }".`
    );
    return fail(application.id, {
      code: "IDENTITY_MISMATCH",
      message:
        "Your details do not match the ID card, so registration has stopped. Correct the details or upload the correct card.",
      fields: outcome.fields,
      problems,
      text,
      confidence,
    });
  }

  const user = await prisma.user.upsert({
    where: { email },
    update: { status: "PENDING", collegeId },
    create: {
      email,
      passwordHash: application.passwordHash,
      firstName: firstName(fullName),
      lastName: lastName(fullName),
      role: "STUDENT",
      status: "PENDING",
      collegeId,
    },
  });

  await prisma.studentVerification.upsert({
    where: { userId: user.id },
    update: {
      collegeId,
      branchId: branch?.id ?? null,
      studentNumber,
      course: branch?.name ?? "Not specified",
      academicYear: year ? `Year ${year}` : null,
      year: year || null,
      semester: semester || null,
      gender: gender || null,
      age: age || null,
      status: "PENDING",
      idCardPath: stored.relativePath,
    },
    create: {
      userId: user.id,
      collegeId,
      branchId: branch?.id ?? null,
      studentNumber,
      course: branch?.name ?? "Not specified",
      academicYear: year ? `Year ${year}` : null,
      year: year || null,
      semester: semester || null,
      gender: gender || null,
      age: age || null,
      status: "PENDING",
      idCardPath: stored.relativePath,
    },
  });

  if (phone) {
    await prisma.userPhone.upsert({
      where: { userId_number: { userId: user.id, number: phone } },
      update: {},
      create: { userId: user.id, number: phone },
    });
  }

  await prisma.registrationApplication.update({
    where: { id: application.id },
    data: {
      status: "PENDING_ID_REVIEW",
      identityStatus: "MATCHED",
      ocrText: text,
      ocrConfidence: confidence,
      userId: user.id,
      fields: {
        deleteMany: {},
        create: outcome.fields.map((field) => ({
          field: field.field,
          enteredValue: field.entered,
          extractedValue: field.extracted,
          matched: field.matched,
          note: field.note,
        })),
      },
      history: {
        create: { action: "SUBMITTED", reason: "ID card text matched the entered details." },
      },
    },
  });

  return {
    application_id: application.id,
    status: "PENDING_ID_REVIEW",
    verified: false,
    title: "ID card matched",
    message:
      "Your ID card matched the details you entered. An administrator now checks the card, and after approval we email a verification code to activate your account.",
    problems: [] as string[],
    name_on_card: extracted.fullName,
    checked: outcome.fields.filter((f) => f.matched).map((f) => label(f.field)),
    read_text: text,
  };
}

async function fail(
  applicationId: string,
  detail: {
    code: string;
    message: string;
    fields: Array<{ field: string; entered: string; extracted: string | null; matched: boolean; note?: string }>;
    problems?: string[];
    text?: string;
    confidence?: number;
  }
) {
  const status = detail.code === "IDENTITY_MISMATCH" ? "IDENTITY_FAILED" : "OCR_FAILED";
  await prisma.registrationApplication.update({
    where: { id: applicationId },
    data: {
      status,
      identityStatus: detail.code === "IDENTITY_MISMATCH" ? "MISMATCH" : "UNREADABLE",
      failureCode: detail.code,
      failureDetail: { message: detail.message, problems: detail.problems ?? [] },
      ocrText: detail.text ?? null,
      ocrConfidence: detail.confidence ?? null,
      fields: {
        deleteMany: {},
        create: detail.fields.map((field) => ({
          field: field.field,
          enteredValue: field.entered,
          extractedValue: field.extracted,
          matched: field.matched,
          note: field.note,
        })),
      },
      history: {
        create: { action: "IDENTITY_FAILED", reason: detail.code },
      },
    },
  });

  return {
    application_id: applicationId,
    status,
    verified: false,
    title: detail.code === "IDENTITY_MISMATCH" ? "Registration failed" : "We could not read the card",
    message: detail.message,
    problems: detail.problems ?? [],
    name_on_card: detail.fields.find((f) => f.field === "fullName")?.extracted ?? null,
    checked: detail.fields.filter((f) => f.matched).map((f) => label(f.field)),
    read_text: detail.text ?? "",
  };
}

function requiredFields(maps: Array<{ field: string; required: boolean }>) {
  const configured = maps.filter((map) => map.required).map((map) => map.field);
  const allowed = ["fullName", "studentNumber", "college", "course", "academicYear"] as const;
  type Field = (typeof allowed)[number];
  if (!configured.length) return ["fullName", "studentNumber", "college"] as Field[];
  return configured.filter((field): field is Field => allowed.includes(field as Field));
}

function label(field: string) {
  return (
    {
      fullName: "Full name",
      studentNumber: "Student ID",
      college: "College",
      course: "Course",
      academicYear: "Academic year",
    }[field] ?? field
  );
}

export function referenceCode(): string {
  const stamp = new Date().toISOString().slice(2, 10).replace(/-/g, "");
  const random = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `CK-${stamp}-${random}`;
}

function firstName(fullName: string) {
  return fullName.split(" ")[0].slice(0, 40);
}

function lastName(fullName: string) {
  return fullName.split(" ").slice(1).join(" ").slice(0, 40);
}

export async function approveApplication(adminId: string, applicationId: string) {
  const application = await prisma.registrationApplication.findUnique({ where: { id: applicationId } });
  if (!application) throw notFound("That registration was not found.");
  if (application.status !== "PENDING_ID_REVIEW") {
    throw badRequest("This registration is not waiting for ID review.");
  }
  if (!application.userId) throw badRequest("This registration has no account to approve.");

  await prisma.$transaction([
    prisma.registrationApplication.update({
      where: { id: applicationId },
      data: { status: "PENDING_EMAIL_OTP", decidedAt: new Date(), decidedById: adminId },
    }),
    prisma.studentVerification.update({
      where: { userId: application.userId },
      data: { approvedById: adminId, approvedAt: new Date() },
    }),
    prisma.verificationHistory.create({
      data: { applicationId, userId: application.userId, action: "ADMIN_APPROVED", actorId: adminId },
    }),
  ]);

  await notify(
    application.userId,
    "VERIFICATION",
    "ID card approved",
    "Your ID card was approved. Enter the code we emailed you to activate your account."
  );

  await audit(adminId, "APPROVE_ID", "RegistrationApplication", applicationId);
  return { ok: true, application };
}

export async function rejectApplication(adminId: string, applicationId: string, reason: string) {
  if (!reason.trim()) throw badRequest("Add a reason so the student knows what to fix.");
  const application = await prisma.registrationApplication.findUnique({ where: { id: applicationId } });
  if (!application) throw notFound("That registration was not found.");

  await prisma.$transaction([
    prisma.registrationApplication.update({
      where: { id: applicationId },
      data: {
        status: "REJECTED",
        decidedAt: new Date(),
        decidedById: adminId,
        failureCode: "ADMIN_REJECTED",
        failureDetail: { reason },
      },
    }),
    prisma.studentVerification.updateMany({
      where: { userId: application.userId ?? "__none__" },
      data: { status: "REJECTED", rejectionNote: reason, approvedById: adminId },
    }),
    prisma.verificationHistory.create({
      data: {
        applicationId,
        userId: application.userId,
        action: "ADMIN_REJECTED",
        actorId: adminId,
        reason,
      },
    }),
  ]);

  if (application.userId) {
    await notify(application.userId, "VERIFICATION", "ID card rejected", reason);
  }
  await audit(adminId, "REJECT_ID", "RegistrationApplication", applicationId, { reason });
  return { ok: true };
}
