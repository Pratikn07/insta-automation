import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";
import {
  hashSessionToken,
  LoginThrottle,
  parseAdminAllowlist,
  resolveSession,
  SESSION_TTL_MS,
  signIn,
  signOut,
  type AdminAuthStore,
  type AdminSessionRecord,
} from "./adminAuth.js";

const OWNER = "owner@example.com";
// Supabase stored `$2a$` hashes; the imported rows keep that exact format.
const OWNER_HASH = bcrypt.hashSync("correct horse", 4).replace(/^\$2b\$/, "$2a$");

function memoryStore(users: Record<string, string> = { [OWNER]: OWNER_HASH }) {
  const sessions = new Map<string, AdminSessionRecord>();
  const store: AdminAuthStore = {
    async findUser(email) {
      return users[email] ? { email, passwordHash: users[email] } : null;
    },
    async createSession({ email, tokenHash, expiresAt }) {
      sessions.set(tokenHash, { email, expiresAt, revokedAt: null });
    },
    async findSession(tokenHash) {
      return sessions.get(tokenHash) ?? null;
    },
    async revokeSession(tokenHash, at) {
      const session = sessions.get(tokenHash);
      if (session && !session.revokedAt) session.revokedAt = at;
    },
  };
  return { store, sessions };
}

describe("signIn", () => {
  it("accepts an imported Supabase $2a$ hash and issues a 30-day session", async () => {
    const { store, sessions } = memoryStore();
    const now = new Date("2026-11-29T00:00:00Z");

    const result = await signIn(store, {
      email: " Owner@Example.com ",
      password: "correct horse",
      allowlist: [OWNER],
      now,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.email).toBe(OWNER);
    expect(result.expiresAt.getTime() - now.getTime()).toBe(SESSION_TTL_MS);
    // Only the hash of the token is stored.
    expect(sessions.has(result.token)).toBe(false);
    expect(sessions.has(hashSessionToken(result.token))).toBe(true);
  });

  it("rejects a wrong password without creating a session", async () => {
    const { store, sessions } = memoryStore();
    const result = await signIn(store, { email: OWNER, password: "wrong", allowlist: [OWNER] });
    expect(result).toEqual({ ok: false });
    expect(sessions.size).toBe(0);
  });

  it("rejects an unknown email the same way", async () => {
    const { store } = memoryStore();
    const result = await signIn(store, {
      email: "stranger@example.com",
      password: "correct horse",
      allowlist: [OWNER, "stranger@example.com"],
    });
    expect(result).toEqual({ ok: false });
  });

  it("rejects an account that is no longer in ADMIN_EMAIL, even with the right password", async () => {
    const { store } = memoryStore();
    const result = await signIn(store, {
      email: OWNER,
      password: "correct horse",
      allowlist: ["someone-else@example.com"],
    });
    expect(result).toEqual({ ok: false });
  });
});

describe("resolveSession", () => {
  async function signedIn() {
    const memory = memoryStore();
    const result = await signIn(memory.store, {
      email: OWNER,
      password: "correct horse",
      allowlist: [OWNER],
      now: new Date("2026-11-29T00:00:00Z"),
    });
    if (!result.ok) throw new Error("sign-in failed");
    return { ...memory, token: result.token };
  }

  it("returns the email for a live session", async () => {
    const { store, token } = await signedIn();
    expect(await resolveSession(store, token, new Date("2026-12-01T00:00:00Z"))).toBe(OWNER);
  });

  it("refuses an expired session", async () => {
    const { store, token } = await signedIn();
    expect(await resolveSession(store, token, new Date("2026-12-29T00:00:01Z"))).toBeNull();
  });

  it("refuses a signed-out session", async () => {
    const { store, token } = await signedIn();
    await signOut(store, token, new Date("2026-11-30T00:00:00Z"));
    expect(await resolveSession(store, token, new Date("2026-11-30T00:00:01Z"))).toBeNull();
  });

  it("refuses a token it never issued", async () => {
    const { store } = await signedIn();
    expect(await resolveSession(store, "made-up")).toBeNull();
  });
});

describe("parseAdminAllowlist", () => {
  it("lowercases and trims a comma-separated list", () => {
    expect(parseAdminAllowlist(" A@x.com, b@Y.com ,")).toEqual(["a@x.com", "b@y.com"]);
    expect(parseAdminAllowlist(undefined)).toEqual([]);
  });
});

describe("LoginThrottle", () => {
  it("blocks after the limit and frees the client once the window passes", () => {
    const throttle = new LoginThrottle(3, 1000);
    for (const at of [0, 10, 20]) throttle.recordFailure("ip", at);
    expect(throttle.isBlocked("ip", 30)).toBe(true);
    expect(throttle.isBlocked("other-ip", 30)).toBe(false);
    expect(throttle.isBlocked("ip", 1001)).toBe(false);
  });

  it("forgets failures after a successful sign-in", () => {
    const throttle = new LoginThrottle(2, 1000);
    throttle.recordFailure("ip", 0);
    throttle.recordFailure("ip", 1);
    throttle.reset("ip");
    expect(throttle.isBlocked("ip", 2)).toBe(false);
  });
});
