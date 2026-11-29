/**
 * Create an admin console account or reset its password.
 *
 *   DATABASE_URL=... npx tsx scripts/set-admin-password.ts someone@example.com
 *
 * The password is typed at a hidden prompt, twice, and only its bcrypt hash is
 * stored. The email must also be in ADMIN_EMAIL on Railway, or sign-in is refused.
 */
import { createInterface } from "node:readline";
import { PrismaClient } from "@prisma/client";
import { hashPassword, normalizeEmail } from "../src/services/adminAuth.js";

function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const output = rl as unknown as { _writeToOutput: (s: string) => void };
    let prompted = false;
    output._writeToOutput = (s: string) => {
      if (!prompted) {
        process.stdout.write(s);
        prompted = true;
      }
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
  });
}

async function main() {
  const email = normalizeEmail(process.argv[2] ?? "");
  if (!email.includes("@")) {
    console.error("Usage: npx tsx scripts/set-admin-password.ts <email>");
    process.exit(1);
  }

  const password = await askHidden(`New password for ${email}: `);
  if (password.length < 10) {
    console.error("Use at least 10 characters.");
    process.exit(1);
  }
  if ((await askHidden("Type it again: ")) !== password) {
    console.error("The two entries do not match. Nothing changed.");
    process.exit(1);
  }

  const prisma = new PrismaClient();
  try {
    const passwordHash = await hashPassword(password);
    await prisma.adminUser.upsert({
      where: { email },
      create: { email, passwordHash },
      update: { passwordHash },
    });
    // A new password signs every existing browser out.
    const { count } = await prisma.adminSession.updateMany({
      where: { email, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    console.log(`Password set for ${email}. Signed out ${count} existing session(s).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
