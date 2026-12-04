import { useEffect, useState } from "preact/hooks";
import type { ClientSession, ClientSessionSnapshot } from "../state/session.js";

export interface AuthModalProps {
  open: boolean;
  session: ClientSession;
  snapshot: ClientSessionSnapshot;
  onClose: () => void;
}

export function AuthModal(props: AuthModalProps) {
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [devCodeHint, setDevCodeHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open) {
      setError(null);
      setBusy(false);
    }
  }, [props.open]);

  if (!props.open) return null;

  const { snapshot, session } = props;
  const redirectPath = typeof window !== "undefined" ? window.location.pathname : "/";

  const handleStartOtp = async (event: Event) => {
    event.preventDefault();
    if (!email.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await session.startEmailOtp(email);
      setDevCodeHint(res.dev_code ?? null);
      setStep("code");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send code");
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOtp = async (event: Event) => {
    event.preventDefault();
    if (!code.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await session.verifyEmailOtp(email, code);
      setStep("email");
      setCode("");
      setDevCodeHint(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification failed");
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    setBusy(true);
    setError(null);
    try {
      await session.logout();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign out failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="modal-backdrop modal-backdrop-center">
      <button
        type="button"
        class="modal-backdrop-dismiss"
        aria-label="Close account modal"
        onClick={props.onClose}
      />
      <section
        class="sheet-panel"
        role="dialog"
        aria-label="Account & Practice History"
        data-testid="auth-modal"
      >
        <div class="sheet-header">
          <h2 class="sheet-title">
            {snapshot.authenticated ? "Your Rehearsal History" : "Sign In (Optional)"}
          </h2>
          <button
            type="button"
            class="btn btn-ghost"
            aria-label="Close account modal"
            onClick={props.onClose}
          >
            ✕
          </button>
        </div>

        {snapshot.authenticated && snapshot.user ? (
          <>
            <div class="pulse-strip">
              <div class="pulse-eyebrow">Signed In · {snapshot.preferredPart}</div>
              <div class="pulse-text">
                {snapshot.user.display_name || snapshot.user.email || "Choir Member"}
              </div>
            </div>

            <div class="setting-group">
              <span class="setting-label">Private Practice Runs</span>
              {snapshot.historyRuns.length === 0 ? (
                <div class="empty-card">No synced runs yet. Complete a song to log one.</div>
              ) : (
                <div class="history-list" data-testid="private-history-list">
                  {snapshot.historyRuns.slice(0, 20).map((run) => (
                    <div key={`${run.id}-${run.completed_at}`} class="history-item">
                      <div>
                        <strong>{run.song_title || run.song_slug}</strong>
                        <div class="hint-text">
                          {run.part} · {new Date(run.completed_at).toLocaleDateString()}
                        </div>
                      </div>
                      <span class="best-badge">
                        {run.mic_enabled && run.accuracy_pct !== null
                          ? `${Math.round(run.accuracy_pct)}%`
                          : "Logged"}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {error && <div class="error-text">{error}</div>}
            <button type="button" class="btn" disabled={busy} onClick={handleLogout}>
              Sign Out
            </button>
          </>
        ) : (
          <>
            <p class="hint-text" style={{ margin: 0 }}>
              Sync your preferred part and personal bests across devices.{" "}
              {snapshot.anonRunsCount > 0
                ? `${snapshot.anonRunsCount} local run(s) on this device will merge automatically.`
                : "Anonymous local stats stay private to your browser until you sign in."}
            </p>

            <a class="btn" href={session.getGoogleAuthUrl(redirectPath)}>
              Continue with Google
            </a>

            <div
              class="setting-group"
              style={{ borderTop: "1px solid var(--border-warm)", paddingTop: "12px" }}
            >
              <span class="setting-label">Or sign in with 6-digit email code</span>
              {step === "email" ? (
                <form class="form-stack" onSubmit={handleStartOtp}>
                  <input
                    type="email"
                    class="text-input"
                    required
                    placeholder="singer@parish.org"
                    aria-label="Email address"
                    value={email}
                    onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
                  />
                  {error && <div class="error-text">{error}</div>}
                  <button type="submit" class="btn btn-primary" disabled={busy}>
                    {busy ? "Sending..." : "Send 6-digit code"}
                  </button>
                </form>
              ) : (
                <form class="form-stack" onSubmit={handleVerifyOtp}>
                  <div class="hint-text">
                    Enter the 6-digit code sent to <strong>{email}</strong>.
                  </div>
                  {devCodeHint && (
                    <div class="pulse-strip" data-testid="dev-otp-hint">
                      <span class="pulse-eyebrow">Local Dev OTP</span>
                      <span class="pulse-text">{devCodeHint}</span>
                    </div>
                  )}
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    required
                    class="text-input"
                    placeholder="6-digit code"
                    aria-label="6-digit verification code"
                    value={code}
                    onInput={(e) => setCode((e.target as HTMLInputElement).value)}
                  />
                  {error && <div class="error-text">{error}</div>}
                  <button type="submit" class="btn btn-primary" disabled={busy}>
                    {busy ? "Verifying..." : "Verify & Sign In"}
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost"
                    onClick={() => {
                      setStep("email");
                      setCode("");
                      setError(null);
                    }}
                  >
                    Use a different email
                  </button>
                </form>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
