import { z } from "zod";
import { env } from "../config/env.js";
import { signedMediaUploadUrl } from "../lib/mediaUploadSignature.js";
import { idempotencyKeyMismatch } from "./createReplay.js";
import { asyncRouter } from "./asyncRouter.js";

export const uploadRouter = asyncRouter();

const allowedKinds = ["image", "pdf"] as const;

/**
 * Guide media lives in R2 under `insta-resources/`, the same layout the files had in
 * the Supabase bucket of that name, and the Worker serves it publicly.
 */
const MEDIA_PREFIX = "insta-resources";

/**
 * `id` comes from the browser and names the upload intent.
 *
 * It used to be minted here, per call, which made an ambiguous PUT unresolvable:
 * asking for a fresh signature produced a *different* object path, so the client
 * could neither confirm nor overwrite whatever the first attempt may have stored.
 * With the client owning the id, one intent owns exactly one path, and the client
 * can settle the question with a HEAD on the public URL.
 */
const signSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(allowedKinds),
  filename: z.string().min(1).max(200),
});

uploadRouter.post("/sign", async (req, res) => {
  const parsed = signSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const { id, kind, filename } = parsed.data;

  if (idempotencyKeyMismatch(req.headers["idempotency-key"], id)) {
    return res.status(400).json({ error: "idempotency_key_mismatch" });
  }

  const baseUrl = env.GUIDE_COVER_MEDIA_BASE_URL;
  const secret = env.GUIDE_COVER_MEDIA_WRITE_TOKEN;
  if (!baseUrl || !secret) {
    return res.status(503).json({ error: "upload_not_configured" });
  }

  // The extension is derived, never trusted: only this charset can reach a
  // storage key, so a filename cannot smuggle a path segment into it.
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  const safeExt = /^[a-z0-9]{1,8}$/.test(ext) ? ext : kind === "pdf" ? "pdf" : "jpg";
  const path = `${kind}/${id}.${safeExt}`;

  const { signedUrl, publicUrl } = signedMediaUploadUrl({
    baseUrl,
    secret,
    key: `${MEDIA_PREFIX}/${path}`,
  });

  // `token` was Supabase's upload token; the signature now rides in `signedUrl`.
  res.json({ path, token: "", signedUrl, publicUrl });
});
