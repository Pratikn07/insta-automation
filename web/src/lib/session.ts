/**
 * The signed-in admin, kept in this browser.
 *
 * Sign-in used to go to Supabase Auth, which went away when the Supabase project was
 * paused on 2026-11-26. The API now checks the password itself (POST /api/auth/login)
 * and hands back a bearer token that lasts 30 days. There is no refresh: when the API
 * rejects the token, the session is cleared and the login screen comes back.
 */

const apiBase = import.meta.env.VITE_API_URL ?? "http://localhost:3000";
const STORAGE_KEY = "tinysoho.admin-session";

export interface AdminSession {
  token: string;
  email: string;
  expiresAt: string;
}

type Listener = (session: AdminSession | null) => void;
const listeners = new Set<Listener>();

function isSession(value: unknown): value is AdminSession {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.token === "string" && typeof v.email === "string" && typeof v.expiresAt === "string";
}

export function readSession(now: number = Date.now()): AdminSession | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
  } catch {
    return null;
  }
  if (!isSession(parsed)) return null;
  if (Date.parse(parsed.expiresAt) <= now) return null;
  return parsed;
}

function writeSession(session: AdminSession | null) {
  try {
    if (session) localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be unavailable (private mode, blocked site data). The session then
    // lasts until the tab closes, which is still a working sign-in.
  }
  for (const listener of listeners) listener(session);
}

export function subscribeSession(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export type SignInError = "invalid_credentials" | "too_many_attempts" | "unreachable" | "unexpected";

export async function signIn(
  email: string,
  password: string,
): Promise<{ ok: true } | { ok: false; error: SignInError }> {
  let res: Response;
  try {
    res = await fetch(`${apiBase}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
  } catch {
    return { ok: false, error: "unreachable" };
  }
  if (res.status === 401) return { ok: false, error: "invalid_credentials" };
  if (res.status === 429) return { ok: false, error: "too_many_attempts" };
  if (!res.ok) return { ok: false, error: "unexpected" };

  const body: unknown = await res.json().catch(() => null);
  if (!isSession(body)) return { ok: false, error: "unexpected" };
  writeSession({ token: body.token, email: body.email, expiresAt: body.expiresAt });
  return { ok: true };
}

export async function signOut() {
  const session = readSession();
  writeSession(null);
  if (!session) return;
  // Best effort: the local session is already gone, so a failed call only leaves a
  // server row that expires on its own.
  await fetch(`${apiBase}/api/auth/logout`, {
    method: "POST",
    headers: { authorization: `Bearer ${session.token}` },
  }).catch(() => undefined);
}

/**
 * What the API client needs. `refreshAccessToken` exists because the client retries
 * once after a 401; these tokens cannot be refreshed, so a 401 ends the session.
 */
export const authSession = {
  async getAccessToken(): Promise<string | undefined> {
    return readSession()?.token;
  },
  async refreshAccessToken(): Promise<string | undefined> {
    writeSession(null);
    return undefined;
  },
};
