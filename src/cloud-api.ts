const configuredBase = typeof process !== "undefined"
  ? process.env.NEXT_PUBLIC_CLOUD_BACKEND_URL || ""
  : "";

/** Resolve API routes against the separately deployed HTTPS Cloudflare backend. */
export function cloudBackendConfigured(): boolean {
  if (!configuredBase.trim()) return false;
  try {
    const url = new URL(configuredBase);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

export function cloudApiUrl(path: string): string {
  if (!cloudBackendConfigured()) throw new Error("Cloud backend URL is not configured.");
  if (!path.startsWith("/") || path.startsWith("//")) throw new Error("Cloud API paths must be absolute paths.");
  return new URL(path, configuredBase.endsWith("/") ? configuredBase : configuredBase + "/").toString();
}
