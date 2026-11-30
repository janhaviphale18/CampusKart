import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import crypto from "node:crypto";

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

const COLLEGES = [
  ["SIT", "Symbiosis Institute of Technology"],
  ["SIBM", "Symbiosis Institute of Business Management"],
  ["SIMC", "Symbiosis Institute of Media & Communication"],
  ["SIDTM", "Symbiosis Institute of Digital and Telecom Management"],
  ["SSBF", "Symbiosis School of Banking and Finance"],
  ["SSBS", "Symbiosis School of Biological Sciences"],
  ["SSVAP", "Symbiosis School of Visual Arts and Photography"],
  ["SSCA", "Symbiosis School of Culinary Arts"],
  ["SSSS", "Symbiosis School of Sports Sciences"],
  ["SCON", "Symbiosis College of Nursing"],
  ["SIHS", "Symbiosis Institute of Health Sciences"],
  ["SSODL", "Symbiosis School of Online and Digital Learning"],
  ["SMCW", "Symbiosis Medical College for Women"],
  ["SCRI", "Symbiosis Centre for Research and Innovation"],
];

const CATEGORIES = [
  ["Books & Notes", "books-notes"],
  ["Electronics", "electronics"],
  ["Clothing", "clothing"],
  ["Furniture", "furniture"],
  ["Accessories", "accessories"],
  ["Sports Equipment", "sports-equipment"],
  ["Academic Equipment", "academic-equipment"],
  ["Hostel Essentials", "hostel-essentials"],
  ["Gaming", "gaming"],
  ["Others", "others"],
];

const BRANCHES = [
  ["CSE", "Computer Science and Engineering"],
  ["AIML", "Artificial Intelligence and Machine Learning"],
  ["ENTC", "Electronics and Telecommunication"],
  ["MECH", "Mechanical Engineering"],
  ["CIVIL", "Civil Engineering"],
  ["RNA", "Robotics and Automation"],
];

const SETTINGS = [
  ["campuses", ["LAVALE", "HILLTOP", "HILL_BASE"]],
  ["termsVersion", "2026-11-01"],
  ["requireCollegeEmailDomain", false],
  ["registrationOpen", true],
  ["farewellBanner", false],
];

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password.normalize("NFKC"), salt, 64, { N: 16384 });
  return ["scrypt", 16384, salt.toString("base64url"), derived.toString("base64url")].join("$");
}

async function main() {
  for (const [code, name] of COLLEGES) {
    await prisma.college.upsert({
      where: { code },
      update: { name },
      create: { code, name, city: "Pune", campus: "LAVALE" },
    });
  }

  for (const [index, [name, slug]] of CATEGORIES.entries()) {
    await prisma.category.upsert({
      where: { slug },
      update: { name, sortOrder: index },
      create: { name, slug, sortOrder: index },
    });
  }

  for (const [code, name] of BRANCHES) {
    await prisma.branch.upsert({
      where: { code },
      update: { name },
      create: { code, name },
    });
  }

  for (const [key, value] of SETTINGS) {
    await prisma.platformSetting.upsert({
      where: { key },
      update: { value },
      create: { key, value },
    });
  }

  const adminEmail = (process.env.SEED_ADMIN_EMAIL || "").trim().toLowerCase();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || "";
  if (adminEmail && adminPassword.length >= 8) {
    const college = await prisma.college.findUnique({ where: { code: "SIT" } });
    await prisma.user.upsert({
      where: { email: adminEmail },
      update: { role: "SUPER_ADMIN", status: "ACTIVE" },
      create: {
        email: adminEmail,
        passwordHash: hashPassword(adminPassword),
        firstName: "CampusKart",
        lastName: "Admin",
        role: "SUPER_ADMIN",
        status: "ACTIVE",
        emailVerifiedAt: new Date(),
        collegeId: college?.id ?? null,
      },
    });
    console.log(`Super admin ready: ${adminEmail}`);
  } else {
    console.log("Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD to create the first super admin.");
  }

  console.log(`Seeded ${COLLEGES.length} colleges, ${CATEGORIES.length} categories and ${SETTINGS.length} settings.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
