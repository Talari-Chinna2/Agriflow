/**
 * Phase 2 — Farmer Dashboard Module
 * Features:
 *  - Full Farm Profile Editor with permission-based Browser Geolocation API + manual lat/lng
 *  - Mango-First & Multi-Crop Availability Requests (Create / List / Filter / Cancel)
 *  - Automatic Mango Harvest Urgency & Seasonal Guidance display
 *  - Verified Facilities Directory with crop compatibility, capacity & last-updated timestamps
 */

import { apiRequest } from "./api.js";
import { escapeHtml, formatDateTime, setButtonLoading, showAlert, showToast, verificationBadgeHtml } from "./ui.js";

let state = {
  crops: [],
  varieties: [],
  meta: null,
  farmer: null,
  requests: [],
  facilities: [],
};

function requestBrowserGps(latInputId, lngInputId, statusElId, btn) {
  const statusEl = document.getElementById(statusElId);
  if (!navigator.geolocation) {
    if (statusEl) statusEl.textContent = "Geolocation is not supported by this browser. Enter coordinates manually.";
    return;
  }
  setButtonLoading(btn, true, "Locating...");
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      document.getElementById(latInputId).value = pos.coords.latitude.toFixed(6);
      document.getElementById(lngInputId).value = pos.coords.longitude.toFixed(6);
      if (statusEl) statusEl.textContent = `GPS captured (±${Math.round(pos.coords.accuracy)} m).`;
      showToast("GPS coordinates captured with your permission.", "success", 2400);
      setButtonLoading(btn, false);
    },
    (err) => {
      const msg =
        err.code === 1
          ? "Location permission denied. You can enter coordinates manually."
          : "Unable to get GPS location right now. Please enter coordinates manually.";
      if (statusEl) statusEl.textContent = msg;
      showToast(msg, "error", 3200);
      setButtonLoading(btn, false);
    },
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

function getCropName(cropId) {
  const found = state.crops.find((c) => c.crop_id === cropId);
  return found ? found.name : cropId;
}

function populateDropdowns() {
  const cropSelect = document.getElementById("req-crop-id");
  const filterCrop = document.getElementById("filter-fac-crop");
  const varietySelect = document.getElementById("req-variety-select");
  const primaryCropSel = document.getElementById("fp-primary-crop");
  const gradeSel = document.getElementById("req-grade");
  const ripenessSel = document.getElementById("req-ripeness");
  const condSel = document.getElementById("req-condition");

  const cropOptions = state.crops
    .map((c) => `<option value="${escapeHtml(c.crop_id)}">${c.crop_id === "mango" ? "🥭 " : ""}${escapeHtml(c.name)} ${c.name_te ? `(${escapeHtml(c.name_te)})` : ""}</option>`)
    .join("");
  if (cropSelect) cropSelect.innerHTML = cropOptions;
  if (primaryCropSel) primaryCropSel.innerHTML = cropOptions;
  if (filterCrop) filterCrop.innerHTML = `<option value="">All Crops</option>${cropOptions}`;

  if (varietySelect) {
    varietySelect.innerHTML = state.varieties
      .map((v) => `<option value="${escapeHtml(v.name)}">${escapeHtml(v.name)} (${escapeHtml(v.shelf_life_days_min)}–${escapeHtml(v.shelf_life_days_max)}d shelf)</option>`)
      .join("");
  }

  if (state.meta) {
    if (gradeSel) {
      gradeSel.innerHTML = state.meta.quality_grades
        .map((g) => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`)
        .join("");
    }
    if (ripenessSel) {
      ripenessSel.innerHTML = state.meta.ripeness_stages
        .map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.label)}</option>`)
        .join("");
    }
    if (condSel) {
      condSel.innerHTML = state.meta.crop_conditions
        .map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`)
        .join("");
    }
  }

  // Mango primary varieties checkboxes in farm profile
  const varChecks = document.getElementById("fp-varieties-checks");
  if (varChecks) {
    const selected = new Set(state.farmer?.primary_varieties || []);
    varChecks.innerHTML = state.varieties
      .map(
        (v) => `
        <label class="check-chip">
          <input type="checkbox" name="fp_variety" value="${escapeHtml(v.name)}" ${selected.has(v.name) ? "checked" : ""} />
          <span>${escapeHtml(v.name)}</span>
        </label>`
      )
      .join("");
  }
}

function toggleMangoFields() {
  const cropId = document.getElementById("req-crop-id")?.value;
  const isMango = cropId === "mango";
  document.getElementById("req-mango-variety-wrap")?.classList.toggle("hidden", !isMango);
  document.getElementById("req-other-variety-wrap")?.classList.toggle("hidden", isMango);
  document.getElementById("req-ripeness-wrap")?.classList.toggle("hidden", !isMango);

  // Show handling/storage guidance from catalogue
  const guide = document.getElementById("req-crop-guidance");
  const crop = state.crops.find((c) => c.crop_id === cropId);
  if (guide && crop) {
    guide.innerHTML = `
      <strong>${escapeHtml(crop.name)} Guidance:</strong> ${escapeHtml(crop.handling_requirements)}
      <br /><strong>Storage:</strong> ${escapeHtml(crop.storage_requirements)} (${escapeHtml(crop.temperature_range_c || "Ambient")})
      <br /><strong>Compatible Facilities:</strong> ${escapeHtml((crop.compatible_facility_types || []).map((t) => t.replaceAll("_", " ")).join(", "))}
    `;
  }
}

function populateFarmerForm() {
  const f = state.farmer;
  if (!f) return;
  document.getElementById("fp-full-name").value = f.full_name || "";
  document.getElementById("fp-mobile").value = f.mobile_number || "";
  document.getElementById("fp-farm-name").value = f.farm_name || "";
  document.getElementById("fp-area").value = f.farm_area_acres ?? "";
  document.getElementById("fp-village").value = f.village || "";
  document.getElementById("fp-district").value = f.district || "";
  document.getElementById("fp-state").value = f.state || "Andhra Pradesh";
  document.getElementById("fp-primary-crop").value = f.primary_crop || "mango";
  document.getElementById("fp-notes").value = f.farm_notes || "";
  document.getElementById("fp-lat").value = f.location?.lat ?? "";
  document.getElementById("fp-lng").value = f.location?.lng ?? "";
  const statusEl = document.getElementById("fp-gps-status");
  if (statusEl && f.location) {
    statusEl.textContent = `Saved coordinates (${f.location.source || "manual"}): ${f.location.lat}, ${f.location.lng}`;
  }
}

function renderCropRequests() {
  const tbody = document.getElementById("farmer-requests-body");
  if (!tbody) return;
  if (!state.requests.length) {
    tbody.innerHTML = `<tr><td colspan="7" style="color:var(--slate-500);">No crop availability requests yet. Publish your first mango or multi-crop lot above!</td></tr>`;
    return;
  }

  tbody.innerHTML = state.requests
    .map((r) => {
      const urg = r.urgency || {};
      const urgBadge = `<span class="badge urgency-${escapeHtml(urg.level || "moderate")}">${escapeHtml((urg.level || "moderate").toUpperCase())} (${escapeHtml(urg.estimated_remaining_days ?? "—")}d)</span>`;
      const statusCls = r.status === "open" ? "badge-green" : r.status === "cancelled" ? "badge-red" : "badge-blue";
      return `
      <tr>
        <td>
          <strong>${r.crop_id === "mango" ? "🥭 " : ""}${escapeHtml(getCropName(r.crop_id))}</strong>
          <div style="font-size:0.8rem;color:var(--slate-500);">${escapeHtml(r.variety || "Standard")} · ${escapeHtml(r.quality_grade)}</div>
        </td>
        <td><strong>${escapeHtml(r.quantity_tonnes)} t</strong></td>
        <td>
          <div>Harvest: ${escapeHtml(r.harvest_date)}</div>
          <div style="font-size:0.8rem;color:var(--slate-500);">Deliver: ${escapeHtml(r.expected_delivery_date)}</div>
        </td>
        <td>${urgBadge}</td>
        <td><span class="badge ${statusCls}">${escapeHtml(r.status)}</span></td>
        <td style="font-size:0.78rem;color:var(--slate-500);">${r.season_info ? escapeHtml(r.season_info.season.toUpperCase()) : "—"}</td>
        <td>
          ${r.status === "open"
            ? `<button type="button" class="btn btn-danger btn-sm" data-cancel-req="${escapeHtml(r.request_id)}">Cancel</button>`
            : `<span style="font-size:0.8rem;color:var(--slate-500);">—</span>`}
        </td>
      </tr>`;
    })
    .join("");

  tbody.querySelectorAll("[data-cancel-req]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.cancelReq;
      if (!confirm("Cancel this crop availability request? History will be preserved.")) return;
      setButtonLoading(btn, true, "...");
      try {
        await apiRequest(`/api/crop-requests/${id}`, { method: "DELETE" });
        showToast("Crop request cancelled.", "success");
        await refreshRequests();
        window.dispatchEvent(new CustomEvent("mangoflow:requests-updated"));
      } catch (err) {
        showToast(err.message, "error");
        setButtonLoading(btn, false);
      }
    });
  });
}

function renderFacilitiesDirectory() {
  const grid = document.getElementById("farmer-facilities-grid");
  if (!grid) return;
  const cropFilter = document.getElementById("filter-fac-crop")?.value || "";
  const typeFilter = document.getElementById("filter-fac-type")?.value || "";

  const filtered = state.facilities.filter((f) => {
    if (cropFilter && !(f.accepted_crops || []).includes(cropFilter)) return false;
    if (typeFilter && f.facility_type !== typeFilter) return false;
    return true;
  });

  if (!filtered.length) {
    grid.innerHTML = `<div class="alert alert-info">No verified active facilities match those filters yet.</div>`;
    return;
  }

  grid.innerHTML = filtered
    .map((f) => {
      const ch = f.charges || {};
      const mandiRent = ch.mandi_rent_per_tonne ?? 200;
      const estBase = Number(ch.handling_per_tonne || 0) + Number(ch.processing_per_tonne || 0) + Number(mandiRent) + Number(ch.other_per_tonne || 0);
      return `
      <div class="entity-card">
        <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">
          <div>
            <strong style="color:var(--green-950);">${escapeHtml(f.name)}</strong>
            <div style="font-size:0.8rem;color:var(--slate-500);text-transform:capitalize;">${escapeHtml((f.facility_type || "").replaceAll("_", " "))}</div>
          </div>
          ${verificationBadgeHtml(f.verification_status)}
        </div>
        <div class="entity-meta">
          <div><strong>Capacity:</strong> ${escapeHtml(f.available_capacity_tonnes)} / ${escapeHtml(f.total_capacity_tonnes)} t available</div>
          <div><strong>Avg Wait:</strong> ~${escapeHtml(f.avg_waiting_time_mins ?? 0)} mins · Hours: ${escapeHtml(f.operating_hours || "—")}</div>
          <div><strong>Mandi Place Rent:</strong> ₹${escapeHtml(mandiRent)}/tonne · <strong>Total Est. Base:</strong> ₹${estBase}/t ${ch.storage_per_tonne_per_day ? `+ ₹${ch.storage_per_tonne_per_day}/t/day storage` : ""}</div>
          <div><strong>Location:</strong> ${escapeHtml(f.district || f.address)}</div>
          <div style="font-size:0.76rem;color:var(--slate-500);">Capacity updated: ${escapeHtml(formatDateTime(f.last_capacity_updated_at))}</div>
        </div>
        <div class="tag-row">
          ${(f.accepted_crops || []).map((c) => `<span class="badge badge-slate">${escapeHtml(getCropName(c))}</span>`).join("")}
        </div>
        ${(f.accepted_mango_varieties || []).length
          ? `<div style="font-size:0.78rem;color:var(--mango-700);"><strong>Mango Varieties:</strong> ${escapeHtml(f.accepted_mango_varieties.join(", "))}</div>`
          : ""}
      </div>`;
    })
    .join("");
}

async function refreshRequests() {
  const res = await apiRequest("/api/crop-requests");
  state.requests = res.requests || [];
  renderCropRequests();
}

export async function initFarmerPhase2() {
  if (document.body.dataset.role !== "farmer") return;

  try {
    const [metaRes, cropsRes, varRes, farmerRes, reqRes, facRes] = await Promise.all([
      apiRequest("/api/catalogue/meta", { auth: false }),
      apiRequest("/api/crops", { auth: false }),
      apiRequest("/api/mango-varieties", { auth: false }),
      apiRequest("/api/farmer/profile"),
      apiRequest("/api/crop-requests"),
      apiRequest("/api/facilities"),
    ]);

    state.meta = metaRes;
    state.crops = cropsRes.crops || [];
    state.varieties = varRes.varieties || [];
    state.farmer = farmerRes.farmer;
    state.requests = reqRes.requests || [];
    state.facilities = facRes.facilities || [];

    populateDropdowns();
    populateFarmerForm();
    toggleMangoFields();
    renderCropRequests();
    renderFacilitiesDirectory();

    // Default dates to today & tomorrow
    const todayIso = new Date().toISOString().slice(0, 10);
    const tomorrowIso = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const hInput = document.getElementById("req-harvest-date");
    const dInput = document.getElementById("req-delivery-date");
    if (hInput && !hInput.value) hInput.value = todayIso;
    if (dInput && !dInput.value) dInput.value = tomorrowIso;
  } catch (err) {
    showToast(`Phase 2 load error: ${err.message}`, "error", 4500);
    return;
  }

  document.getElementById("req-crop-id")?.addEventListener("change", toggleMangoFields);
  document.getElementById("filter-fac-crop")?.addEventListener("change", renderFacilitiesDirectory);
  document.getElementById("filter-fac-type")?.addEventListener("change", renderFacilitiesDirectory);

  document.getElementById("fp-gps-btn")?.addEventListener("click", (e) => {
    requestBrowserGps("fp-lat", "fp-lng", "fp-gps-status", e.currentTarget);
  });

  // Save Farm Profile
  document.getElementById("farmer-profile-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const alertBox = document.getElementById("fp-alert");
    const btn = document.getElementById("fp-save-btn");
    showAlert(alertBox, "");

    const latVal = document.getElementById("fp-lat").value.trim();
    const lngVal = document.getElementById("fp-lng").value.trim();
    const varieties = [...document.querySelectorAll('input[name="fp_variety"]:checked')].map((el) => el.value);

    const payload = {
      full_name: document.getElementById("fp-full-name").value.trim(),
      mobile_number: document.getElementById("fp-mobile").value.trim(),
      farm_name: document.getElementById("fp-farm-name").value.trim(),
      farm_area_acres: document.getElementById("fp-area").value.trim() || null,
      village: document.getElementById("fp-village").value.trim(),
      district: document.getElementById("fp-district").value.trim(),
      state: document.getElementById("fp-state").value.trim(),
      primary_crop: document.getElementById("fp-primary-crop").value,
      primary_varieties: varieties,
      farm_notes: document.getElementById("fp-notes").value.trim(),
      location: latVal && lngVal ? { lat: Number(latVal), lng: Number(lngVal), source: "manual" } : null,
    };

    setButtonLoading(btn, true, "Saving...");
    try {
      const res = await apiRequest("/api/farmer/profile", { method: "PUT", body: payload });
      state.farmer = res.farmer;
      showAlert(alertBox, "Farm profile and location saved.", "success");
      showToast("Farm profile saved.", "success");
    } catch (err) {
      showAlert(alertBox, err.message, "error");
    } finally {
      setButtonLoading(btn, false);
    }
  });

  // Create Crop Availability Request
  document.getElementById("crop-request-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const alertBox = document.getElementById("req-alert");
    const btn = document.getElementById("req-submit-btn");
    showAlert(alertBox, "");

    const cropId = document.getElementById("req-crop-id").value;
    const isMango = cropId === "mango";
    const variety = isMango
      ? document.getElementById("req-variety-select").value
      : document.getElementById("req-variety-other").value.trim();

    const payload = {
      crop_id: cropId,
      variety,
      quantity_tonnes: Number(document.getElementById("req-qty").value),
      harvest_date: document.getElementById("req-harvest-date").value,
      expected_delivery_date: document.getElementById("req-delivery-date").value,
      quality_grade: document.getElementById("req-grade").value,
      ripeness: isMango ? document.getElementById("req-ripeness").value : null,
      crop_condition: document.getElementById("req-condition").value,
      processing_requirements: document.getElementById("req-processing").value.trim(),
      storage_requirements: document.getElementById("req-storage").value.trim(),
      notes: document.getElementById("req-notes").value.trim(),
    };

    setButtonLoading(btn, true, "Publishing...");
    try {
      const res = await apiRequest("/api/crop-requests", { method: "POST", body: payload });
      showAlert(
        alertBox,
        `Request created (${res.request.urgency.level.toUpperCase()} urgency). Status is 'open' — no binding booking was created.`,
        "success"
      );
      showToast("Crop availability request published!", "success");
      e.target.reset();
      const todayIso = new Date().toISOString().slice(0, 10);
      const tomorrowIso = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      const hIn = document.getElementById("req-harvest-date");
      const dIn = document.getElementById("req-delivery-date");
      if (hIn) hIn.value = todayIso;
      if (dIn) dIn.value = tomorrowIso;
      toggleMangoFields();
      await refreshRequests();
      window.dispatchEvent(new CustomEvent("mangoflow:requests-updated"));
    } catch (err) {
      const details = err.details ? " " + Object.values(err.details).join(" ") : "";
      showAlert(alertBox, `${err.message}${details}`, "error");
    } finally {
      setButtonLoading(btn, false);
    }
  });
}
