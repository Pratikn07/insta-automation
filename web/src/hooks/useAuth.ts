import { useEffect, useState } from "react";
import { readSession, subscribeSession, type AdminSession } from "@/lib/session";

export function useAuth() {
  const [session, setSession] = useState<AdminSession | null>(() => readSession());

  useEffect(() => subscribeSession(setSession), []);

  // Reading the session is synchronous now, so there is never a loading phase.
  return { session, loading: false };
}

export { signOut } from "@/lib/session";
