/**
 * Complete Admin Governance & Analytics Module (Phase 6):
 *  - Transporter verification queue
 *  - User accounts management (Suspend / Activate / Deactivate)
 *  - Platform Analytics Charts (Capacity, Crops, Bookings, Deliveries, Roles)
 *  - Stale Booking Hold Sweep button
 *  - Complaints & Suspicious Activity review
 */

import { apiRequest } from "./api.js";
import { renderBarChart } from "./notifications_ui.js";
import { escapeHtml, formatRoleLabel, setButtonLoading, showToast, verificationBadgeHtml } from "./ui.js";

async function loadAdminAll() {
  const [trnRes, usrRes, anRes, cmpRes, audRes] = await Promise.all([
    apiRequest("/api/transporters"),
    apiRequest("/api/admin/users"),
    apiRequest("/api/analytics/overview"),
    apiRequest("/api/complaints"),
    apiRequest("/api/admin/audit-logs"),
  ]);

  // Transporter Verification Queue
  const trnBody = document.getElementById("admin-transporters-body");
  if (trnBody) {
    const trns = trnRes.transporters || [];
    trnBody.innerHTML = trns.length
      ? trns.map((t) => `
        <tr>
          <td><strong>${escapeHtml(t.company_name)}</strong><div style="font-size:0.78rem;color:var(--slate-500);">${escapeHtml(t.vehicle_type)} · ${escapeHtml(t.vehicle_registration)}</div></td>
          <td>${escapeHtml(t.carrying_capacity_tonnes)} t</td>
          <td>${verificationBadgeHtml(t.verification_status)}</td>
          <td>
            <div class="inline-actions">
              ${t.verification_status !== "verified"
                ? `<button type="button" class="btn btn-primary btn-sm" data-verify-trn="${escapeHtml(t.transporter_id)}" data-dec="verified">Approve</button>` : ""}
              ${t.verification_status !== "rejected"
                ? `<button type="button" class="btn btn-danger btn-sm" data-verify-trn="${escapeHtml(t.transporter_id)}" data-dec="rejected">Reject</button>` : ""}
            </div>
          </td>
        </tr>`).join("")
      : `<tr><td colspan="4" style="color:var(--slate-500);">No transporters registered.</td></tr>`;

    trnBody.querySelectorAll("[data-verify-trn]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await apiRequest(`/api/transporters/${btn.dataset.verifyTrn}/verify`, {
          method: "POST",
          body: { decision: btn.dataset.dec },
        });
        showToast(`Transporter marked ${btn.dataset.dec}.`, "success");
        await loadAdminAll();
      });
    });
  }

  // User Accounts Management
  const uBody = document.getElementById("admin-users-body");
  if (uBody) {
    uBody.innerHTML = (usrRes.users || [])
      .map(
        (u) => `
        <tr>
          <td><strong>${escapeHtml(u.display_name)}</strong><div style="font-size:0.78rem;color:var(--slate-500);">${escapeHtml(u.email)}</div></td>
          <td><span class="badge badge-slate">${escapeHtml(formatRoleLabel(u.role))}</span></td>
          <td><span class="badge ${u.status === "active" ? "badge-green" : "badge-red"}">${escapeHtml(u.status)}</span></td>
          <td>
            ${u.role !== "admin"
              ? `<button type="button" class="btn ${u.status === "active" ? "btn-danger" : "btn-primary"} btn-sm" data-user-st="${escapeHtml(u.uid)}" data-next="${u.status === "active" ? "suspended" : "active"}">
                  ${u.status === "active" ? "Suspend" : "Activate"}
                </button>`
              : `<span style="font-size:0.76rem;color:var(--slate-500);">Protected</span>`}
          </td>
        </tr>`
      )
      .join("");

    uBody.querySelectorAll("[data-user-st]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await apiRequest(`/api/admin/users/${btn.dataset.userSt}/status`, {
          method: "PATCH",
          body: { status: btn.dataset.next },
        });
        showToast(`User account set to ${btn.dataset.next}.`, "success");
        await loadAdminAll();
      });
    });
  }

  // Analytics Charts
  const utilEl = document.getElementById("an-utilization-text");
  const utilBar = document.getElementById("an-utilization-bar");
  if (utilEl && utilBar && anRes.capacity) {
    utilEl.textContent = `${anRes.capacity.used_tonnes}t used / ${anRes.capacity.total_tonnes}t total (${anRes.capacity.utilization_percent}%)`;
    utilBar.style.width = `${Math.min(100, Math.max(0, anRes.capacity.utilization_percent))}%`;
  }
  renderBarChart(document.getElementById("an-chart-crops"), anRes.requests_by_crop, "mango", "No crop requests yet.");
  renderBarChart(document.getElementById("an-chart-bookings"), anRes.bookings_by_status, "green", "No bookings yet.");
  renderBarChart(document.getElementById("an-chart-deliveries"), anRes.deliveries_by_status, "blue", "No deliveries yet.");
  renderBarChart(document.getElementById("an-chart-roles"), anRes.users_by_role, "green", "No users yet.");

  // Complaints Queue
  const cmpBody = document.getElementById("admin-complaints-body");
  if (cmpBody) {
    const cmps = cmpRes.complaints || [];
    cmpBody.innerHTML = cmps.length
      ? cmps.map((c) => `
        <tr>
          <td><strong>${escapeHtml(c.subject)}</strong><div style="font-size:0.78rem;color:var(--slate-500);">${escapeHtml(c.description)}</div></td>
          <td>${escapeHtml(c.reporter_name)} (${escapeHtml(c.reporter_role)})</td>
          <td><span class="badge ${c.status === "resolved" ? "badge-green" : "badge-mango"}">${escapeHtml(c.status)}</span></td>
          <td>
            ${c.status !== "resolved"
              ? `<button type="button" class="btn btn-primary btn-sm" data-resolve-cmp="${escapeHtml(c.complaint_id)}">Resolve</button>` : "—"}
          </td>
        </tr>`).join("")
      : `<tr><td colspan="4" style="color:var(--slate-500);">No open complaints.</td></tr>`;

    cmpBody.querySelectorAll("[data-resolve-cmp]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const notes = prompt("Resolution notes:") || "Resolved by MangoFlow Admin.";
        await apiRequest(`/api/complaints/${btn.dataset.resolveCmp}`, {
          method: "PATCH",
          body: { status: "resolved", admin_notes: notes },
        });
        showToast("Complaint resolved.", "success");
        await loadAdminAll();
      });
    });
  }

  // Flagged Suspicious Activity
  const flgBox = document.getElementById("admin-flagged-box");
  if (flgBox) {
    const flagged = audRes.flagged_activity || [];
    flgBox.innerHTML = flagged.length
      ? flagged.map((f) => `<div class="alert alert-error">⚠ Actor <strong>${escapeHtml(f.actor_uid)}</strong>: ${escapeHtml(f.cancellations)} cancellations (${escapeHtml(f.reason)})</div>`).join("")
      : `<div class="alert alert-success">No suspicious cancellation spikes detected.</div>`;
  }
}

export async function initAdminFull() {
  if (document.body.dataset.role !== "admin") return;
  try {
    await loadAdminAll();
  } catch (err) {
    showToast(`Admin analytics notice: ${err.message}`, "error");
  }

  document.getElementById("expire-holds-btn")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    setButtonLoading(btn, true, "Sweeping...");
    try {
      const res = await apiRequest("/api/bookings/expire-stale", { method: "POST" });
      showToast(res.message, "success");
      await loadAdminAll();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setButtonLoading(btn, false);
    }
  });
}
