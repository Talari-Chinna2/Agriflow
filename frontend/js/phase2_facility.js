/**
 * Phase 2 — Facility Operator Dashboard Module
 * Features:
 *  - Manage multiple facilities across 4 types (processing factory, warehouse, cold storage, procurement centre)
 *  - Edit crop compatibility, mango varieties, charges, operating hours, GPS coordinates
 *  - Quick Capacity Updater with last-updated timestamp (never negative)
 *  - Submit for Admin Verification workflow
 *  - Publish / Update / Delete Delivery Slots
 */

import { apiRequest } from "./api.js";
import { escapeHtml, formatDateTime, setButtonLoading, showAlert, showToast, verificationBadgeHtml } from "./ui.js";

let state = {
  crops: [],
  varieties: [],
  facilities: [],
  selectedFacilityId: null,
  slots: [],
};

function getSelectedFacility() {
  return state.facilities.find((f) => f.facility_id === state.selectedFacilityId) || null;
}

function renderCheckboxes() {
  const cropBox = document.getElementById("fac-crops-checks");
  const varBox = document.getElementById("fac-varieties-checks");
  const fac = getSelectedFacility();
  const selCrops = new Set(fac?.accepted_crops || ["mango"]);
  const selVars = new Set(fac?.accepted_mango_varieties || ["Totapuri"]);

  if (cropBox) {
    cropBox.innerHTML = state.crops
      .map(
        (c) => `
        <label class="check-chip">
          <input type="checkbox" name="fac_crop" value="${escapeHtml(c.crop_id)}" ${selCrops.has(c.crop_id) ? "checked" : ""} />
          <span>${c.crop_id === "mango" ? "🥭 " : ""}${escapeHtml(c.name)}</span>
        </label>`
      )
      .join("");
  }

  if (varBox) {
    varBox.innerHTML = state.varieties
      .map(
        (v) => `
        <label class="check-chip">
          <input type="checkbox" name="fac_variety" value="${escapeHtml(v.name)}" ${selVars.has(v.name) ? "checked" : ""} />
          <span>${escapeHtml(v.name)}</span>
        </label>`
      )
      .join("");
  }
}

function renderFacilityCards() {
  const grid = document.getElementById("operator-facilities-grid");
  if (!grid) return;

  if (!state.facilities.length) {
    grid.innerHTML = `<div class="alert alert-info">No facilities registered yet. Use the form below to register your first facility.</div>`;
    return;
  }

  grid.innerHTML = state.facilities
    .map((f) => {
      const isSelected = f.facility_id === state.selectedFacilityId;
      return `
      <div class="entity-card ${isSelected ? "selected" : ""}">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
          <div>
            <strong>${escapeHtml(f.name)}</strong>
            <div style="font-size:0.8rem;color:var(--slate-500);text-transform:capitalize;">${escapeHtml((f.facility_type || "").replaceAll("_", " "))}</div>
          </div>
          ${verificationBadgeHtml(f.verification_status)}
        </div>
        <div class="entity-meta">
          <div><strong>Capacity:</strong> ${escapeHtml(f.available_capacity_tonnes)} / ${escapeHtml(f.total_capacity_tonnes)} t available</div>
          <div><strong>Updated:</strong> ${escapeHtml(formatDateTime(f.last_capacity_updated_at))}</div>
          <div><strong>Crops:</strong> ${escapeHtml((f.accepted_crops || []).join(", ") || "None")}</div>
        </div>
        <div class="inline-actions">
          <button type="button" class="btn btn-primary btn-sm" data-select-fac="${escapeHtml(f.facility_id)}">${isSelected ? "Selected" : "Manage"}</button>
          ${f.verification_status === "rejected"
            ? `<button type="button" class="btn btn-mango btn-sm" data-resubmit-fac="${escapeHtml(f.facility_id)}">Re-submit Verification</button>`
            : ""}
        </div>
      </div>`;
    })
    .join("");

  grid.querySelectorAll("[data-select-fac]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.selectedFacilityId = btn.dataset.selectFac;
      renderFacilityCards();
      populateFacilityForm();
      await loadSlots();
    });
  });

  grid.querySelectorAll("[data-resubmit-fac]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/facilities/${btn.dataset.resubmitFac}/submit-verification`, { method: "POST" });
        showToast("Facility re-submitted for admin verification.", "success");
        await refreshFacilities();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });
}

function populateFacilityForm() {
  const f = getSelectedFacility();
  const modeLabel = document.getElementById("fac-form-mode");
  if (!f) {
    if (modeLabel) modeLabel.textContent = "Register New Facility";
    document.getElementById("facility-editor-form")?.reset();
    renderCheckboxes();
    return;
  }

  if (modeLabel) modeLabel.textContent = `Editing: ${f.name}`;
  document.getElementById("fac-name").value = f.name || "";
  document.getElementById("fac-type").value = f.facility_type || "processing_factory";
  document.getElementById("fac-address").value = f.address || "";
  document.getElementById("fac-district").value = f.district || "";
  document.getElementById("fac-state").value = f.state || "Andhra Pradesh";
  document.getElementById("fac-phone").value = f.contact_phone || "";
  document.getElementById("fac-email").value = f.contact_email || "";
  document.getElementById("fac-hours").value = f.operating_hours || "06:00 - 20:00";
  document.getElementById("fac-wait").value = f.avg_waiting_time_mins ?? 40;
  document.getElementById("fac-total-cap").value = f.total_capacity_tonnes ?? 0;
  document.getElementById("fac-avail-cap").value = f.available_capacity_tonnes ?? 0;
  document.getElementById("fac-notes").value = f.handling_notes || "";
  document.getElementById("fac-lat").value = f.location?.lat ?? "";
  document.getElementById("fac-lng").value = f.location?.lng ?? "";

  const ch = f.charges || {};
  document.getElementById("fac-chg-handling").value = ch.handling_per_tonne ?? 0;
  document.getElementById("fac-chg-processing").value = ch.processing_per_tonne ?? 0;
  document.getElementById("fac-chg-storage").value = ch.storage_per_tonne_per_day ?? 0;
  document.getElementById("fac-chg-mandi-rent").value = ch.mandi_rent_per_tonne ?? 200;
  document.getElementById("fac-chg-other").value = ch.other_per_tonne ?? 0;

  // Quick capacity panel
  const qcTotal = document.getElementById("qc-total");
  const qcAvail = document.getElementById("qc-avail");
  if (qcTotal) qcTotal.value = f.total_capacity_tonnes ?? 0;
  if (qcAvail) qcAvail.value = f.available_capacity_tonnes ?? 0;
  const qcTime = document.getElementById("qc-last-updated");
  if (qcTime) qcTime.textContent = formatDateTime(f.last_capacity_updated_at);

  renderCheckboxes();
}

function renderSlots() {
  const tbody = document.getElementById("facility-slots-body");
  if (!tbody) return;
  if (!state.selectedFacilityId) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:var(--slate-500);">Select or create a facility first.</td></tr>`;
    return;
  }
  if (!state.slots.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:var(--slate-500);">No delivery slots published yet for this facility.</td></tr>`;
    return;
  }

  tbody.innerHTML = state.slots
    .map(
      (s) => `
      <tr>
        <td><strong>${escapeHtml(s.slot_date)}</strong></td>
        <td>${escapeHtml(s.start_time)} – ${escapeHtml(s.end_time)}</td>
        <td>${escapeHtml(s.available_capacity_tonnes)} / ${escapeHtml(s.max_capacity_tonnes)} t</td>
        <td><span class="badge ${s.status === "open" ? "badge-green" : "badge-slate"}">${escapeHtml(s.status)}</span></td>
        <td>
          <div class="inline-actions">
            <button type="button" class="btn btn-outline btn-sm" data-toggle-slot="${escapeHtml(s.slot_id)}" data-next-status="${s.status === "open" ? "paused" : "open"}">
              ${s.status === "open" ? "Pause" : "Reopen"}
            </button>
            <button type="button" class="btn btn-danger btn-sm" data-del-slot="${escapeHtml(s.slot_id)}">Delete</button>
          </div>
        </td>
      </tr>`
    )
    .join("");

  tbody.querySelectorAll("[data-toggle-slot]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/facilities/${state.selectedFacilityId}/slots/${btn.dataset.toggleSlot}`, {
          method: "PATCH",
          body: { status: btn.dataset.nextStatus },
        });
        showToast("Slot status updated.", "success");
        await loadSlots();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });

  tbody.querySelectorAll("[data-del-slot]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("Delete this delivery slot?")) return;
      try {
        await apiRequest(`/api/facilities/${state.selectedFacilityId}/slots/${btn.dataset.delSlot}`, {
          method: "DELETE",
        });
        showToast("Slot removed.", "success");
        await loadSlots();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });
}

async function loadSlots() {
  if (!state.selectedFacilityId) {
    state.slots = [];
    renderSlots();
    return;
  }
  const res = await apiRequest(`/api/facilities/${state.selectedFacilityId}/slots`);
  state.slots = res.slots || [];
  renderSlots();
}

async function refreshFacilities() {
  const res = await apiRequest("/api/facilities?mine=true");
  state.facilities = res.facilities || [];
  if (!state.selectedFacilityId && state.facilities.length) {
    state.selectedFacilityId = state.facilities[0].facility_id;
  }
  renderFacilityCards();
  populateFacilityForm();
  await loadSlots();
}

export async function initFacilityPhase2() {
  if (document.body.dataset.role !== "facility_operator") return;

  try {
    const [cropsRes, varRes, facRes] = await Promise.all([
      apiRequest("/api/crops", { auth: false }),
      apiRequest("/api/mango-varieties", { auth: false }),
      apiRequest("/api/facilities?mine=true"),
    ]);
    state.crops = cropsRes.crops || [];
    state.varieties = varRes.varieties || [];
    state.facilities = facRes.facilities || [];
    if (state.facilities.length) {
      state.selectedFacilityId = state.facilities[0].facility_id;
    }
    renderFacilityCards();
    populateFacilityForm();
    await loadSlots();

    const dateEl = document.getElementById("slot-date");
    if (dateEl && !dateEl.value) dateEl.value = new Date().toISOString().slice(0, 10);
  } catch (err) {
    showToast(`Facility module error: ${err.message}`, "error", 4500);
    return;
  }

  document.getElementById("new-facility-btn")?.addEventListener("click", () => {
    state.selectedFacilityId = null;
    renderFacilityCards();
    populateFacilityForm();
    renderSlots();
  });

  document.getElementById("fac-gps-btn")?.addEventListener("click", (e) => {
    const btn = e.currentTarget;
    if (!navigator.geolocation) {
      showToast("Geolocation unavailable. Enter coordinates manually.", "error");
      return;
    }
    setButtonLoading(btn, true, "Locating...");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        document.getElementById("fac-lat").value = pos.coords.latitude.toFixed(6);
        document.getElementById("fac-lng").value = pos.coords.longitude.toFixed(6);
        showToast("Facility GPS captured.", "success");
        setButtonLoading(btn, false);
      },
      () => {
        showToast("GPS permission denied or unavailable. Enter manually.", "error");
        setButtonLoading(btn, false);
      }
    );
  });

  // Create or Update Facility
  document.getElementById("facility-editor-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const alertBox = document.getElementById("fac-alert");
    const btn = document.getElementById("fac-save-btn");
    showAlert(alertBox, "");

    const acceptedCrops = [...document.querySelectorAll('input[name="fac_crop"]:checked')].map((el) => el.value);
    const acceptedVars = [...document.querySelectorAll('input[name="fac_variety"]:checked')].map((el) => el.value);
    const lat = document.getElementById("fac-lat").value.trim();
    const lng = document.getElementById("fac-lng").value.trim();

    const payload = {
      name: document.getElementById("fac-name").value.trim(),
      facility_type: document.getElementById("fac-type").value,
      address: document.getElementById("fac-address").value.trim(),
      district: document.getElementById("fac-district").value.trim(),
      state: document.getElementById("fac-state").value.trim(),
      contact_phone: document.getElementById("fac-phone").value.trim(),
      contact_email: document.getElementById("fac-email").value.trim(),
      operating_hours: document.getElementById("fac-hours").value.trim(),
      avg_waiting_time_mins: Number(document.getElementById("fac-wait").value || 0),
      total_capacity_tonnes: Number(document.getElementById("fac-total-cap").value || 0),
      available_capacity_tonnes: Number(document.getElementById("fac-avail-cap").value || 0),
      handling_notes: document.getElementById("fac-notes").value.trim(),
      accepted_crops: acceptedCrops,
      accepted_mango_varieties: acceptedVars,
      charges: {
        handling_per_tonne: Number(document.getElementById("fac-chg-handling").value || 0),
        processing_per_tonne: Number(document.getElementById("fac-chg-processing").value || 0),
        storage_per_tonne_per_day: Number(document.getElementById("fac-chg-storage").value || 0),
        mandi_rent_per_tonne: Number(document.getElementById("fac-chg-mandi-rent").value === "" ? 200 : document.getElementById("fac-chg-mandi-rent").value),
        other_per_tonne: Number(document.getElementById("fac-chg-other").value || 0),
      },
      location: lat && lng ? { lat: Number(lat), lng: Number(lng), source: "manual" } : null,
    };

    setButtonLoading(btn, true, "Saving...");
    try {
      const isEdit = Boolean(state.selectedFacilityId);
      const res = await apiRequest(isEdit ? `/api/facilities/${state.selectedFacilityId}` : "/api/facilities", {
        method: isEdit ? "PATCH" : "POST",
        body: payload,
      });
      state.selectedFacilityId = res.facility.facility_id;
      showAlert(alertBox, isEdit ? "Facility updated successfully." : "Facility registered & awaiting admin verification.", "success");
      showToast(isEdit ? "Facility saved." : "Facility submitted for verification.", "success");
      await refreshFacilities();
    } catch (err) {
      const details = err.details ? " " + Object.values(err.details).join(" ") : "";
      showAlert(alertBox, `${err.message}${details}`, "error");
    } finally {
      setButtonLoading(btn, false);
    }
  });

  // Quick Capacity Update
  document.getElementById("quick-capacity-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.selectedFacilityId) {
      showToast("Select a facility first.", "error");
      return;
    }
    const btn = document.getElementById("qc-save-btn");
    setButtonLoading(btn, true, "Updating...");
    try {
      await apiRequest(`/api/facilities/${state.selectedFacilityId}/capacity`, {
        method: "PATCH",
        body: {
          total_capacity_tonnes: Number(document.getElementById("qc-total").value),
          available_capacity_tonnes: Number(document.getElementById("qc-avail").value),
        },
      });
      showToast("Capacity updated with live timestamp.", "success");
      await refreshFacilities();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setButtonLoading(btn, false);
    }
  });

  // Publish Delivery Slot
  document.getElementById("slot-create-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.selectedFacilityId) {
      showToast("Select a facility before publishing slots.", "error");
      return;
    }
    const alertBox = document.getElementById("slot-alert");
    const btn = document.getElementById("slot-save-btn");
    showAlert(alertBox, "");

    const payload = {
      slot_date: document.getElementById("slot-date").value,
      start_time: document.getElementById("slot-start").value,
      end_time: document.getElementById("slot-end").value,
      max_capacity_tonnes: Number(document.getElementById("slot-cap").value),
      notes: document.getElementById("slot-notes").value.trim(),
    };

    setButtonLoading(btn, true, "Publishing...");
    try {
      await apiRequest(`/api/facilities/${state.selectedFacilityId}/slots`, { method: "POST", body: payload });
      showAlert(alertBox, "Delivery slot published.", "success");
      showToast("Delivery slot published.", "success");
      document.getElementById("slot-notes").value = "";
      await loadSlots();
    } catch (err) {
      const details = err.details ? " " + Object.values(err.details).join(" ") : "";
      showAlert(alertBox, `${err.message}${details}`, "error");
    } finally {
      setButtonLoading(btn, false);
    }
  });
}
