export type ComparableField = "fullName" | "studentNumber" | "college" | "course" | "academicYear";

export type FieldComparison = {
  field: ComparableField;
  entered: string;
  extracted: string | null;
  matched: boolean;
  note?: string;
};

export type IdentityOutcome = {
  matched: boolean;
  fields: FieldComparison[];
  mismatched: FieldComparison[];
  unreadable: boolean;
};

export function normaliseName(value: string): string {
  return String(value || "")
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[^A-Z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normaliseStudentNumber(value: string): string {
  return String(value || "")
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .trim();
}

export function normaliseText(value: string): string {
  return String(value || "")
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractFields(text: string): Record<ComparableField, string | null> {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const afterLabel = (labels: string[]): string | null => {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const label of labels) {
        const pattern = new RegExp(`^${label}\\s*[:\\-]?\\s*(.+)$`, "i");
        const direct = line.match(pattern);
        if (direct && direct[1] && direct[1].trim().length > 1) return direct[1].trim();
        if (new RegExp(`^${label}\\s*[:\\-]?$`, "i").test(line) && lines[i + 1]) return lines[i + 1];
      }
    }
    return null;
  };

  const name = afterLabel(["name", "student name", "full name", "name of student"]);
  const prn = afterLabel(["prn", "student id", "id no", "id number", "registration no", "roll no", "seat no"]);
  const course = afterLabel(["course", "programme", "program", "branch"]);
  const year = afterLabel(["academic year", "year", "study year"]);

  const numberFromLabel = prn && /\d/.test(prn) ? prn : null;
  const anyLongNumber = String(text || "").match(/\b\d{8,13}\b/)?.[0] ?? null;

  const collegeLine = lines.find((line) =>
    /symbiosis/i.test(line) && line.length < 120 && !/id card|identity/i.test(line)
  );

  return {
    fullName: name,
    studentNumber: numberFromLabel || anyLongNumber,
    college: collegeLine ?? null,
    course,
    academicYear: year,
  };
}

export function compareIdentity(options: {
  entered: {
    fullName: string;
    studentNumber: string;
    collegeName: string;
    collegeAliases: string[];
    course: string;
    academicYear?: string | null;
  };
  extracted: Record<ComparableField, string | null>;
  ocrConfidence: number;
  minimumConfidence: number;
  requiredFields?: ComparableField[];
}): IdentityOutcome {
  const required = options.requiredFields ?? ["fullName", "studentNumber", "college"];
  const extracted = options.extracted;
  const fields: FieldComparison[] = [];

  const nameMatch = normaliseName(options.entered.fullName) === normaliseName(extracted.fullName || "");
  fields.push({
    field: "fullName",
    entered: options.entered.fullName,
    extracted: extracted.fullName,
    matched: Boolean(extracted.fullName) && nameMatch,
    note: extracted.fullName ? undefined : "Name was not found on the card.",
  });

  const enteredNumber = normaliseStudentNumber(options.entered.studentNumber);
  const extractedNumber = normaliseStudentNumber(extracted.studentNumber || "");
  fields.push({
    field: "studentNumber",
    entered: options.entered.studentNumber,
    extracted: extracted.studentNumber,
    matched: Boolean(extractedNumber) && enteredNumber === extractedNumber,
    note: extractedNumber ? undefined : "Student ID was not found on the card.",
  });

  const collegeNames = [options.entered.collegeName, ...options.entered.collegeAliases]
    .map(normaliseText)
    .filter((value) => value.length >= 4);
  const extractedCollege = normaliseText(extracted.college || "");
  const collegeMatch = Boolean(extractedCollege) && collegeNames.some((name) => extractedCollege.includes(name));
  fields.push({
    field: "college",
    entered: options.entered.collegeName,
    extracted: extracted.college,
    matched: collegeMatch,
    note: extractedCollege ? undefined : "College name was not found on the card.",
  });

  if (required.includes("course") && options.entered.course) {
    const enteredCourse = normaliseText(options.entered.course);
    const extractedCourse = normaliseText(extracted.course || "");
    fields.push({
      field: "course",
      entered: options.entered.course,
      extracted: extracted.course,
      matched: Boolean(extractedCourse) && courseMatches(enteredCourse, extractedCourse),
      note: extractedCourse ? undefined : "Course was not printed on the card.",
    });
  }

  if (required.includes("academicYear") && options.entered.academicYear) {
    const enteredYear = normaliseText(options.entered.academicYear);
    const extractedYear = normaliseText(extracted.academicYear || "");
    fields.push({
      field: "academicYear",
      entered: options.entered.academicYear,
      extracted: extracted.academicYear,
      matched: Boolean(extractedYear) && extractedYear.includes(enteredYear),
      note: extractedYear ? undefined : "Academic year was not printed on the card.",
    });
  }

  const unreadable =
    !String(extracted.fullName || "").trim() ||
    options.ocrConfidence < options.minimumConfidence;

  const checked = fields.filter((item) => required.includes(item.field));
  return {
    matched: !unreadable && checked.every((item) => item.matched),
    fields,
    mismatched: checked.filter((item) => !item.matched),
    unreadable,
  };
}

function courseMatches(entered: string, extracted: string): boolean {
  if (entered === extracted) return true;
  return entered.length >= 4 && extracted.includes(entered);
}
