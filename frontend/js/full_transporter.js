/**
 * Complete Transporter Workflows (Phase 5):
 *  - Register & manage vehicles, carrying capacity, service areas, charges, availability & GPS opt-in
 *  - Accept / Reject linked transport requests
 *  - Advance deliveries across all 8 required tracking stages with timestamps
 *  - Share GPS location (only when permission enabled), record Proof-of-Pickup & Proof-of-Delivery
 */

import { apiRequest } from "./api.js";
import { escapeHtml, setButtonLoading, showAlert, showToast, verificationBadgeHtml } from "./ui.js";

const STAGES = [
  "Transport Requested",
  "Transporter Assigned",
  "Vehicle Approaching Pickup",
  "Crop Picked Up",
  "In Transit",
  "Arrived at Facility",
  "Unloading / Weighing",
  "Delivery Completed",
];

let tState = {
  vehicles: [],
  jobs: [],
  deliveries: [],
};

async function loadTransporterData() {
  const [vehRes, jobRes, dlvRes] = await Promise.all([
    apiRequest("/api/transporters?mine=true"),
    apiRequest("/api/transport-bookings"),
    apiRequest("/api/deliveries"),
  ]);
  tState.vehicles = vehRes.transporters || [];
  tState.jobs = jobRes.transport_bookings || [];
  tState.deliveries = dlvRes.deliveries || [];
  renderFleet();
  renderJobsAndDeliveries();
}

function renderFleet() {
  const grid = document.getElementById("trn-fleet-grid");
  if (!grid) return;
  if (!tState.vehicles.length) {
    grid.innerHTML = `<div class="alert alert-info">No vehicles registered yet. Add one below!</div>`;
    return;
  }
  grid.innerHTML = tState.vehicles
    .map(
      (v) => `
      <div class="entity-card">
        <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">
          <div>
            <strong>${escapeHtml(v.company_name)}</strong>
            <div style="font-size:0.8rem;color:var(--slate-500);">${escapeHtml(v.vehicle_type)} · ${escapeHtml(v.vehicle_registration)}</div>
          </div>
          ${verificationBadgeHtml(v.verification_status)}
        </div>
        <div class="entity-meta">
          <div><strong>Capacity:</strong> ${escapeHtml(v.carrying_capacity_tonnes)} tonnes</div>
          <div><strong>Rates:</strong> ₹${escapeHtml(v.base_charge_inr)} base + ₹${escapeHtml(v.rate_per_km)}/km</div>
          <div><strong>Service Areas:</strong> ${escapeHtml((v.service_areas || []).join(", "))}</div>
          <div><strong>Status:</strong> <span class="badge ${v.is_available ? "badge-green" : "badge-slate"}">${v.is_available ? "Available" : "Unavailable"}</span></div>
        </div>
        <div class="inline-actions">
          <button type="button" class="btn btn-outline btn-sm" data-toggle-avail="${escapeHtml(v.transporter_id)}" data-val="${v.is_available ? "false" : "true"}">
            Mark ${v.is_available ? "Busy" : "Available"}
          </button>
          <button type="button" class="btn btn-outline btn-sm" data-toggle-gps="${escapeHtml(v.transporter_id)}" data-val="${v.gps_sharing_enabled ? "false" : "true"}">
            GPS Sharing: ${v.gps_sharing_enabled ? "ON" : "OFF"}
          </button>
        </div>
      </div>`
    )
    .join("");

  grid.querySelectorAll("[data-toggle-avail]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await apiRequest(`/api/transporters/${btn.dataset.toggleAvail}`, {
        method: "PATCH",
        body: { is_available: btn.dataset.val === "true" },
      });
      showToast("Availability updated.", "success");
      await loadTransporterData();
    });
  });
  grid.querySelectorAll("[data-toggle-gps]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await apiRequest(`/api/transporters/${btn.dataset.toggleGps}`, {
        method: "PATCH",
        body: { gps_sharing_enabled: btn.dataset.val === "true" },
      });
      showToast("GPS sharing preference updated.", "success");
      await loadTransporterData();
    });
  });
}

function renderJobsAndDeliveries() {
  const jBody = document.getElementById("trn-jobs-body");
  if (jBody) {
    jBody.innerHTML = tState.jobs.length
      ? tState.jobs.map((j) => `
        <tr>
          <td><strong>${escapeHtml(j.booking_ref)}</strong></td>
          <td>${escapeHtml(j.pickup_address || "Farm")} → <strong>${escapeHtml(j.facility_name)}</strong></td>
          <td>${escapeHtml(j.load_tonnes)}t · ₹${Number(j.estimated_charge_inr || 0).toLocaleString()}</td>
          <td><span class="badge ${j.status === "accepted" || j.status === "completed" ? "badge-green" : j.status === "rejected" || j.status === "cancelled" ? "badge-red" : "badge-mango"}">${escapeHtml(j.status)}</span></td>
          <td>
            ${j.status === "requested"
              ? `<div class="inline-actions">
                  <button type="button" class="btn btn-primary btn-sm" data-job-resp="${escapeHtml(j.transport_booking_id)}" data-dec="accepted">Accept</button>
                  <button type="button" class="btn btn-danger btn-sm" data-job-resp="${escapeHtml(j.transport_booking_id)}" data-dec="rejected">Reject</button>
                </div>` : "—"}
          </td>
        </tr>`).join("")
      : `<tr><td colspan="5" style="color:var(--slate-500);">No transport requests received yet.</td></tr>`;

    jBody.querySelectorAll("[data-job-resp]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await apiRequest(`/api/transport-bookings/${btn.dataset.jobResp}/respond`, {
            method: "POST",
            body: { decision: btn.dataset.dec },
          });
          showToast(`Transport job ${btn.dataset.dec}.`, "success");
          await loadTransporterData();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
  }

  const dWrap = document.getElementById("trn-deliveries-wrap");
  if (dWrap) {
    dWrap.innerHTML = tState.deliveries.length
      ? tState.deliveries.map((d) => {
        const idx = d.current_status === "Cancelled" ? -1 : Number(d.stage_index || 0);
        const nextStage = idx >= 0 && idx < STAGES.length - 1 ? STAGES[idx + 1] : null;
        return `
        <div class="panel" style="margin-bottom:12px;">
          <div class="panel-header" style="margin-bottom:6px;">
            <strong>${escapeHtml(d.booking_ref)} · ${escapeHtml(d.vehicle_registration)} (${escapeHtml(d.load_tonnes)}t → ${escapeHtml(d.facility_name)})</strong>
            <span class="badge ${d.current_status === "Delivery Completed" ? "badge-green" : "badge-mango"}">${escapeHtml(d.current_status)}</span>
          </div>
          <div class="stage-stepper">
            ${STAGES.map((st, i) => `<div class="stage-step ${i < idx ? "done" : i === idx ? "current" : ""}">${i + 1}. ${escapeHtml(st)}</div>`).join("")}
          </div>
          <div class="inline-actions">
            ${nextStage && d.current_status !== "Cancelled"
              ? `<button type="button" class="btn btn-primary btn-sm" data-advance="${escapeHtml(d.delivery_id)}" data-stage="${escapeHtml(nextStage)}">Advance → ${escapeHtml(nextStage)}</button>` : ""}
            <button type="button" class="btn btn-mango btn-sm" data-proof="${escapeHtml(d.delivery_id)}" data-ptype="pickup">Record Pickup Proof</button>
            <button type="button" class="btn btn-outline btn-sm" data-proof="${escapeHtml(d.delivery_id)}" data-ptype="delivery">Record Delivery Proof</button>
            <button type="button" class="btn btn-outline btn-sm" data-share-gps="${escapeHtml(d.delivery_id)}">📍 Share GPS</button>
          </div>
        </div>`;
      }).join("")
      : `<div style="color:var(--slate-500);font-size:0.88rem;">No active deliveries yet.</div>`;

    dWrap.querySelectorAll("[data-advance]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await apiRequest(`/api/deliveries/${btn.dataset.advance}/status`, {
            method: "PATCH",
            body: { status: btn.dataset.stage },
          });
          showToast(`Updated to ${btn.dataset.stage}!`, "success");
          await loadTransporterData();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    dWrap.querySelectorAll("[data-proof]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const person = prompt(`Name of verifying person for ${btn.dataset.ptype} proof:`) || "Verified";
        const weight = prompt("Measured weight in tonnes:") || "";
        try {
          await apiRequest(`/api/deliveries/${btn.dataset.proof}/proof`, {
            method: "POST",
            body: { proof_type: btn.dataset.ptype, verified_person: person, weight_tonnes: weight || undefined },
          });
          showToast(`Proof of ${btn.dataset.ptype} recorded.`, "success");
          await loadTransporterData();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    dWrap.querySelectorAll("[data-share-gps]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!navigator.geolocation) {
          showToast("Geolocation unavailable in this browser.", "error");
          return;
        }
        navigator.geolocation.getCurrentPosition(
          async (pos) => {
            await apiRequest(`/api/deliveries/${btn.dataset.shareGps}/location`, {
              method: "PATCH",
              body: {
                gps_sharing_enabled: true,
                location: { lat: pos.coords.latitude, lng: pos.coords.longitude, source: "gps" },
              },
            });
            showToast("Live GPS coordinates shared with farmer & facility.", "success");
            await loadTransporterData();
          },
          () => showToast("Location permission denied.", "error")
        );
      });
    });
  }
}

export async function initTransporterFull() {
  if (document.body.dataset.role !== "transporter") return;
  try {
    await loadTransporterData();
  } catch (err) {
    showToast(`Transporter module notice: ${err.message}`, "error");
  }

  document.getElementById("trn-add-vehicle-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const alertBox = document.getElementById("trn-veh-alert");
    const btn = document.getElementById("trn-veh-btn");
    showAlert(alertBox, "");
    const payload = {
      company_name: document.getElementById("tv-company").value.trim(),
      vehicle_type: document.getElementById("tv-type").value,
      vehicle_registration: document.getElementById("tv-reg").value.trim(),
      carrying_capacity_tonnes: Number(document.getElementById("tv-cap").value),
      base_charge_inr: Number(document.getElementById("tv-base").value || 600),
      rate_per_km: Number(document.getElementById("tv-rate").value || 20),
      service_areas: document.getElementById("tv-areas").value.trim(),
    };
    setButtonLoading(btn, true, "Adding...");
    try {
      await apiRequest("/api/transporters", { method: "POST", body: payload });
      showAlert(alertBox, "Vehicle added and submitted for admin verification.", "success");
      e.target.reset();
      await loadTransporterData();
    } catch (err) {
      showAlert(alertBox, err.message, "error");
    } finally {
      setButtonLoading(btn, false);
    }
  });
}
