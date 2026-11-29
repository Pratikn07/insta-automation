import type { Request, Response, NextFunction, RequestHandler } from "express";
import { env } from "../config/env.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import {
  parseAdminAllowlist,
  prismaAdminAuthStore,
  resolveSession,
  type AdminAuthStore,
} from "../services/adminAuth.js";

declare module "express-serve-static-core" {
  interface Request {
    adminEmail?: string;
  }
}

export interface RequireAdminDeps {
  store: AdminAuthStore;
  allowlist: () => string[];
}

/**
 * Every /api route except sign-in runs behind this. The bearer token is a session
 * issued by POST /api/auth/login (see src/services/adminAuth.ts).
 */
export function createRequireAdmin({ store, allowlist }: RequireAdminDeps): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    const header = req.get("authorization");
    if (!header?.startsWith("Bearer ")) {
      return res.status(401).json({ error: "missing_bearer_token" });
    }
    const token = header.slice("Bearer ".length).trim();
    if (!token) return res.status(401).json({ error: "empty_token" });

    let email: string | null;
    try {
      email = await resolveSession(store, token);
    } catch (error) {
      return next(error);
    }
    if (!email) {
      logger.warn({ errorCode: "admin_token_rejected" }, "Admin session rejected");
      return res.status(401).json({ error: "invalid_token" });
    }

    // ADMIN_EMAIL is a comma-separated allowlist (one or more addresses), so the
    // tool can be shared — e.g. the content owner plus an admin for testing.
    const allowed = allowlist();
    if (allowed.length === 0) {
      logger.error("ADMIN_EMAIL not configured; refusing all admin access");
      return res.status(503).json({ error: "admin_not_configured" });
    }
    if (!allowed.includes(email)) {
      logger.warn({ email }, "Non-allowlisted email attempted admin access");
      return res.status(403).json({ error: "not_allowed" });
    }

    req.adminEmail = email;
    next();
  };
}

export const adminAuthStore = prismaAdminAuthStore(prisma);
export const adminAllowlist = () => parseAdminAllowlist(env.ADMIN_EMAIL);

export const requireAdmin = createRequireAdmin({ store: adminAuthStore, allowlist: adminAllowlist });
