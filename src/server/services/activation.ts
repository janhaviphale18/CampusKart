import { prisma } from "@/lib/db";
import { badRequest, notFound, tooMany } from "@/lib/errors";
import { createOtp, otpExpiry, otpMatches } from "@/lib/otp";
import { sendOtpMail } from "@/lib/mail";
import { notify } from "@/lib/notify";

const TTL = () => Number(process.env.OTP_TTL_MINUTES || 10);
const MAX_ATTEMPTS = () => Number(process.env.OTP_MAX_ATTEMPTS || 5);
const RESEND_SECONDS = () => Number(process.env.OTP_RESEND_SECONDS || 60);

export async function sendActivationOtp(applicationId: string) {
  const application = await prisma.registrationApplication.findUnique({
    where: { id: applicationId },
    include: { user: true },
  });
  if (!application) throw notFound("Registration not found.");
  if (application.status !== "PENDING_EMAIL_OTP") {
    throw badRequest("This registration is not waiting for an email code.");
  }
  if (!application.userId) throw badRequest("This registration has no account yet.");

  const recent = await prisma.emailOtp.findFirst({
    where: {
      email: application.email,
      purpose: "COLLEGE_EMAIL",
      createdAt: { gt: new Date(Date.now() - RESEND_SECONDS() * 1000) },
    },
    orderBy: { createdAt: "desc" },
  });
  if (recent) {
    throw tooMany(`Please wait ${RESEND_SECONDS()} seconds before asking for another code.`);
  }

  const sentToday = await prisma.emailOtp.count({
    where: {
      email: application.email,
      purpose: "COLLEGE_EMAIL",
      createdAt: { gt: new Date(Date.now() - 3600 * 1000) },
    },
  });
  if (sentToday >= 6) throw tooMany("Too many codes requested. Try again in an hour.");

  await prisma.emailOtp.updateMany({
    where: { email: application.email, purpose: "COLLEGE_EMAIL", usedAt: null },
    data: { usedAt: new Date() },
  });

  const { code, hash } = createOtp(`application:${application.id}`);
  await prisma.emailOtp.create({
    data: {
      email: application.email,
      applicationId: application.id,
      userId: application.userId,
      purpose: "COLLEGE_EMAIL",
      codeHash: hash,
      expiresAt: otpExpiry(TTL()),
      maxAttempts: MAX_ATTEMPTS(),
    },
  });

  await sendOtpMail(application.email, code, TTL());
  await prisma.verificationHistory.create({
    data: {
      applicationId: application.id,
      userId: application.userId,
      action: "OTP_SENT",
      reason: "Activation code emailed to the college address.",
    },
  });

  return { ok: true, email: application.email, expires_in_minutes: TTL() };
}

export async function confirmActivation(email: string, code: string) {
  const address = email.trim().toLowerCase();
  if (!/^\d{6}$/.test(code.trim())) throw badRequest("Enter the 6-digit code from the email.");

  const otp = await prisma.emailOtp.findFirst({
    where: { email: address, purpose: "COLLEGE_EMAIL", usedAt: null },
    orderBy: { createdAt: "desc" },
  });
  if (!otp) throw badRequest("Ask for a new code first.");
  if (otp.expiresAt.getTime() < Date.now()) throw badRequest("That code has expired. Ask for a new one.");
  if (otp.attempts >= otp.maxAttempts) {
    throw tooMany("Too many wrong attempts. Ask for a new code.");
  }

  const matched = otpMatches(`application:${otp.applicationId}`, code.trim(), otp.codeHash);
  await prisma.emailOtp.update({
    where: { id: otp.id },
    data: { attempts: { increment: 1 }, usedAt: matched ? new Date() : null },
  });

  if (!matched) {
    const remaining = otp.maxAttempts - otp.attempts - 1;
    throw badRequest(
      remaining > 0
        ? `That code is not correct. ${remaining} attempt${remaining === 1 ? "" : "s"} left.`
        : "That code is not correct. Ask for a new code."
    );
  }

  const application = await prisma.registrationApplication.findUnique({
    where: { id: otp.applicationId as string },
  });
  if (!application || !application.userId) throw badRequest("Registration not found.");

  await prisma.$transaction([
    prisma.user.update({
      where: { id: application.userId },
      data: { status: "ACTIVE", emailVerifiedAt: new Date() },
    }),
    prisma.studentVerification.updateMany({
      where: { userId: application.userId },
      data: { status: "APPROVED", approvedAt: new Date() },
    }),
    prisma.registrationApplication.update({
      where: { id: application.id },
      data: { status: "ACTIVATED" },
    }),
    prisma.verificationHistory.create({
      data: {
        applicationId: application.id,
        userId: application.userId,
        action: "OTP_VERIFIED",
        reason: "College email code verified.",
      },
    }),
    prisma.verificationHistory.create({
      data: {
        applicationId: application.id,
        userId: application.userId,
        action: "ACCOUNT_ACTIVATED",
      },
    }),
  ]);

  await notify(
    application.userId,
    "VERIFICATION",
    "Account activated",
    "Your college email is verified. You can now buy, sell and rent on CampusKart."
  );

  return { ok: true, activated: true, email: address };
}

export async function resendActivation(email: string) {
  const application = await prisma.registrationApplication.findFirst({
    where: { email: email.trim().toLowerCase(), status: "PENDING_EMAIL_OTP" },
    orderBy: { submittedAt: "desc" },
  });
  if (!application) throw notFound("No registration is waiting for an email code.");
  return sendActivationOtp(application.id);
}

export async function verificationStatus(email: string) {
  const application = await prisma.registrationApplication.findFirst({
    where: { email: email.trim().toLowerCase() },
    orderBy: { submittedAt: "desc" },
  });
  if (!application) return { status: "NOT_FOUND" };

  return {
    reference: application.reference,
    status: application.status,
    identity_status: application.identityStatus,
    failure_code: application.failureCode,
    failure: application.failureDetail,
    submitted_at: application.submittedAt,
    can_resubmit: ["IDENTITY_FAILED", "OCR_FAILED", "REJECTED"].includes(application.status),
    can_send_otp: application.status === "PENDING_EMAIL_OTP",
    fields: await prisma.verificationFieldResult.findMany({
      where: { applicationId: application.id },
    }),
  };
}
