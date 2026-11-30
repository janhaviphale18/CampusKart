import sharp from "sharp";
import { createWorker, OEM, type Worker } from "tesseract.js";
import { storagePaths } from "./storage";

export type OcrResult = { text: string; confidence: number };

export class OcrUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OcrUnavailableError";
  }
}

let workerPromise: Promise<Worker> | null = null;

async function worker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = createWorker(process.env.OCR_LANG || "eng", OEM.LSTM_ONLY, {
      cachePath: storagePaths.tessdata,
      logger: () => undefined,
    }).catch((error) => {
      workerPromise = null;
      throw error;
    });
  }
  return workerPromise;
}

export async function recognise(buffer: Buffer): Promise<OcrResult> {
  const timeout = Number(process.env.OCR_TIMEOUT_MS || 60000);
  let instance: Worker;
  try {
    instance = await withTimeout(worker(), timeout);
  } catch (error) {
    throw new OcrUnavailableError("The OCR engine could not start.");
  }

  try {
    const result = await withTimeout(instance.recognize(buffer), timeout);
    const text = String(result.data?.text || "").trim();
    const confidence = Number(result.data?.confidence || 0);
    return { text, confidence };
  } catch (error) {
    if (error instanceof OcrUnavailableError) {
      await instance.terminate().catch(() => undefined);
      workerPromise = null;
    }
    throw new OcrUnavailableError("The ID card could not be read by the OCR engine.");
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new OcrUnavailableError("OCR timed out.")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

const LAPLACIAN = [0, 1, 0, 1, -4, 1, 0, 1, 0];

export async function blurScore(buffer: Buffer): Promise<number> {
  try {
    const stats = await sharp(buffer)
      .greyscale()
      .resize({ width: 800, withoutEnlargement: true })
      .convolve({ width: 3, height: 3, kernel: LAPLACIAN })
      .stats();
    return Number(stats.channels[0]?.stdev || 0);
  } catch {
    return 0;
  }
}

export async function prepareForOcr(buffer: Buffer): Promise<Buffer> {
  return sharp(buffer)
    .rotate()
    .greyscale()
    .normalise()
    .sharpen()
    .resize({ width: 1800, withoutEnlargement: false })
    .png()
    .toBuffer();
}
