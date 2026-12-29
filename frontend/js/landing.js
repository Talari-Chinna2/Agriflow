import { loadPublicConfig } from "./config.js";
import { getCachedUser } from "./auth.js";
import { initLanguageToggle } from "./i18n.js";
import { renderSimulatedBanner, formatRoleLabel } from "./ui.js";

const ROLE_URLS = {
  farmer: "/dashboards/farmer.html",
  facility_operator: "/dashboards/facility.html",
  transporter: "/dashboards/transporter.html",
  driver: "/dashboards/transporter.html",
  admin: "/dashboards/admin.html",
};

async function initLanding() {
  initLanguageToggle();

  const statusBadge = document.getElementById("system-status-badge");
  try {
    const cfg = await loadPublicConfig();
    renderSimulatedBanner(cfg.is_simulated);
    if (statusBadge) {
      statusBadge.className = cfg.is_simulated ? "badge badge-mango" : "badge badge-green";
      statusBadge.textContent = cfg.is_simulated
        ? "All 6 Phases Live · Demo Mode"
        : "All 6 Phases Live · MongoDB Connected";
    }
  } catch (err) {
    if (statusBadge) {
      statusBadge.className = "badge badge-red";
      statusBadge.textContent = "Backend Offline";
    }
  }

  // Show shortcut to dashboard if user already signed in
  const cachedUser = getCachedUser();
  if (cachedUser && ROLE_URLS[cachedUser.role]) {
    const cta = document.getElementById("nav-dashboard-shortcut");
    if (cta) {
      cta.href = ROLE_URLS[cachedUser.role];
      cta.textContent = `Open ${formatRoleLabel(cachedUser.role)} Dashboard`;
      cta.classList.remove("hidden");
    }
  }
}

initLanding();
