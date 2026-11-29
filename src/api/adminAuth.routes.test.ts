import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { LoginThrottle, type AdminAuthStore, type AdminSessionRecord } from "../services/adminAuth.js";

vi.mock("../config/env.js", () => ({ env: {} }));
vi.mock("../lib/prisma.js", () => ({ prisma: {} }));
vi.mock("../lib/logger.js", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

const { createAdminAuthRouter } = await import("./adminAuth.routes.js");
const { createRequireAdmin } = await import("./auth.js");

const OWNER = "owner@example.com";
const OWNER_HASH = bcrypt.hashSync("correct horse", 4);

function memoryStore(): { store: AdminAuthStore } {
  const sessions = new Map<string, AdminSessionRecord>();
  return {
    store: {
      findUser: async (email) => (email === OWNER ? { email, passwordHash: OWNER_HASH } : null),
      createSession: async ({ email, tokenHash, expiresAt }) => {
        sessions.set(tokenHash, { email, expiresAt, revokedAt: null });
      },
      findSession: async (tokenHash) => sessions.get(tokenHash) ?? null,
      revokeSession: async (tokenHash, at) => {
        const session = sessions.get(tokenHash);
        if (session) session.revokedAt = at;
      },
    },
  };
}

function makeApp(allowlist: string[] = [OWNER], throttle = new LoginThrottle()) {
  const { store } = memoryStore();
  const app = express();
  app.use(express.json());
  app.use("/api/auth", createAdminAuthRouter({ store, allowlist: () => allowlist, throttle }));
  app.use("/api", createRequireAdmin({ store, allowlist: () => allowlist }));
  app.get("/api/me", (req, res) => res.json({ email: req.adminEmail }));
  return app;
}

describe("POST /api/auth/login", () => {
  it("returns a session token that opens the rest of the API", async () => {
    const app = makeApp();
    const login = await request(app)
      .post("/api/auth/login")
      .send({ email: OWNER, password: "correct horse" })
      .expect(200);

    expect(login.body.email).toBe(OWNER);
    expect(typeof login.body.token).toBe("string");
    expect(Date.parse(login.body.expiresAt)).toBeGreaterThan(Date.now());

    await request(app)
      .get("/api/me")
      .set("authorization", `Bearer ${login.body.token}`)
      .expect(200, { email: OWNER });
  });

  it("answers a wrong password with one generic 401", async () => {
    const response = await request(makeApp())
      .post("/api/auth/login")
      .send({ email: OWNER, password: "nope" })
      .expect(401);
    expect(response.body).toEqual({ error: "invalid_credentials" });
  });

  it("rejects a malformed body", async () => {
    await request(makeApp()).post("/api/auth/login").send({ email: OWNER }).expect(400);
  });

  it("refuses all sign-in when ADMIN_EMAIL is empty", async () => {
    await request(makeApp([]))
      .post("/api/auth/login")
      .send({ email: OWNER, password: "correct horse" })
      .expect(503, { error: "admin_not_configured" });
  });

  it("blocks a client after repeated wrong passwords, even if the next one is right", async () => {
    const app = makeApp([OWNER], new LoginThrottle(2, 60_000));
    for (let i = 0; i < 2; i += 1) {
      await request(app).post("/api/auth/login").send({ email: OWNER, password: "nope" }).expect(401);
    }
    await request(app)
      .post("/api/auth/login")
      .send({ email: OWNER, password: "correct horse" })
      .expect(429, { error: "too_many_attempts" });
  });
});

describe("requireAdmin", () => {
  it("rejects a missing or unknown token", async () => {
    const app = makeApp();
    await request(app).get("/api/me").expect(401, { error: "missing_bearer_token" });
    await request(app)
      .get("/api/me")
      .set("authorization", "Bearer not-a-session")
      .expect(401, { error: "invalid_token" });
  });

  it("stops honouring a token after sign-out", async () => {
    const app = makeApp();
    const { body } = await request(app)
      .post("/api/auth/login")
      .send({ email: OWNER, password: "correct horse" })
      .expect(200);

    await request(app).post("/api/auth/logout").set("authorization", `Bearer ${body.token}`).expect(204);
    await request(app)
      .get("/api/me")
      .set("authorization", `Bearer ${body.token}`)
      .expect(401, { error: "invalid_token" });
  });

  it("locks out a live session once its email leaves ADMIN_EMAIL", async () => {
    const allowlist = [OWNER];
    const app = makeApp(allowlist);
    const { body } = await request(app)
      .post("/api/auth/login")
      .send({ email: OWNER, password: "correct horse" })
      .expect(200);

    allowlist.splice(0, 1, "someone-else@example.com");
    await request(app)
      .get("/api/me")
      .set("authorization", `Bearer ${body.token}`)
      .expect(403, { error: "not_allowed" });
  });
});
