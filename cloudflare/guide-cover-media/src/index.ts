interface Env {
  MEDIA: R2Bucket;
  GUIDE_COVER_WRITE_TOKEN: string;
}

// Anyone may read guide covers and the bot's guide media (insta-resources/, copied out of
// Supabase Storage when that project was paused). Guide covers are written by the API
// with the bearer token. Guide media is written by the admin console's browser through
// a short-lived signed link minted by the API (src/lib/mediaUploadSignature.ts), so the
// token itself never reaches the browser.
const READ_PREFIXES = ["guide-cover/", "insta-resources/"] as const;
const WRITE_PREFIXES = ["guide-cover/"] as const;
const CANARY_KEY = "canary/health.png";

const SIGNED_UPLOAD_KEY = /^insta-resources\/(image|pdf)\/[0-9a-f-]{36}\.[a-z0-9]{1,8}$/;
const MAX_LINK_LIFETIME_SECONDS = 60 * 60;
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

// Media is public and uploads are authorised by signature, not by cookie or origin,
// so any origin may read and send. The admin console needs this for its PUT and for
// the HEAD it uses to check whether an interrupted upload landed.
const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, PUT, OPTIONS",
  "access-control-allow-headers": "content-type, x-upsert",
  "access-control-max-age": "86400",
} as const;

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(CORS_HEADERS)) headers.set(name, value);
  return new Response(response.body, { status: response.status, headers });
}

function objectKey(request: Request, prefixes: readonly string[]): string | null {
  const key = new URL(request.url).pathname.replace(/^\/+/, "");
  return key === CANARY_KEY || prefixes.some((prefix) => key.startsWith(prefix)) ? key : null;
}

function publicHeaders(object: R2ObjectBody | R2Object): Headers {
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("cache-control", "public, max-age=31536000, immutable");
  return headers;
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function validUploadSignature(secret: string, key: string, url: URL): Promise<boolean> {
  const exp = Number(url.searchParams.get("exp"));
  const sig = url.searchParams.get("sig") ?? "";
  const now = Math.floor(Date.now() / 1000);
  if (!secret || !Number.isInteger(exp) || exp <= now || exp - now > MAX_LINK_LIFETIME_SECONDS) {
    return false;
  }
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expected = toHex(
    await crypto.subtle.sign("HMAC", hmacKey, new TextEncoder().encode(`PUT\n${key}\n${exp}`)),
  );
  return constantTimeEqual(expected, sig);
}

async function signedUpload(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const key = url.pathname.replace(/^\/+/, "");
  if (!SIGNED_UPLOAD_KEY.test(key)) return new Response("Not found", { status: 404 });
  if (!(await validUploadSignature(env.GUIDE_COVER_WRITE_TOKEN, key, url))) {
    return new Response("Unauthorized", { status: 401 });
  }

  const contentType = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const kind = key.split("/")[1];
  const typeAllowed = kind === "pdf" ? contentType === "application/pdf" : IMAGE_TYPES.has(contentType);
  if (!typeAllowed) return new Response("Unsupported media type", { status: 415 });

  const length = Number(request.headers.get("content-length") ?? "0");
  if (!request.body || length > MAX_UPLOAD_BYTES) {
    return new Response("Body missing or too large", { status: 413 });
  }

  await env.MEDIA.put(key, request.body, {
    httpMetadata: { contentType, cacheControl: "public, max-age=31536000, immutable" },
  });
  return new Response(null, { status: 200 });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });

    const isRead = request.method === "GET" || request.method === "HEAD";

    if (request.method === "PUT" && new URL(request.url).searchParams.has("sig")) {
      return withCors(await signedUpload(request, env));
    }

    const key = objectKey(request, isRead ? READ_PREFIXES : WRITE_PREFIXES);
    if (!key) return withCors(new Response("Not found", { status: 404 }));

    if (isRead) {
      const object = request.method === "HEAD" ? await env.MEDIA.head(key) : await env.MEDIA.get(key);
      if (!object) return withCors(new Response("Not found", { status: 404 }));
      const headers = publicHeaders(object);
      if (request.method === "HEAD") headers.set("content-length", String(object.size));
      return withCors(
        new Response(request.method === "HEAD" ? null : (object as R2ObjectBody).body, {
          status: 200,
          headers,
        }),
      );
    }

    if (request.method === "PUT") {
      const expected = `Bearer ${env.GUIDE_COVER_WRITE_TOKEN}`;
      if (!env.GUIDE_COVER_WRITE_TOKEN || request.headers.get("authorization") !== expected) {
        return new Response("Unauthorized", { status: 401 });
      }
      if (request.headers.get("content-type") !== "image/png") {
        return new Response("PNG required", { status: 415 });
      }
      if (request.headers.get("if-none-match") === "*" && (await env.MEDIA.head(key))) {
        return new Response("Already exists", { status: 409 });
      }
      await env.MEDIA.put(key, request.body, {
        httpMetadata: {
          contentType: "image/png",
          cacheControl: "public, max-age=31536000, immutable",
        },
      });
      return new Response(null, { status: 201 });
    }

    if (request.method === "DELETE") {
      const expected = `Bearer ${env.GUIDE_COVER_WRITE_TOKEN}`;
      if (!env.GUIDE_COVER_WRITE_TOKEN || request.headers.get("authorization") !== expected) {
        return new Response("Unauthorized", { status: 401 });
      }
      await env.MEDIA.delete(key);
      return new Response(null, { status: 204 });
    }

    return new Response("Method not allowed", {
      status: 405,
      headers: { allow: "GET, HEAD, PUT, DELETE, OPTIONS" },
    });
  },
};
