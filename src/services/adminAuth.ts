/**
 * Admin console sign-in, checked by this server against its own database.
 *
 * Supabase Auth did this until the Supabase project was paused on 2026-11-26; after
 * that its login host no longer resolved and nobody could sign in. Passwords are
 * bcrypt hashes in `admin_users`. The two accounts were imported with their original
 * Supabase `$2a$` hashes, so the passwords people already use keep working.
 *
 * A signed-in browser holds a random bearer token. Only its SHA-256 is stored, so a
 * copy of `admin_sessions` cannot be replayed as a login. Every check also requires
 * the email to be in ADMIN_EMAIL, so removing an address there locks it out at once.
 */
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import type { PrismaClient } from "@prisma/client";

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const BCRYPT_COST = 12;

export interface AdminUserRecord {
  email: string;
  passwordHash: string;
}

export interface AdminSessionRecord {
  email: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

/** The storage the sign-in flow needs, so tests can run without a database. */
export interface AdminAuthStore {
  findUser(email: string): Promise<AdminUserRecord | null>;
  createSession(input: { email: string; tokenHash: string; expiresAt: Date }): Promise<void>;
  findSession(tokenHash: string): Promise<AdminSessionRecord | null>;
  revokeSession(tokenHash: string, at: Date): Promise<void>;
}

export function prismaAdminAuthStore(
  db: Pick<PrismaClient, "adminUser" | "adminSession">,
): AdminAuthStore {
  return {
    findUser: (email) =>
      db.adminUser.findUnique({ where: { email }, select: { email: true, passwordHash: true } }),
    createSession: async ({ email, tokenHash, expiresAt }) => {
      await db.adminSession.create({ data: { email, tokenHash, expiresAt } });
    },
    findSession: (tokenHash) =>
      db.adminSession.findUnique({
        where: { tokenHash },
        select: { email: true, expiresAt: true, revokedAt: true },
      }),
    revokeSession: async (tokenHash, at) => {
      await db.adminSession.updateMany({
        where: { tokenHash, revokedAt: null },
        data: { revokedAt: at },
      });
    },
  };
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** ADMIN_EMAIL is a comma-separated allowlist of one or more addresses. */
export function parseAdminAllowlist(raw: string | undefined): string[] {
  return (raw ?? "").split(",").map(normalizeEmail).filter(Boolean);
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

// Compared against when the email is unknown, so a wrong email costs the same bcrypt
// work as a wrong password and the response time does not reveal which it was.
let dummyHash: string | undefined;
function getDummyHash(): string {
  dummyHash ??= bcrypt.hashSync(randomBytes(16).toString("hex"), 10);
  return dummyHash;
}

export type SignInResult =
  | { ok: true; token: string; email: string; expiresAt: Date }
  | { ok: false };

export async function signIn(
  store: AdminAuthStore,
  input: { email: string; password: string; allowlist: readonly string[]; now?: Date },
): Promise<SignInResult> {
  const email = normalizeEmail(input.email);
  const user = input.allowlist.includes(email) ? await store.findUser(email) : null;
  const matches = await bcrypt.compare(input.password, user?.passwordHash ?? getDummyHash());
  if (!user || !matches) return { ok: false };

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date((input.now ?? new Date()).getTime() + SESSION_TTL_MS);
  await store.createSession({ email: user.email, tokenHash: hashSessionToken(token), expiresAt });
  return { ok: true, token, email: user.email, expiresAt };
}

/** The email a bearer token belongs to, or null if it is unknown, revoked or expired. */
export async function resolveSession(
  store: AdminAuthStore,
  token: string,
  now: Date = new Date(),
): Promise<string | null> {
  const session = await store.findSession(hashSessionToken(token));
  if (!session || session.revokedAt || session.expiresAt.getTime() <= now.getTime()) return null;
  return session.email;
}

export async function signOut(store: AdminAuthStore, token: string, now: Date = new Date()) {
  await store.revokeSession(hashSessionToken(token), now);
}

/**
 * Failed sign-ins per client, in memory.
 *
 * Ten wrong passwords in fifteen minutes blocks that client until the window ends.
 * Behind Railway's proxy every client may share one address, which makes this a
 * global limit; for a console with two users that is the safer failure.
 */
export class LoginThrottle {
  private readonly failures = new Map<string, number[]>();

  constructor(
    private readonly maxFailures = 10,
    private readonly windowMs = 15 * 60 * 1000,
  ) {}

  isBlocked(key: string, now = Date.now()): boolean {
    return this.recent(key, now).length >= this.maxFailures;
  }

  recordFailure(key: string, now = Date.now()) {
    this.failures.set(key, [...this.recent(key, now), now]);
  }

  reset(key: string) {
    this.failures.delete(key);
  }

  private recent(key: string, now: number): number[] {
    return (this.failures.get(key) ?? []).filter((at) => now - at < this.windowMs);
  }
}
