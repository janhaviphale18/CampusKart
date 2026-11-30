import fs from "node:fs/promises";
import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import { storagePaths } from "./storage";

type Mail = { to: string; subject: string; text: string; html?: string };

function smtpConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

let transport: Transporter | null = null;

function mailer(): Transporter {
  if (!transport) {
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: String(process.env.SMTP_SECURE || "false") === "true",
      auth: { user: process.env.SMTP_USER as string, pass: process.env.SMTP_PASS as string },
    });
  }
  return transport;
}

export async function sendMail(mail: Mail): Promise<{ delivered: boolean; channel: "smtp" | "log" }> {
  const from = process.env.MAIL_FROM || "CampusKart <no-reply@campuskart.local>";

  if (smtpConfigured()) {
    await mailer().sendMail({ from, to: mail.to, subject: mail.subject, text: mail.text, html: mail.html });
    return { delivered: true, channel: "smtp" };
  }

  await fs.mkdir(storagePaths.mailLog.replace(/[\\/][^\\/]+$/, ""), { recursive: true });
  const entry = {
    at: new Date().toISOString(),
    to: mail.to,
    from,
    subject: mail.subject,
    text: mail.text,
  };
  await fs.appendFile(storagePaths.mailLog, `${JSON.stringify(entry)}\n`, "utf8");
  return { delivered: false, channel: "log" };
}

export async function sendOtpMail(to: string, code: string, minutes: number): Promise<void> {
  await sendMail({
    to,
    subject: "Your CampusKart verification code",
    text: [
      "Your CampusKart verification code is " + code + ".",
      `It expires in ${minutes} minutes.`,
      "If you did not create a CampusKart account, ignore this email.",
    ].join("\n\n"),
  });
}

export async function sendAccountApprovedMail(to: string, name: string): Promise<void> {
  await sendMail({
    to,
    subject: "Your CampusKart ID card was approved",
    text: `Hi ${name},\n\nAn administrator approved your college ID card. Enter the verification code we emailed you to activate your account.\n\nCampusKart`,
  });
}
