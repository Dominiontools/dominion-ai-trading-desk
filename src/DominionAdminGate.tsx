"use client";

import { useEffect, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { cloudApiUrl, cloudBackendConfigured } from "./cloud-api";

type SessionState = "checking" | "signed-out" | "signed-in" | "unconfigured" | "unavailable";

export default function DominionAdminGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>("checking");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const checkSession = async () => {
    if (!cloudBackendConfigured()) { setState("unavailable"); return; }
    try {
      const response = await fetch(cloudApiUrl("/api/admin/session"), {
        method: "GET", cache: "no-store", credentials: "include",
        headers: { Accept: "application/json" }
      });
      const result = await response.json();
      if (response.ok && result.authenticated === true) setState("signed-in");
      else if (result.error === "ADMIN_AUTH_NOT_CONFIGURED") setState("unconfigured");
      else setState("signed-out");
    } catch { setState("unavailable"); }
  };

  useEffect(() => { void checkSession(); }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch(cloudApiUrl("/api/admin/login"), {
        method: "POST", credentials: "include",
        headers: { "content-type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ password })
      });
      const result = await response.json();
      if (!response.ok || result.authenticated !== true) {
        setError(result.error === "LOGIN_RATE_LIMITED"
          ? "Too many attempts. Wait 15 minutes before trying again."
          : result.error === "ADMIN_AUTH_NOT_CONFIGURED"
            ? "Administrator login has not been configured on the server yet."
            : result.error === "INVALID_CREDENTIALS" ? "The password is not correct." : "Login could not be completed.");
        return;
      }
      setPassword("");
      setState("signed-in");
    } catch { setError("Could not reach the secure login service. Check your connection and try again."); }
    finally { setBusy(false); }
  };

  const logout = async () => {
    setBusy(true);
    try {
      await fetch(cloudApiUrl("/api/admin/logout"), { method: "POST", credentials: "include" });
    } finally {
      setState("signed-out");
      setBusy(false);
    }
  };

  if (state === "checking") return <main className="shell"><section className="content"><p>Checking secure administrator session…</p></section></main>;
  if (state === "signed-in") return <><div style={{display:"flex",justifyContent:"flex-end",gap:12,alignItems:"center",padding:"10px 16px",fontSize:12}}><span>DOMINION ADMIN SESSION · SECURE</span><button type="button" onClick={() => void logout()} disabled={busy} style={{padding:"8px 12px",borderRadius:8,border:"1px solid #475569",background:"transparent",color:"inherit"}}>Sign out</button></div>{children}</>;
  return <main className="shell"><section className="content" style={{maxWidth:480,margin:"10vh auto",padding:24}}>
    <div className="eyebrow">DOMINION AI TRADING DESK</div>
    <h1 style={{marginTop:8}}>Administrator sign in</h1>
    <p style={{opacity:.8,lineHeight:1.6}}>This private dashboard is restricted to the Dominion administrator. Your session is encrypted, expires after 8 hours, and is protected by server-side login limits.</p>
    {state === "unconfigured" ? <div role="alert" className="notice"><strong>Login setup is not finished.</strong><span>The server still needs the Dominion administrator password and session secret configured as private Cloudflare Worker secrets.</span></div> : null}
    {state === "unavailable" ? <div role="alert" className="notice"><strong>Secure login is unavailable.</strong><span>Check the HTTPS cloud backend address and connection.</span></div> : null}
    <form onSubmit={submit} style={{display:"grid",gap:12,marginTop:20}}>
      <label htmlFor="dominion-admin-password">Administrator password</label>
      <input id="dominion-admin-password" type="password" autoComplete="current-password" minLength={16} maxLength={256} required value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your private admin password" style={{padding:14,borderRadius:8,border:"1px solid #64748b",background:"transparent",color:"inherit"}} />
      {error ? <p role="alert" style={{color:"#f87171"}}>{error}</p> : null}
      <button type="submit" disabled={busy || state === "unconfigured" || state === "unavailable"} style={{padding:14,borderRadius:8,border:0,fontWeight:700}}>{busy ? "Checking…" : "Sign in securely"}</button>
    </form>
    <p style={{fontSize:12,opacity:.65,marginTop:18}}>Trading remains demo-only. Live trading is locked.</p>
  </section></main>;
}
