export class Input {
  private data: Map<string, Array<string | File>>;

  constructor(data: Map<string, Array<string | File>>) {
    this.data = data;
  }

  has(key: string): boolean {
    const value = this.data.get(key);
    return Boolean(value && value.length);
  }

  text(key: string, fallback = ""): string {
    const value = this.data.get(key);
    if (!value || !value.length) return fallback;
    const first = value[0];
    if (typeof first === "string") return first.trim();
    return first ? first.name : fallback;
  }

  optional(key: string): string | null {
    const value = this.text(key);
    return value ? value : null;
  }

  number(key: string, fallback = 0): number {
    const raw = this.text(key);
    if (!raw) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  truthy(key: string): boolean {
    const raw = this.text(key).toLowerCase();
    return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
  }

  file(key: string): File | null {
    const value = this.data.get(key);
    if (!value) return null;
    const first = value[0];
    return first instanceof File && first.size > 0 ? first : null;
  }

  files(key: string): File[] {
    const value = this.data.get(key) || [];
    return value.filter((entry): entry is File => entry instanceof File && entry.size > 0);
  }

  list(key: string): string[] {
    const value = this.data.get(key) || [];
    return value
      .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
      .filter(Boolean);
  }

  values(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, entries] of this.data) {
      const first = entries[0];
      if (typeof first === "string") out[key] = first;
    }
    return out;
  }
}

export async function readInput(request: Request): Promise<Input> {
  const contentType = request.headers.get("content-type") || "";
  const map = new Map<string, Array<string | File>>();

  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData();
    for (const key of new Set(form.keys())) {
      map.set(key, form.getAll(key) as Array<string | File>);
    }
    return new Input(map);
  }

  let body: unknown = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  if (body && typeof body === "object" && !Array.isArray(body)) {
    for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
      if (value === null || value === undefined) continue;
      const entries = Array.isArray(value) ? value : [value];
      map.set(
        key,
        entries.map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry)))
      );
    }
  }
  return new Input(map);
}

export function clientIp(request: Request): string {
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "local"
  );
}
