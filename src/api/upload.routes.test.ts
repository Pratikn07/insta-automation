import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mediaUploadSignature } from "../lib/mediaUploadSignature.js";

const SECRET = "w".repeat(40);
const mockEnv: { GUIDE_COVER_MEDIA_BASE_URL?: string; GUIDE_COVER_MEDIA_WRITE_TOKEN?: string } = {};
vi.mock("../config/env.js", () => ({ env: mockEnv }));

const { uploadRouter } = await import("./upload.routes.js");

const UPLOAD_ID = "50000000-0000-4000-8000-000000000001";

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/upload", uploadRouter);
  return app;
}

beforeEach(() => {
  mockEnv.GUIDE_COVER_MEDIA_BASE_URL = "https://media.example.com/";
  mockEnv.GUIDE_COVER_MEDIA_WRITE_TOKEN = SECRET;
});

/**
 * One upload intent owns one object path. If the path were minted server-side per
 * call, a PUT whose outcome was unknown could only be resolved by uploading to a
 * second path — leaving the first object orphaned and unverifiable.
 */
describe("signed upload paths", () => {
  it("derives the path from the client's UUID and the validated extension", async () => {
    const response = await request(makeApp())
      .post("/api/upload/sign")
      .send({ id: UPLOAD_ID, kind: "image", filename: "photo.PNG" })
      .expect(200);

    expect(response.body.path).toBe(`image/${UPLOAD_ID}.png`);
    expect(response.body.publicUrl).toBe(
      `https://media.example.com/insta-resources/image/${UPLOAD_ID}.png`,
    );
  });

  it("returns the identical path when the same intent re-signs", async () => {
    const body = { id: UPLOAD_ID, kind: "image" as const, filename: "photo.png" };

    const first = await request(makeApp()).post("/api/upload/sign").send(body).expect(200);
    const second = await request(makeApp()).post("/api/upload/sign").send(body).expect(200);

    expect(second.body.path).toBe(first.body.path);
  });

  it("requires the client UUID", async () => {
    await request(makeApp())
      .post("/api/upload/sign")
      .send({ kind: "image", filename: "photo.png" })
      .expect(400);
  });

  it("rejects a header that disagrees with the body before signing", async () => {
    const response = await request(makeApp())
      .post("/api/upload/sign")
      .set("idempotency-key", "50000000-0000-4000-8000-000000000009")
      .send({ id: UPLOAD_ID, kind: "image", filename: "photo.png" })
      .expect(400);

    expect(response.body).toEqual({ error: "idempotency_key_mismatch" });
  });

  it("falls back to a safe extension rather than trusting the filename", async () => {
    const response = await request(makeApp())
      .post("/api/upload/sign")
      .send({ id: UPLOAD_ID, kind: "pdf", filename: "no-extension" })
      .expect(200);

    expect(response.body.path).toBe(`pdf/${UPLOAD_ID}.pdf`);
  });

  it("rejects a path-traversal attempt in the extension", async () => {
    const response = await request(makeApp())
      .post("/api/upload/sign")
      .send({ id: UPLOAD_ID, kind: "image", filename: "x.../../etc/passwd" })
      .expect(200);

    // The extension is validated against a charset, so nothing but the fallback
    // can reach the storage key.
    expect(response.body.path).toBe(`image/${UPLOAD_ID}.jpg`);
  });

  it("refuses to sign when the media Worker is not configured", async () => {
    delete mockEnv.GUIDE_COVER_MEDIA_WRITE_TOKEN;

    const response = await request(makeApp())
      .post("/api/upload/sign")
      .send({ id: UPLOAD_ID, kind: "image", filename: "photo.png" })
      .expect(503);

    expect(response.body.error).toBe("upload_not_configured");
  });
});

/**
 * The Worker recomputes this signature, so the link only works for this one key and
 * only until it expires. The write token itself never reaches the browser.
 */
describe("signed upload link", () => {
  it("signs the object key and expiry with the write token", async () => {
    const before = Math.floor(Date.now() / 1000);
    const response = await request(makeApp())
      .post("/api/upload/sign")
      .send({ id: UPLOAD_ID, kind: "pdf", filename: "guide.pdf" })
      .expect(200);

    const url = new URL(response.body.signedUrl);
    const key = url.pathname.slice(1);
    const exp = Number(url.searchParams.get("exp"));

    expect(key).toBe(`insta-resources/pdf/${UPLOAD_ID}.pdf`);
    expect(exp - before).toBeGreaterThanOrEqual(15 * 60);
    expect(exp - before).toBeLessThanOrEqual(15 * 60 + 2);
    expect(url.searchParams.get("sig")).toBe(mediaUploadSignature(SECRET, key, exp));
    expect(response.body.signedUrl).not.toContain(SECRET);
  });
});
