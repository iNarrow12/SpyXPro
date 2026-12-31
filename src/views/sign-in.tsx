'use client'

import { useEffect, useState } from "react";
import { sendPasswordResetEmail } from "firebase/auth";
import { GLogo } from "@/ui/brand";
import { useRouter } from "@/lib/router";
import { getFirebaseAuth } from "@/lib/firebase";
import {
  describeAuthError,
  signInWithEmail,
  signInWithGoogle,
  signUpWithEmail,
} from "@/features/auth/auth";

export function SignInView() {
  const router = useRouter();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"email" | "google" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.title = "Sign in — SpyXPro";
  }, []);

  /** Lenient: works for emails (nuwan@gmail.com → Nuwan), usernames
   *  (iNarrow stays iNarrow — mixed-case words are kept as typed),
   *  and empty input (Guest). */
  function nameFromEmail(value: string): string {
    const raw = value.split("@")[0].replace(/[._+-]+/g, " ").trim();
    if (!raw) return "Guest";
    return raw
      .split(" ")
      .filter(Boolean)
      .map((w) => (w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1) : w))
      .join(" ");
  }

  async function run(kind: "email" | "google", action: () => Promise<unknown>) {
    setBusy(kind);
    setError(null);
    try {
      await action();
      router.push("/home");
    } catch (err) {
      setError(describeAuthError(err));
    } finally {
      setBusy(null);
    }
  }

  function submitEmail() {
    if (busy) return;
    const mail = email.trim();
    if (!mail) {
      setError("Enter your email address.");
      return;
    }
    if (!password) {
      setError("Type your password.");
      return;
    }
    const auth = getFirebaseAuth();
    if (mode === "signup") {
      if (password.length < 6) {
        setError("Password must be at least 6 characters.");
        return;
      }
      void run("email", () => signUpWithEmail(auth, mail, password, nameFromEmail(mail)));
    } else {
      void run("email", () => signInWithEmail(auth, mail, password));
    }
  }

  async function resetPassword() {
    const mail = email.trim();
    if (!mail) {
      setError("Type your email address first, then use Forgot password?.");
      return;
    }
    try {
      await sendPasswordResetEmail(getFirebaseAuth(), mail);
      setError(null);
      setError("Password reset email sent. Check your inbox.");
    } catch (err) {
      setError(describeAuthError(err));
    }
  }

  return (
    <div className="min-h-screen flex flex-col ambient" style={{ background: "var(--bg)" }}>
      <main className="flex-1 grid place-items-center px-4 py-10">
        <div
          className="w-full max-w-[448px] flex flex-col gap-7 animate-[fadeInUp_0.4s_var(--ease)_both]"
        >
          {/* brand + heading — Google account layout */}
          <div className="flex flex-col items-center gap-3.5 text-center">
            <h1 className="[font-family:var(--font-display)] text-[36px] font-normal leading-[1.05]">
              {mode === "signin" ? "Sign in" : "Create an account"}
            </h1>
            <p className="text-[14.5px]" style={{ color: "var(--text-3)" }}>
              {mode === "signin" ? "to continue to your meetings" : "to start and join meetings"}
            </p>
          </div>

          {/* Google sign-in */}
          <div className="flex flex-col gap-4">
            <button
              type="button"
              className="btn btn-outlined btn-cta w-full"
              onClick={() => void run("google", () => signInWithGoogle(getFirebaseAuth()))}
              disabled={busy !== null}
            >
              {busy === "google" ? (
                <span
                  className="w-[18px] h-[18px] rounded-full border-2 animate-spin"
                  style={{
                    borderColor: "var(--surface-3)",
                    borderTopColor: "var(--blue-fill)",
                  }}
                />
              ) : (
                <GLogo size={18} />
              )}
              Continue with Google
            </button>
            <div className="flex items-center gap-3" aria-hidden="true">
              <span className="h-px flex-1" style={{ background: "var(--border)" }} />
              <span className="text-[12px] font-medium" style={{ color: "var(--text-3)" }}>
                or use email
              </span>
              <span className="h-px flex-1" style={{ background: "var(--border)" }} />
            </div>
          </div>

          {/* email + password — Google account fields */}
          <form
            className="flex flex-col gap-5"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              submitEmail();
            }}
          >
            <div className="gfield">
              <input
                id="si-email"
                type="text"
                inputMode="email"
                autoComplete="username"
                placeholder=" "
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (error) setError(null);
                }}
              />
              <label htmlFor="si-email">Email</label>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="gfield">
                <input
                  id="si-password"
                  type="password"
                  autoComplete={mode === "signup" ? "new-password" : "current-password"}
                  placeholder=" "
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error) setError(null);
                  }}
                />
                <label htmlFor="si-password">Password</label>
              </div>
              <span className="text-[12px] px-1" style={{ color: "var(--text-3)" }}>
                {mode === "signup"
                  ? "At least 6 characters."
                  : "Use your Firebase account password."}
              </span>
            </div>

            <button
              type="button"
              className="text-btn self-start"
              style={{ paddingLeft: 4, paddingRight: 4 }}
              onClick={() => void resetPassword()}
            >
              Forgot password?
            </button>

            {error && (
              <p className="text-[13px] px-1" role="alert" style={{ color: "var(--red)" }}>
                {error}
              </p>
            )}

            <div className="flex items-center justify-between gap-3 -mt-1">
              <button
                type="button"
                className="text-btn"
                onClick={() => {
                  setMode(mode === "signin" ? "signup" : "signin");
                  setError(null);
                }}
              >
                {mode === "signin" ? "Create account" : "Back to sign in"}
              </button>
              <button type="submit" className="btn btn-fill btn-cta px-8" disabled={busy !== null}>
                {busy === "email" ? (
                  <span className="w-[18px] h-[18px] rounded-full border-2 border-white/40 border-t-white animate-spin" />
                ) : mode === "signup" ? (
                  "Create account"
                ) : (
                  "Sign in"
                )}
              </button>
            </div>
          </form>

          <p className="text-[13px] leading-relaxed text-center" style={{ color: "var(--text-3)" }}>
            Sign in with your account to create or join meeting rooms.
          </p>
        </div>
      </main>

      {/* Google-style footer */}
      <footer className="gfooter">
        <span className="inline-flex items-center gap-1.5">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <circle cx="12" cy="12" r="10" />
            <path d="M2 12h20M12 2a15.3 15.3 0 0 1 0 20 15.3 15.3 0 0 1 0-20" />
          </svg>
          English (United States)
        </span>
        <span className="gfooter-links">
          <button type="button" className="text-btn" style={{ padding: "4px 8px", fontSize: 12.5 }}>
            Help
          </button>
          <button type="button" className="text-btn" style={{ padding: "4px 8px", fontSize: 12.5 }}>
            Privacy
          </button>
          <button type="button" className="text-btn" style={{ padding: "4px 8px", fontSize: 12.5 }}>
            Terms
          </button>
        </span>
      </footer>
    </div>
  );
}
