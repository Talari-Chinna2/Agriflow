/**
 * Shared Dashboard Controller for all 4 role dashboards.
 * Enforces authentication + role isolation against the Flask backend API.
 */

import { apiRequest, setStoredToken } from "./api.js";
import { fetchCurrentSession, signOutUser, setCachedUser } from "./auth.js";
import { loadPublicConfig } from "./config.js";
import { initLanguageToggle, setLanguage, getLanguage } from "./i18n.js";
import { initFarmerPhase2 } from "./phase2_farmer.js";
import { initFacilityPhase2 } from "./phase2_facility.js";
import { initAdminPhase2 } from "./phase2_admin.js";
import { initFarmerFull } from "./full_farmer.js";
import { initFacilityFull } from "./full_facility.js";
import { initTransporterFull } from "./full_transporter.js";
import { initAdminFull } from "./full_admin.js";
import { initNotificationsWidget } from "./notifications_ui.js";
import {
  escapeHtml,
  formatDateTime,
  formatRoleLabel,
  renderSimulatedBanner,
  setButtonLoading,
  showAlert,
  showToast,
  verificationBadgeHtml,
} from "./ui.js";

const ROLE_URLS = {
  farmer: "/dashboards/farmer.html",
  facility_operator: "/dashboards/facility.html",
  transporter: "/dashboards/transporter.html",
  driver: "/dashboards/transporter.html",
  admin: "/dashboards/admin.html",
};

function renderKpis(cards) {
  const container = document.getElementById("kpi-grid");
  if (!container) return;
  container.innerHTML = cards
    .map(
      (c) => `
      <div class="kpi-card">
        <div class="kpi-label">${escapeHtml(c.label)}</div>
        <div class="kpi-value">${escapeHtml(c.value)}</div>
        <div class="kpi-hint">${escapeHtml(c.hint || "")}</div>
      </div>`
    )
    .join("");
}

function renderAuditTable(logs) {
  const body = document.getElementById("audit-log-body");
  if (!body) return;
  if (!logs || !logs.length) {
    body.innerHTML = `<tr><td colspan="4" style="color:var(--slate-500);">No activity recorded yet.</td></tr>`;
    return;
  }
  body.innerHTML = logs
    .map(
      (item) => `
      <tr>
        <td><span class="badge badge-slate">${escapeHtml(item.action)}</span></td>
        <td>${escapeHtml(item.details)}</td>
        <td>${escapeHtml(formatRoleLabel(item.actor_role))}</td>
        <td style="white-space:nowrap;color:var(--slate-500);">${escapeHtml(formatDateTime(item.created_at))}</td>
      </tr>`
    )
    .join("");
}

function renderRoadmap(items) {
  const list = document.getElementById("phase-roadmap-list");
  if (!list || !items) return;
  list.innerHTML = items
    .map((step) => {
      const cls = step.status === "completed" ? "done" : step.status === "next" ? "next" : "";
      const badge =
        step.status === "completed"
          ? `<span class="badge badge-green">✓ Done</span>`
          : step.status === "next"
          ? `<span class="badge badge-mango">Next</span>`
          : `<span class="badge badge-slate">Planned</span>`;
      return `
        <div class="roadmap-item ${cls}">
          <span><strong>Phase ${escapeHtml(step.phase)}:</strong> ${escapeHtml(step.title)}</span>
          ${badge}
        </div>`;
    })
    .join("");
}

function bindSectionTabs() {
  const buttons = document.querySelectorAll(".side-link[data-section]");
  const panels = document.querySelectorAll("[data-section-panel]");
  if (!buttons.length || !panels.length) return;

  buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.section;
      buttons.forEach((b) => b.classList.toggle("active", b === btn));
      panels.forEach((p) => {
        p.classList.toggle("hidden", p.dataset.sectionPanel !== target);
      });
      document.getElementById("dash-sidebar")?.classList.remove("open");
    });
  });
}

function bindAccountForm(user) {
  const form = document.getElementById("account-profile-form");
  if (!form || !user) return;

  document.getElementById("acct-name").value = user.display_name || "";
  document.getElementById("acct-email").value = user.email || "";
  document.getElementById("acct-phone").value = user.phone || "";
  document.getElementById("acct-village").value = user.village || "";
  document.getElementById("acct-district").value = user.district || "";
  document.getElementById("acct-state").value = user.state || "Andhra Pradesh";
  document.getElementById("acct-lang").value = user.preferred_language || getLanguage();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const alertBox = document.getElementById("account-alert");
    const saveBtn = document.getElementById("acct-save-btn");
    showAlert(alertBox, "");

    const updates = {
      display_name: document.getElementById("acct-name").value.trim(),
      phone: document.getElementById("acct-phone").value.trim(),
      village: document.getElementById("acct-village").value.trim(),
      district: document.getElementById("acct-district").value.trim(),
      state: document.getElementById("acct-state").value.trim(),
      preferred_language: document.getElementById("acct-lang").value,
    };

    setButtonLoading(saveBtn, true, "Saving...");
    try {
      const res = await apiRequest("/api/auth/me", { method: "PATCH", body: updates });
      setCachedUser(res.user);
      setLanguage(res.user.preferred_language);
      const nameEl = document.getElementById("user-display-name");
      if (nameEl) nameEl.textContent = res.user.display_name;
      showAlert(alertBox, "Account settings saved successfully.", "success");
      showToast("Profile updated.", "success", 2200);
    } catch (err) {
      showAlert(alertBox, err.message || "Failed to update account profile.", "error");
    } finally {
      setButtonLoading(saveBtn, false);
    }
  });

  // Mount Change Password card inside Account & Language panel (shared across all 4 dashboards)
  const accountSection = document.querySelector('[data-section-panel="account"]');
  if (accountSection && !document.getElementById("change-password-form")) {
    const pwPanel = document.createElement("div");
    pwPanel.className = "panel";
    pwPanel.style.maxWidth = "680px";
    pwPanel.innerHTML = `
      <div class="panel-header">
        <h3>Change Password</h3>
        <span class="badge badge-mango">Security</span>
      </div>
      <div id="pw-alert" class="alert hidden" role="alert"></div>
      <form id="change-password-form" novalidate>
        <div class="form-group">
          <label for="pw-current">Current Password</label>
          <input id="pw-current" type="password" class="form-control" placeholder="Enter your current password" autocomplete="current-password" required />
        </div>
        <div class="form-row">
          <div class="form-group">
            <label for="pw-new">New Password</label>
            <input id="pw-new" type="password" class="form-control" placeholder="Min 8 chars, letter + number" autocomplete="new-password" required />
          </div>
          <div class="form-group">
            <label for="pw-confirm">Confirm New Password</label>
            <input id="pw-confirm" type="password" class="form-control" placeholder="Re-enter new password" autocomplete="new-password" required />
          </div>
        </div>
        <label style="display:inline-flex;align-items:center;gap:8px;font-weight:500;font-size:0.84rem;color:var(--slate-700);margin-bottom:14px;cursor:pointer;">
          <input id="pw-show-toggle" type="checkbox" style="accent-color:var(--green-700);" />
          <span>Show passwords</span>
        </label>
        <div>
          <button id="pw-save-btn" type="submit" class="btn btn-mango">Update Password</button>
        </div>
        <p class="form-hint" style="margin-top:10px;">
          Updating your password securely hashes it with bcrypt and signs out any older sessions while keeping this browser logged in.
        </p>
      </form>
    `;
    accountSection.appendChild(pwPanel);

    const curEl = document.getElementById("pw-current");
    const newEl = document.getElementById("pw-new");
    const confEl = document.getElementById("pw-confirm");
    document.getElementById("pw-show-toggle")?.addEventListener("change", (ev) => {
      const inputType = ev.target.checked ? "text" : "password";
      curEl.type = inputType;
      newEl.type = inputType;
      confEl.type = inputType;
    });

    document.getElementById("change-password-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const alertBox = document.getElementById("pw-alert");
      const btn = document.getElementById("pw-save-btn");
      showAlert(alertBox, "");

      const currentPassword = curEl.value;
      const newPassword = newEl.value;
      const confirmPassword = confEl.value;

      if (!currentPassword || !newPassword || !confirmPassword) {
        showAlert(alertBox, "Please fill in all three password fields.", "error");
        return;
      }
      if (newPassword !== confirmPassword) {
        showAlert(alertBox, "New password and confirmation do not match.", "error");
        return;
      }

      setButtonLoading(btn, true, "Updating...");
      try {
        const res = await apiRequest("/api/auth/change-password", {
          method: "POST",
          body: { current_password: currentPassword, new_password: newPassword },
        });
        if (res.token) setStoredToken(res.token);
        e.target.reset();
        showAlert(alertBox, "Password updated successfully! Previous sessions have been revoked.", "success");
        showToast("Password changed successfully.", "success", 2600);
      } catch (err) {
        showAlert(alertBox, err.message || "Could not update password.", "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });
  }
}

async function initDashboard() {
  initLanguageToggle();
  const expectedRole = document.body.dataset.role;

  // Bind logout & mobile sidebar toggle early
  document.querySelectorAll("[data-action='logout']").forEach((btn) => {
    btn.addEventListener("click", () => signOutUser());
  });
  document.getElementById("mobile-menu-btn")?.addEventListener("click", () => {
    document.getElementById("dash-sidebar")?.classList.toggle("open");
  });

  const loadingEl = document.getElementById("dash-loading");
  const contentEl = document.getElementById("dash-content");
  const errorEl = document.getElementById("dash-error");

  try {
    const cfg = await loadPublicConfig();
    renderSimulatedBanner(cfg.is_simulated);

    const session = await fetchCurrentSession();
    if (!session) {
      window.location.href = "/login.html";
      return;
    }

    const user = session.user;
    // Enforce client-side redirect matching backend RBAC (admin can preview any; driver uses transporter view)
    const allowedTransporter = expectedRole === "transporter" && user.role === "driver";
    if (user.role !== expectedRole && user.role !== "admin" && !allowedTransporter) {
      showToast(`Redirecting to your ${formatRoleLabel(user.role)} dashboard.`, "info");
      window.location.href = ROLE_URLS[user.role] || "/login.html";
      return;
    }

    // Fetch protected role overview from Express/MongoDB API
    const overview = await apiRequest(`/api/dashboard/${expectedRole}`);

    // Populate header & badges
    document.getElementById("user-display-name").textContent = overview.user.display_name;
    const roleTag = document.getElementById("user-role-badge");
    if (roleTag) roleTag.textContent = formatRoleLabel(overview.user.role);

    const verEl = document.getElementById("verification-badge-slot");
    if (verEl) {
      const rp = overview.role_profile;
      const status = rp?.verification_status || (overview.user.is_verified ? "verified" : "pending");
      verEl.innerHTML = verificationBadgeHtml(status);
    }

    const modeBadge = document.getElementById("data-mode-badge");
    if (modeBadge) {
      modeBadge.className = overview.is_simulated ? "badge badge-mango" : "badge badge-green";
      modeBadge.textContent = overview.is_simulated ? "Simulated Data" : "Live MongoDB";
    }

    if (overview.user.preferred_language) {
      setLanguage(overview.user.preferred_language);
    }

    renderKpis(overview.summary_cards);
    renderAuditTable(overview.recent_activity);
    renderRoadmap(overview.roadmap);

    // Optional role-specific starter summary slot
    const rpSlot = document.getElementById("role-profile-summary");
    if (rpSlot && overview.role_profile) {
      const rp = overview.role_profile;
      if (expectedRole === "farmer") {
        rpSlot.innerHTML = `
          <p><strong>Farm:</strong> ${escapeHtml(rp.farm_name || "—")}</p>
          <p><strong>Location:</strong> ${escapeHtml([rp.village, rp.district, rp.state].filter(Boolean).join(", ") || "Not added yet")}</p>
          <p><strong>Primary Varieties:</strong> ${escapeHtml((rp.primary_varieties || []).join(", ") || "Totapuri")}</p>`;
      } else if (expectedRole === "facility_operator") {
        rpSlot.innerHTML = `
          <p><strong>Facility:</strong> ${escapeHtml(rp.name || "—")}</p>
          <p><strong>Type:</strong> ${escapeHtml((rp.facility_type || "").replaceAll("_", " "))}</p>
          <p><strong>Verification:</strong> ${verificationBadgeHtml(rp.verification_status)}</p>
          <p><strong>Last Capacity Update:</strong> ${escapeHtml(formatDateTime(rp.last_capacity_updated_at))}</p>`;
      } else if (expectedRole === "transporter") {
        rpSlot.innerHTML = `
          <p><strong>Fleet / Company:</strong> ${escapeHtml(rp.company_name || "—")}</p>
          <p><strong>Vehicle:</strong> ${escapeHtml(rp.vehicle_type || "—")} ${rp.vehicle_registration ? `(${escapeHtml(rp.vehicle_registration)})` : ""}</p>
          <p><strong>Capacity:</strong> ${escapeHtml(rp.carrying_capacity_tonnes || 0)} tonnes</p>
          <p><strong>Verification:</strong> ${verificationBadgeHtml(rp.verification_status)}</p>`;
      }
    }

    bindSectionTabs();
    bindAccountForm(overview.user);

    // Initialize complete Phases 2–6 role-specific modules + Notifications Bell
    await initNotificationsWidget();
    if (expectedRole === "farmer") {
      await initFarmerPhase2();
      await initFarmerFull();
    }
    if (expectedRole === "facility_operator") {
      await initFacilityPhase2();
      await initFacilityFull();
    }
    if (expectedRole === "transporter" || expectedRole === "driver") {
      await initTransporterFull();
    }
    if (expectedRole === "admin") {
      await initAdminPhase2();
      await initAdminFull();
    }

    loadingEl?.classList.add("hidden");
    contentEl?.classList.remove("hidden");
  } catch (err) {
    loadingEl?.classList.add("hidden");
    if (errorEl) {
      showAlert(errorEl, err.message || "Unable to load dashboard.", "error");
    }
  }
}

initDashboard();
