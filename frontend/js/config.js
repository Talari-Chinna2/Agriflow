/**
 * Public runtime config fetched from backend (/api/config/public).
 * NEVER stores private keys or Firebase service-account credentials.
 */

let cachedConfig = null;

export function getApiBaseUrl() {
  // When served directly from Flask on :5000, use same-origin relative URL.
  // If opened from a separate static server (e.g. Live Server :5500), target Flask on :5000.
  const { protocol, hostname, port } = window.location;
  if (port === "5500" || port === "5501" || protocol === "file:") {
    return "http://127.0.0.1:5000";
  }
  return "";
}

export async function loadPublicConfig(force = false) {
  if (cachedConfig && !force) return cachedConfig;
  const resp = await fetch(`${getApiBaseUrl()}/api/config/public`, {
    headers: { Accept: "application/json" },
  });
  const payload = await resp.json();
  if (!resp.ok || !payload.success) {
    throw new Error(payload?.error?.message || "Failed to load MangoFlow configuration.");
  }
  cachedConfig = payload.data;
  return cachedConfig;
}
