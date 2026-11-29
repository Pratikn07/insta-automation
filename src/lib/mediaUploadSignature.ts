import { createHmac } from "node:crypto";

/**
 * Signed upload links for the guide-media Worker (cloudflare/guide-cover-media).
 *
 * The browser PUTs a guide image or PDF straight to the Worker, so the bytes never
 * pass through this server. The link carries an expiry and an HMAC over the method,
 * object key and expiry, keyed with the same write token the server already uses for
 * guide covers. The Worker recomputes it; a link cannot be reused for another key or
 * after it expires. Keep the message format identical to the Worker's.
 */
export const UPLOAD_LINK_TTL_SECONDS = 15 * 60;

export function mediaUploadSignature(secret: string, key: string, expiresAtSeconds: number): string {
  return createHmac("sha256", secret).update(`PUT\n${key}\n${expiresAtSeconds}`).digest("hex");
}

export function signedMediaUploadUrl(input: {
  baseUrl: string;
  secret: string;
  key: string;
  nowMs?: number;
}): { signedUrl: string; publicUrl: string } {
  const base = input.baseUrl.replace(/\/+$/, "");
  const expiresAt = Math.floor((input.nowMs ?? Date.now()) / 1000) + UPLOAD_LINK_TTL_SECONDS;
  const signature = mediaUploadSignature(input.secret, input.key, expiresAt);
  const publicUrl = `${base}/${input.key}`;
  return { publicUrl, signedUrl: `${publicUrl}?exp=${expiresAt}&sig=${signature}` };
}
