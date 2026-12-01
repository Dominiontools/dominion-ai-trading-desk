"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Capacitor } from "@capacitor/core";
import { Browser } from "@capacitor/browser";
import { App as CapacitorApp } from "@capacitor/app";
import { cloudApiUrl, cloudBackendConfigured } from "./cloud-api";

type ConnectionStatus = {
  connected: boolean;
  broker?: string;
  environment?: string | null;
  access?: "view-only" | "trading" | "none" | null;
  demoAccountCount?: number;
  verifiedAt?: string | null;
};

type StatusResponse = ConnectionStatus;

const STATUS_PATH = "/api/ctrader/status";
const CONNECT_PATH = "/api/ctrader/oauth/start?mode=view-only";
const TRADING_CONNECT_PATH = "/api/ctrader/oauth/start?mode=trading";

export default function CTraderConnection() {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [status, setStatus] = useState<ConnectionStatus | null>(null);
  const [checking, setChecking] = useState(true);
  const [launchError, setLaunchError] = useState("");

  useEffect(() => {
    const findTarget = () =>
      document.querySelector<HTMLElement>(".top-actions") ||
      document.querySelector<HTMLElement>(".settings-page .topbar");
    const syncTarget = () => {
      const next = findTarget();
      setTarget((current) => current === next ? current : next);
    };
    syncTarget();
    // App navigation replaces the header node. Keep the portal attached to
    // the currently visible header rather than the detached Overview header.
    const observer = new MutationObserver(syncTarget);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        if (!cloudBackendConfigured()) throw new Error("Cloud backend URL is not configured in this app build.");
        const response = await fetch(cloudApiUrl(STATUS_PATH), {
          method: "GET",
          cache: "no-store",
          credentials: "omit"
        });
        if (!response.ok) throw new Error("cTrader status unavailable");
        const data = await response.json() as StatusResponse;
        if (active) setStatus(data);
      } catch {
        if (active) setStatus(null);
      } finally {
        if (active) setChecking(false);
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30000);
    const deepLink = CapacitorApp.addListener("appUrlOpen", () => { void refresh(); });
    return () => {
      active = false;
      window.clearInterval(timer);
      void deepLink.then((listener) => listener.remove());
    };
  }, []);

  const launchAuthorization = async (mode: "view-only" | "trading") => {
    setLaunchError("");
    if (!cloudBackendConfigured()) {
      setLaunchError("Cloud backend is not configured yet. Authorization is unavailable until the HTTPS Worker address is added to the app build.");
      return;
    }
    const path = mode === "trading" ? TRADING_CONNECT_PATH : CONNECT_PATH;
    const url = cloudApiUrl(path);
    try {
      if (Capacitor.isNativePlatform()) await Browser.open({ url, presentationStyle: "popover" });
      else window.location.assign(url);
    } catch {
      setLaunchError("Could not open cTrader authorization. Check the backend URL and try again.");
    }
  };

  if (!target) return null;

  const connected = status?.connected === true;
  const tradingConnected = connected && status?.access === "trading";
  const accountCount = status?.demoAccountCount ?? 0;
  const label = connected
    ? `CTRADER DEMO · ${tradingConnected ? "TRADING ACCESS" : "VIEW ONLY"} · ${accountCount} ACCOUNT${accountCount === 1 ? "" : "S"}`
    : checking ? "CHECKING CTRADER" : !cloudBackendConfigured() ? "CLOUD BACKEND NOT CONFIGURED" : "CTRADER NOT CONNECTED";

  return createPortal(
    <div className={`ctrader-connection ${connected ? "is-connected" : "is-pending"}`} role="status" aria-live="polite">
      <span className="ctrader-dot" />
      <span className="ctrader-label">{label}</span>
      <button type="button" className="ctrader-reconnect" onClick={() => void launchAuthorization("view-only")} disabled={!cloudBackendConfigured()}>
        {connected && !tradingConnected ? "View access" : "Connect"}
      </button>
      <button type="button" className="ctrader-reconnect" onClick={() => void launchAuthorization("trading")} disabled={!cloudBackendConfigured()} aria-label="Authorize cTrader demo trading permission">
        {tradingConnected ? "Reauthorize demo trading" : "Authorize demo trading"}
      </button>
      {launchError ? <span role="alert" className="ctrader-label">{launchError}</span> : null}
    </div>,
    target
  );
}
