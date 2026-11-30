import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { badRequest } from "./errors";
import { signPayload, verifySignature } from "./crypto";

// Storage lives outside the bundle; keep it explicit so Turbopack does not trace the whole project.
const ROOT = path.resolve(/*turbopackIgnore: true*/ process.env.STORAGE_DIR || "./storage");

export const storagePaths = {
  idCards: path.join(/*turbopackIgnore: true*/ ROOT, "id-cards"),
  listings: path.join(/*turbopackIgnore: true*/ ROOT, "listings"),
  receipts: path.join(/*turbopackIgnore: true*/ ROOT, "receipts"),
  privateReceipts: path.join(/*turbopackIgnore: true*/ ROOT, "receipts"),
  mailLog: path.join(/*turbopackIgnore: true*/ ROOT, "mail.log"),
  tessdata: path.join(/*turbopackIgnore: true*/ ROOT, "tessdata"),
};

export async function ensureStorage(): Promise<void> {
  await Promise.all(
    [storagePaths.idCards, storagePaths.listings, storagePaths.receipts, storagePaths.tessdata].map((dir) =>
      fs.mkdir(/*turbopackIgnore: true*/ dir, { recursive: true })
    )
  );
}

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

export type StoredImage = {
  relativePath: string;
  width: number;
  height: number;
  mime: string;
  size: number;
};

export async function storeImage(file: File, folder: "id-cards" | "listings"): Promise<StoredImage> {
  if (!file || typeof file === "string") throw badRequest("Choose an image to upload.");
  if (!IMAGE_TYPES.has(file.type)) throw badRequest("Upload a JPEG, PNG or WebP image.");
  if (file.size <= 0) throw badRequest("That image file is empty.");
  if (file.size > MAX_IMAGE_BYTES) throw badRequest("Each image must be 3 MB or smaller.");

  const buffer = Buffer.from(await file.arrayBuffer());
  let meta;
  try {
    meta = await sharp(buffer).metadata();
  } catch {
    throw badRequest("That file is not a readable image.");
  }
  if (!meta.width || !meta.height) throw badRequest("That image could not be read.");
  if (meta.width < 320 || meta.height < 200) {
    throw badRequest("That image is too small. Upload a clearer photo.");
  }
  if (meta.width > 8000 || meta.height > 8000) {
    throw badRequest("That image is too large. Use a photo below 8000 pixels wide.");
  }

  const name = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString("hex")}.jpg`;
  const target = path.join(/*turbopackIgnore: true*/ ROOT, folder, name);
  await ensureStorage();

  const normalised = await sharp(buffer).rotate().jpeg({ quality: 88, mozjpeg: true }).toBuffer();
  await fs.writeFile(/*turbopackIgnore: true*/ target, normalised);

  return {
    relativePath: `${folder}/${name}`,
    width: meta.width,
    height: meta.height,
    mime: "image/jpeg",
    size: normalised.length,
  };
}

export async function readStored(relativePath: string): Promise<Buffer | null> {
  const safe = safeRelativePath(relativePath);
  if (!safe) return null;
  try {
    return await fs.readFile(path.join(/*turbopackIgnore: true*/ ROOT, safe));
  } catch {
    return null;
  }
}

export function absolutePath(relativePath: string): string {
  return path.join(/*turbopackIgnore: true*/ ROOT, safeRelativePath(relativePath) || "");
}

export function safeRelativePath(value: string): string | null {
  const clean = String(value || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean || clean.includes("..") || clean.includes("\0")) return null;
  if (!/^(id-cards|listings|receipts)\/[a-zA-Z0-9._-]+$/.test(clean)) return null;
  return clean;
}

export function isPrivatePath(value: string): boolean {
  return value.startsWith("id-cards/") || value.startsWith("receipts/");
}

export function signedUrl(relativePath: string, seconds = 300): string {
  const expires = Math.floor(Date.now() / 1000) + seconds;
  const payload = `${relativePath}:${expires}`;
  const signature = signPayload(payload, secret());
  return `/api/files/${relativePath}?expires=${expires}&signature=${encodeURIComponent(signature)}`;
}

export function validSignature(relativePath: string, expires: string | null, signature: string | null): boolean {
  if (!expires || !signature) return false;
  const until = Number(expires);
  if (!Number.isFinite(until) || until * 1000 < Date.now()) return false;
  const payload = `${relativePath}:${until}`;
  return verifySignature(payload, signature, secret());
}

function secret(): string {
  const value = process.env.SESSION_SECRET;
  if (!value || value.length < 16) {
    throw new Error("SESSION_SECRET must be set to at least 16 characters.");
  }
  return value;
}

export async function publicImageUrl(relativePath: string | null | undefined): Promise<string | null> {
  if (!relativePath) return null;
  return `/api/files/${relativePath}`;
}
