import { z } from "zod";
import { asyncRouter } from "./asyncRouter.js";
import {
  LoginThrottle,
  signIn,
  signOut,
  type AdminAuthStore,
} from "../services/adminAuth.js";
import { logger } from "../lib/logger.js";

const loginSchema = z.object({
  email: z.string().min(3).max(320),
  // bcrypt reads at most 72 bytes; the cap only stops a huge body costing a hash.
  password: z.string().min(1).max(200),
});

export interface AdminAuthRouterDeps {
  store: AdminAuthStore;
  allowlist: () => string[];
  throttle?: LoginThrottle;
}

/**
 * Sign-in and sign-out. Mounted on the API router *before* `requireAdmin`, since
 * nobody has a session yet when they sign in.
 */
export function createAdminAuthRouter({ store, allowlist, throttle = new LoginThrottle() }: AdminAuthRouterDeps) {
  const router = asyncRouter();

  router.post("/login", async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid_request" });

    const allowed = allowlist();
    if (allowed.length === 0) {
      logger.error("ADMIN_EMAIL not configured; refusing all admin sign-in");
      return res.status(503).json({ error: "admin_not_configured" });
    }

    const clientKey = req.ip ?? "unknown";
    if (throttle.isBlocked(clientKey)) {
      return res.status(429).json({ error: "too_many_attempts" });
    }

    const result = await signIn(store, { ...parsed.data, allowlist: allowed });
    if (!result.ok) {
      throttle.recordFailure(clientKey);
      logger.warn({ errorCode: "admin_sign_in_rejected" }, "Admin sign-in rejected");
      return res.status(401).json({ error: "invalid_credentials" });
    }

    throttle.reset(clientKey);
    logger.info({ email: result.email }, "Admin signed in");
    res.json({ token: result.token, email: result.email, expiresAt: result.expiresAt.toISOString() });
  });

  router.post("/logout", async (req, res) => {
    const header = req.get("authorization");
    const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
    if (token) await signOut(store, token);
    res.sendStatus(204);
  });

  return router;
}
