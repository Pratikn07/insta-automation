import { useState } from "react";
import { motion } from "framer-motion";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { signIn, type SignInError } from "@/lib/session";
import { toast } from "sonner";

const SIGN_IN_MESSAGES: Record<SignInError, string> = {
  // One message for a wrong email and a wrong password, so neither leaks which.
  invalid_credentials: "Wrong email or password.",
  too_many_attempts: "Too many tries. Wait 15 minutes, then try again.",
  unreachable: "Can't reach the Tiny Soho server. Check your connection and try again.",
  unexpected: "Sign-in failed. Try again in a minute.",
};

export function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email || !password) return;
    setSubmitting(true);
    const result = await signIn(email, password);
    setSubmitting(false);
    if (!result.ok) {
      toast.error(SIGN_IN_MESSAGES[result.error]);
      return;
    }
    // On success, useAuth hears the new session and swaps to the app.
  }

  return (
    <div className="flex min-h-full items-center justify-center px-6 py-16">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: "easeOut" }}
        className="w-full max-w-sm"
      >
        <div className="mb-8 flex flex-col items-center gap-3 text-center">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-brand-gradient shadow-lg">
            <Sparkles className="size-6 text-white" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Tiny Soho</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Sign in to manage your Instagram automations.
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <Input
            type="email"
            placeholder="you@email.com"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoFocus
            required
          />
          <Input
            type="password"
            placeholder="Password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <Button type="submit" variant="brand" size="lg" disabled={submitting}>
            {submitting ? "Signing in…" : "Sign in"}
          </Button>
        </form>
      </motion.div>
    </div>
  );
}
