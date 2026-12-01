import { Capacitor } from "@capacitor/core";

const configuredBase = (typeof process !== "undefined"
  ? process.env.NEXT_PUBLIC_CLOUD_BACKEND_URL || ""
  : "") || "https://dominion-ai-trading-desk-api.ojuoluwamathew2022.workers.dev";

function validHttpsBase(): boolean {
  if (!configuredBase.trim()) return false;
  try {
    const url = new URL(configuredBase);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

/** Native builds require an explicit HTTPS Worker URL; hosted web uses same-origin routes. */
export function cloudBackendConfigured(): boolean {
  return validHttpsBase() || (!Capacitor.isNativePlatform() && typeof window !== "undefined");
}

export function cloudApiUrl(path: string): string {
  if (!path.startsWith("/") || path.startsWith("//")) throw new Error("Cloud API paths must be absolute paths.");
  if (validHttpsBase()) {
    return new URL(path, configuredBase.endsWith("/") ? configuredBase : configuredBase + "/").toString();
  }
  if (!Capacitor.isNativePlatform() && typeof window !== "undefined") {
    return new URL(path, window.location.origin).toString();
  }
  throw new Error("Cloud backend URL is not configured.");
}
