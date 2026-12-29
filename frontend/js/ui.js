/**
 * Shared UI helpers: toasts, loading states, simulated-data banner, escaping.
 */

import { t } from "./i18n.js";

export function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function showToast(message, type = "info", durationMs = 3600) {
  let container = document.getElementById("toast-container");
  if (!container) {
    container = document.createElement("div");
    container.id = "toast-container";
    container.className = "toast-container";
    container.setAttribute("aria-live", "polite");
    document.body.appendChild(container);
  }
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, durationMs);
}

export function setButtonLoading(btn, isLoading, loadingText = "Please wait...") {
  if (!btn) return;
  if (isLoading) {
    btn.dataset.originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>${escapeHtml(loadingText)}</span>`;
  } else {
    btn.disabled = false;
    if (btn.dataset.originalHtml) {
      btn.innerHTML = btn.dataset.originalHtml;
    }
  }
}

export function showAlert(container, message, type = "error") {
  if (!container) return;
  if (!message) {
    container.classList.add("hidden");
    container.textContent = "";
    return;
  }
  container.className = `alert alert-${type}`;
  container.textContent = message;
  container.classList.remove("hidden");
}

export function renderSimulatedBanner(isSimulated) {
  let banner = document.getElementById("sim-banner");
  if (!isSimulated) {
    if (banner) banner.classList.add("hidden");
    return;
  }
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "sim-banner";
    banner.className = "sim-banner";
    document.body.prepend(banner);
  }
  banner.innerHTML = `
    <span class="sim-pill">Simulated Demo Data</span>
    <span data-i18n="sim_banner_text">${escapeHtml(t("sim_banner_text"))}</span>
  `;
  banner.classList.remove("hidden");
}

export function formatRoleLabel(role) {
  const map = {
    farmer: "Farmer",
    facility_operator: "Facility Owner / Operator",
    facility_owner: "Facility Owner / Operator",
    transporter: "Transport Provider",
    transport_provider: "Transport Provider",
    driver: "Driver",
    admin: "Administrator",
  };
  return map[role] || role || "User";
}

export function formatDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function verificationBadgeHtml(status) {
  if (status === "verified" || status === true) {
    return `<span class="badge badge-green">✓ Verified</span>`;
  }
  if (status === "rejected") {
    return `<span class="badge badge-red">✕ Rejected</span>`;
  }
  return `<span class="badge badge-mango">⏳ Pending Verification</span>`;
}
