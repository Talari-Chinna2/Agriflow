/**
 * Phase 2 — Admin Dashboard Module
 * Features:
 *  - Facility Verification Queue (Approve / Reject with notes)
 *  - Configurable Multi-Crop Catalogue Management (add crops, toggle active)
 *  - Configurable Mango Variety Management (add varieties, toggle active)
 */

import { apiRequest } from "./api.js";
import { escapeHtml, formatDateTime, setButtonLoading, showAlert, showToast, verificationBadgeHtml } from "./ui.js";

let state = {
  facilities: [],
  crops: [],
  varieties: [],
};

function renderVerificationQueue() {
  const tbody = document.getElementById("admin-facilities-body");
  if (!tbody) return;
  if (!state.facilities.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:var(--slate-500);">No facilities registered yet.</td></tr>`;
    return;
  }

  const sorted = [...state.facilities].sort((a, b) => {
    const order = { pending: 0, rejected: 1, verified: 2 };
    return (order[a.verification_status] ?? 3) - (order[b.verification_status] ?? 3);
  });

  tbody.innerHTML = sorted
    .map(
      (f) => `
      <tr>
        <td>
          <strong>${escapeHtml(f.name)}</strong>
          <div style="font-size:0.78rem;color:var(--slate-500);text-transform:capitalize;">${escapeHtml((f.facility_type || "").replaceAll("_", " "))} · ${escapeHtml(f.district || f.address)}</div>
        </td>
        <td>
          <div>${escapeHtml((f.accepted_crops || []).join(", "))}</div>
          <div style="font-size:0.78rem;color:var(--slate-500);">${escapeHtml(f.available_capacity_tonnes)} / ${escapeHtml(f.total_capacity_tonnes)} t</div>
        </td>
        <td>${verificationBadgeHtml(f.verification_status)}</td>
        <td style="font-size:0.78rem;color:var(--slate-500);">${escapeHtml(formatDateTime(f.updated_at))}</td>
        <td>
          <div class="inline-actions">
            ${f.verification_status !== "verified"
              ? `<button type="button" class="btn btn-primary btn-sm" data-verify-fac="${escapeHtml(f.facility_id)}" data-decision="verified">Approve</button>`
              : ""}
            ${f.verification_status !== "rejected"
              ? `<button type="button" class="btn btn-danger btn-sm" data-verify-fac="${escapeHtml(f.facility_id)}" data-decision="rejected">Reject</button>`
              : ""}
          </div>
        </td>
      </tr>`
    )
    .join("");

  tbody.querySelectorAll("[data-verify-fac]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.verifyFac;
      const decision = btn.dataset.decision;
      const notes =
        decision === "rejected"
          ? prompt("Optional reason for rejection (shown to facility operator):") || ""
          : "Verified by admin.";
      setButtonLoading(btn, true, "...");
      try {
        await apiRequest(`/api/facilities/${id}/verify`, {
          method: "POST",
          body: { decision, notes },
        });
        showToast(`Facility marked as ${decision}.`, "success");
        await refreshAdminData();
      } catch (err) {
        showToast(err.message, "error");
        setButtonLoading(btn, false);
      }
    });
  });
}

function renderVarieties() {
  const tbody = document.getElementById("admin-varieties-body");
  if (!tbody) return;
  tbody.innerHTML = state.varieties
    .map(
      (v) => `
      <tr>
        <td><strong>${escapeHtml(v.name)}</strong> <span style="color:var(--slate-500);font-size:0.8rem;">${escapeHtml(v.name_te || "")}</span></td>
        <td>${escapeHtml(v.usage)}</td>
        <td>${escapeHtml(v.shelf_life_days_min)}–${escapeHtml(v.shelf_life_days_max)} days</td>
        <td>${escapeHtml(v.peak_months || "—")}</td>
        <td>
          <button type="button" class="btn ${v.is_active ? "btn-outline" : "btn-mango"} btn-sm" data-toggle-var="${escapeHtml(v.variety_id)}" data-active="${v.is_active ? "false" : "true"}">
            ${v.is_active ? "Active (Disable)" : "Disabled (Enable)"}
          </button>
        </td>
      </tr>`
    )
    .join("");

  tbody.querySelectorAll("[data-toggle-var]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/mango-varieties/${btn.dataset.toggleVar}`, {
          method: "PATCH",
          body: { is_active: btn.dataset.active === "true" },
        });
        showToast("Mango variety status updated.", "success");
        await refreshAdminData();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });
}

function renderCrops() {
  const tbody = document.getElementById("admin-crops-body");
  if (!tbody) return;
  tbody.innerHTML = state.crops
    .map(
      (c) => `
      <tr>
        <td><strong>${c.crop_id === "mango" ? "🥭 " : ""}${escapeHtml(c.name)}</strong> <span style="color:var(--slate-500);font-size:0.8rem;">${escapeHtml(c.name_te || "")}</span></td>
        <td>${escapeHtml(c.category)}</td>
        <td style="font-size:0.8rem;">${escapeHtml((c.compatible_facility_types || []).map((t) => t.replaceAll("_", " ")).join(", "))}</td>
        <td>${escapeHtml(c.shelf_life_days_min)}–${escapeHtml(c.shelf_life_days_max)}d</td>
        <td>
          <button type="button" class="btn ${c.is_active ? "btn-outline" : "btn-mango"} btn-sm" data-toggle-crop="${escapeHtml(c.crop_id)}" data-active="${c.is_active ? "false" : "true"}">
            ${c.is_active ? "Active (Disable)" : "Disabled (Enable)"}
          </button>
        </td>
      </tr>`
    )
    .join("");

  tbody.querySelectorAll("[data-toggle-crop]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/crops/${btn.dataset.toggleCrop}`, {
          method: "PATCH",
          body: { is_active: btn.dataset.active === "true" },
        });
        showToast("Crop status updated.", "success");
        await refreshAdminData();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });
}

async function refreshAdminData() {
  const [facRes, cropRes, varRes] = await Promise.all([
    apiRequest("/api/facilities"),
    apiRequest("/api/crops?include_inactive=true"),
    apiRequest("/api/mango-varieties?include_inactive=true"),
  ]);
  state.facilities = facRes.facilities || [];
  state.crops = cropRes.crops || [];
  state.varieties = varRes.varieties || [];
  renderVerificationQueue();
  renderVarieties();
  renderCrops();
}

export async function initAdminPhase2() {
  if (document.body.dataset.role !== "admin") return;

  try {
    await refreshAdminData();
  } catch (err) {
    showToast(`Admin module error: ${err.message}`, "error", 4500);
    return;
  }

  // Add Mango Variety
  document.getElementById("admin-add-variety-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const alertBox = document.getElementById("admin-var-alert");
    const btn = document.getElementById("admin-var-btn");
    showAlert(alertBox, "");
    const payload = {
      name: document.getElementById("av-name").value.trim(),
      name_te: document.getElementById("av-name-te").value.trim(),
      usage: document.getElementById("av-usage").value.trim(),
      peak_months: document.getElementById("av-peak").value.trim(),
      shelf_life_days_min: Number(document.getElementById("av-min").value || 5),
      shelf_life_days_max: Number(document.getElementById("av-max").value || 9),
      processing_requirements: document.getElementById("av-proc").value.trim(),
      storage_requirements: document.getElementById("av-store").value.trim(),
    };
    setButtonLoading(btn, true, "Adding...");
    try {
      await apiRequest("/api/mango-varieties", { method: "POST", body: payload });
      showAlert(alertBox, "Mango variety added.", "success");
      e.target.reset();
      await refreshAdminData();
    } catch (err) {
      showAlert(alertBox, err.message, "error");
    } finally {
      setButtonLoading(btn, false);
    }
  });

  // Add Crop
  document.getElementById("admin-add-crop-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const alertBox = document.getElementById("admin-crop-alert");
    const btn = document.getElementById("admin-crop-btn");
    showAlert(alertBox, "");
    const compat = [...document.querySelectorAll('input[name="ac_compat"]:checked')].map((el) => el.value);
    const payload = {
      name: document.getElementById("ac-name").value.trim(),
      name_te: document.getElementById("ac-name-te").value.trim(),
      category: document.getElementById("ac-category").value.trim() || "Vegetable",
      temperature_range_c: document.getElementById("ac-temp").value.trim(),
      shelf_life_days_min: Number(document.getElementById("ac-min").value || 5),
      shelf_life_days_max: Number(document.getElementById("ac-max").value || 14),
      compatible_facility_types: compat,
      handling_requirements: document.getElementById("ac-handle").value.trim(),
      storage_requirements: document.getElementById("ac-store").value.trim(),
    };
    setButtonLoading(btn, true, "Adding...");
    try {
      await apiRequest("/api/crops", { method: "POST", body: payload });
      showAlert(alertBox, "Crop added to catalogue.", "success");
      e.target.reset();
      await refreshAdminData();
    } catch (err) {
      showAlert(alertBox, err.message, "error");
    } finally {
      setButtonLoading(btn, false);
    }
  });
}
