import { describe, expect, it } from "vitest";
import { Input, readInput } from "@/server/request";
import { fairPrice, mediaUrl, paged, rupees, sqlDate } from "@/server/views";

function inputFrom(entries: Record<string, string | string[]>): Input {
  const map = new Map<string, Array<string | File>>();
  for (const [key, value] of Object.entries(entries)) {
    map.set(key, Array.isArray(value) ? value : [value]);
  }
  return new Input(map);
}

describe("Input", () => {
  it("trims text and returns fallbacks", () => {
    const input = inputFrom({ name: "  Rahul  " });
    expect(input.text("name")).toBe("Rahul");
    expect(input.text("missing", "fallback")).toBe("fallback");
    expect(input.optional("missing")).toBeNull();
  });

  it("parses numbers and truthy flags", () => {
    const input = inputFrom({ price: "240", flag: "yes", off: "0" });
    expect(input.number("price")).toBe(240);
    expect(input.number("missing", 5)).toBe(5);
    expect(input.truthy("flag")).toBe(true);
    expect(input.truthy("off")).toBe(false);
  });

  it("collects repeated list values and drops blanks", () => {
    const input = inputFrom({ item_ids: ["a", " b ", ""] });
    expect(input.list("item_ids")).toEqual(["a", "b"]);
  });
});

describe("readInput", () => {
  it("expands JSON arrays into repeated entries", async () => {
    const request = new Request("http://localhost/api/action/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ item_ids: ["x", "y"], note: "hi" }),
    });
    const input = await readInput(request);
    expect(input.list("item_ids")).toEqual(["x", "y"]);
    expect(input.text("note")).toBe("hi");
  });

  it("tolerates an empty or invalid body", async () => {
    const request = new Request("http://localhost/api/action/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "not json",
    });
    const input = await readInput(request);
    expect(input.text("anything")).toBe("");
  });
});

describe("view helpers", () => {
  it("converts paise to rupees", () => {
    expect(rupees(65000)).toBe(650);
    expect(rupees(null)).toBe(0);
  });

  it("formats SQL dates as UTC strings", () => {
    expect(sqlDate(new Date("2026-11-22T05:21:33.000Z"))).toBe("2026-11-22 05:21:33");
    expect(sqlDate(null)).toBeNull();
  });

  it("prefixes stored media paths and falls back to the hero image", () => {
    expect(mediaUrl("listings/a.jpg")).toBe("/api/files/listings/a.jpg");
    expect(mediaUrl(null)).toBe("/images/hero.jpg");
  });

  it("pages results with 1-based metadata", () => {
    const page = paged([1, 2, 3], 25, 2, 3);
    expect(page.total).toBe(25);
    expect(page.page).toBe(2);
    expect(page.pages).toBe(9);
  });

  it("keeps the fair-price band ordered", () => {
    const band = fairPrice(1200, "GOOD", 6);
    expect(band.low).toBeGreaterThan(0);
    expect(band.high).toBeGreaterThan(band.low);
  });
});
