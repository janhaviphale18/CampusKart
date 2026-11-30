import { describe, expect, it } from "vitest";
import {
  compareIdentity,
  extractFields,
  normaliseName,
  normaliseStudentNumber,
  normaliseText,
} from "@/lib/identity";

describe("normalisers", () => {
  it("upper-cases and strips punctuation from names", () => {
    expect(normaliseName("  janhavi  umesh-phale ")).toBe("JANHAVI UMESH PHALE");
    expect(normaliseName("O'Brien")).toBe("O BRIEN");
  });

  it("keeps digits when normalising student numbers", () => {
    expect(normaliseStudentNumber(" 1234-5678 901 ")).toBe("12345678901");
  });

  it("normalises free text for college matching", () => {
    expect(normaliseText("Symbiosis Institute of Technology.")).toBe(
      "SYMBIOSIS INSTITUTE OF TECHNOLOGY"
    );
  });
});

describe("extractFields", () => {
  it("reads labelled fields from ID-card OCR text", () => {
    const text = [
      "SYMBIOSIS INSTITUTE OF TECHNOLOGY",
      "STUDENT IDENTITY CARD",
      "Name: JANHAVI UMESH PHALE",
      "PRN: 12345678901",
      "Course: Computer Science and Engineering",
      "Academic Year: 2024-25",
    ].join("\n");

    const fields = extractFields(text);
    expect(fields.fullName).toBe("JANHAVI UMESH PHALE");
    expect(fields.studentNumber).toBe("12345678901");
    expect(fields.course).toBe("Computer Science and Engineering");
    expect(fields.college).toContain("SYMBIOSIS");
  });

  it("falls back to a long number when the PRN label is missing", () => {
    const fields = extractFields("Name: TEST STUDENT\n99887766554");
    expect(fields.studentNumber).toBe("99887766554");
  });
});

describe("compareIdentity", () => {
  const base = {
    entered: {
      fullName: "Janhavi Umesh Phale",
      studentNumber: "1234 5678 901",
      collegeName: "Symbiosis Institute of Technology",
      collegeAliases: ["SIT"],
      course: "Computer Science and Engineering",
    },
    extracted: {
      fullName: "JANHAVI UMESH PHALE",
      studentNumber: "12345678901",
      college: "SYMBIOSIS INSTITUTE OF TECHNOLOGY",
      course: "Computer Science and Engineering",
      academicYear: "2024-25",
    },
    ocrConfidence: 92,
    minimumConfidence: 55,
  };

  it("matches when every required field agrees", () => {
    const outcome = compareIdentity(base);
    expect(outcome.matched).toBe(true);
    expect(outcome.unreadable).toBe(false);
    expect(outcome.mismatched).toHaveLength(0);
  });

  it("hard-fails on a name mismatch", () => {
    const outcome = compareIdentity({
      ...base,
      entered: { ...base.entered, fullName: "Priya Sharma" },
    });
    expect(outcome.matched).toBe(false);
    expect(outcome.mismatched.map((field) => field.field)).toContain("fullName");
  });

  it("hard-fails on a student-number mismatch", () => {
    const outcome = compareIdentity({
      ...base,
      entered: { ...base.entered, studentNumber: "55555555555" },
    });
    expect(outcome.matched).toBe(false);
    expect(outcome.mismatched.map((field) => field.field)).toContain("studentNumber");
  });

  it("treats low OCR confidence as unreadable", () => {
    const outcome = compareIdentity({ ...base, ocrConfidence: 10 });
    expect(outcome.unreadable).toBe(true);
    expect(outcome.matched).toBe(false);
  });

  it("only enforces the configured extra fields", () => {
    const outcome = compareIdentity({
      ...base,
      requiredFields: ["fullName", "studentNumber", "college", "course"],
      extracted: { ...base.extracted, course: "Mechanical Engineering" },
    });
    expect(outcome.matched).toBe(false);
    expect(outcome.mismatched.map((field) => field.field)).toEqual(["course"]);
  });
});
