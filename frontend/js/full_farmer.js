/**
 * Complete Farmer Workflows (Phases 3–6):
 *  - Smart Facility Matching with configurable scoring weights (0.35×C + 0.25×D + 0.20×W + 0.20×T)
 *  - Interactive Route Map (Google Maps JS API or SVG fallback)
 *  - Transparent Cost Estimator (estimated vs verified offer)
 *  - 1-Click Transactional Slot Booking & Farmer-Approved Load Splitting
 *  - Facility-to-Farmer Procurement Offers (Accept / Reject)
 *  - Bookings Lifecycle (Accept Alternative, Cancel with reason, Review Facility)
 *  - Linked Transport Discovery, Booking, 8-Stage Delivery Tracker & Review Transporter
 */

import { apiRequest } from "./api.js";
import { renderRouteMap } from "./maps.js";
import { promptAndSubmitReview } from "./notifications_ui.js";
import { escapeHtml, formatDateTime, setButtonLoading, showAlert, showToast, verificationBadgeHtml } from "./ui.js";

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

let fState = {
  requests: [],
  facilities: [],
  lastMatch: null,
  selectedMapFacId: null,
  bookings: [],
  offers: [],
  transporters: [],
  deliveries: [],
};

function renderScoreBar(label, val) {
  const num = Number(val || 0);
  return `
    <div class="score-bar-row">
      <span>${escapeHtml(label)}</span>
      <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, Math.max(0, num))}%;"></div></div>
      <strong style="text-align:right;">${num.toFixed(0)}</strong>
    </div>`;
}

function renderMatchResults() {
  const out = document.getElementById("farmer-match-results");
  const mapEl = document.getElementById("farmer-route-map");
  const splitBox = document.getElementById("farmer-split-proposal-box");
  if (!out || !fState.lastMatch) return;

  const data = fState.lastMatch;
  const recs = data.recommendations || [];
  const cr = data.crop_request || {};

  renderRouteMap(mapEl, cr.location, recs, fState.selectedMapFacId);

  if (!recs.length) {
    out.innerHTML = `<div class="alert alert-mango">No single verified facility can accept the full <strong>${escapeHtml(data.quantity_tonnes)}t</strong> lot right now. Check the Load Split proposal below!</div>`;
  } else {
    out.innerHTML = `<div class="entity-grid">
      ${recs.map((r) => {
        const ce = r.cost_estimate || {};
        const badges = (r.categories || []).map((cat) => `<span class="badge ${cat === "Best Overall" ? "badge-green" : "badge-mango"}">${escapeHtml(cat)}</span>`).join(" ");
        return `
        <div class="entity-card ${fState.selectedMapFacId === r.facility_id ? "selected" : ""}">
          <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">
            <div>
              <strong style="color:var(--green-950);">${escapeHtml(r.facility_name)}</strong>
              <div style="font-size:0.78rem;color:var(--slate-500);text-transform:capitalize;">${escapeHtml((r.facility_type || "").replaceAll("_", " "))}</div>
            </div>
            <div style="text-align:right;">
              <div class="score-big">${escapeHtml(r.scores.overall)}</div>
              <div style="font-size:0.68rem;color:var(--slate-500);">SCORE / 100</div>
            </div>
          </div>
          <div class="tag-row">${badges} ${verificationBadgeHtml(r.verification_status)}</div>
          <div>
            ${renderScoreBar("Capacity (C)", r.scores.capacity)}
            ${renderScoreBar("Distance (D)", r.scores.distance)}
            ${renderScoreBar("Wait Time (W)", r.scores.waiting_time)}
            ${renderScoreBar("Total Cost (T)", r.scores.total_cost)}
          </div>
          <div class="cost-box">
            <strong>Est. Logistics Cost: ₹${Number(ce.total_estimated_cost || 0).toLocaleString()}</strong>
            <span class="badge badge-slate" style="margin-left:4px;">${ce.is_estimate ? "Estimated" : "Confirmed"}</span>
            <div>Transport: ₹${Number(ce.transportation_cost || 0).toLocaleString()} · Mandi Rent: ₹${Number(ce.mandi_rent_charges || 0).toLocaleString()} (₹${escapeHtml(ce.mandi_rent_per_tonne ?? 200)}/t) · Handling: ₹${Number(ce.handling_charges || 0).toLocaleString()} · Proc: ₹${Number(ce.processing_charges || 0).toLocaleString()} · Storage: ₹${Number(ce.storage_charges || 0).toLocaleString()}</div>
            ${ce.expected_crop_value != null
              ? `<div style="color:var(--green-900);font-weight:700;">Verified Offer Value: ₹${Number(ce.expected_crop_value).toLocaleString()} · Est. Net: ₹${Number(ce.estimated_net_amount).toLocaleString()}</div>`
              : `<div style="color:var(--slate-500);font-size:0.75rem;">${escapeHtml(ce.price_disclaimer || "")}</div>`}
          </div>
          <div style="font-size:0.8rem;color:var(--slate-700);">
            <strong>Road:</strong> ~${escapeHtml(r.distance.distance_km)} km (${escapeHtml(r.distance.travel_time_mins)} min) <span style="color:var(--slate-500);">[${escapeHtml(r.distance.source)}]</span><br/>
            <strong>Slot:</strong> ${escapeHtml(r.recommended_slot?.slot_date)} (${escapeHtml(r.recommended_slot?.start_time)}–${escapeHtml(r.recommended_slot?.end_time)}) · <strong>Wait:</strong> ~${escapeHtml(r.avg_waiting_time_mins)}m<br/>
            <strong>Updated:</strong> ${escapeHtml(formatDateTime(r.last_capacity_updated_at))}
          </div>
          <div class="inline-actions">
            <button type="button" class="btn btn-primary btn-sm" data-book-fac="${escapeHtml(r.facility_id)}" data-slot-id="${escapeHtml(r.recommended_slot?.slot_id)}">Book This Slot</button>
            <button type="button" class="btn btn-outline btn-sm" data-focus-map="${escapeHtml(r.facility_id)}">Show Route</button>
          </div>
        </div>`;
      }).join("")}
    </div>`;

    out.querySelectorAll("[data-focus-map]").forEach((btn) => {
      btn.addEventListener("click", () => {
        fState.selectedMapFacId = btn.dataset.focusMap;
        renderMatchResults();
      });
    });

    out.querySelectorAll("[data-book-fac]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const fid = btn.dataset.bookFac;
        const sid = btn.dataset.slotId;
        if (!confirm(`Reserve ${data.quantity_tonnes}t slot at this facility (30-min atomic hold awaiting facility confirmation)?`)) return;
        setButtonLoading(btn, true, "Booking...");
        try {
          const res = await apiRequest("/api/bookings", {
            method: "POST",
            body: { request_id: data.request_id, facility_id: fid, slot_id: sid, quantity_tonnes: data.quantity_tonnes },
          });
          showToast(`Booking ${res.booking.booking_ref} created! Showing your bookings.`, "success", 3800);
          await refreshFarmerOps();
          document.querySelector('.side-link[data-section="bookings"]')?.click();
        } catch (err) {
          showToast(err.message, "error", 4500);
        } finally {
          setButtonLoading(btn, false);
        }
      });
    });
  }

  // Filtered-out transparency list
  const filtBox = document.getElementById("farmer-filtered-list");
  if (filtBox) {
    const flt = data.filtered_out || [];
    filtBox.innerHTML = flt.length
      ? flt.map((x) => `<div style="font-size:0.82rem;color:var(--slate-500);">• <strong>${escapeHtml(x.name)}</strong>: ${escapeHtml((x.reasons || []).join("; "))}</div>`).join("")
      : `<div style="font-size:0.82rem;color:var(--slate-500);">All verified facilities passed mandatory compatibility checks.</div>`;
  }

  // Farmer-Approved Load Splitting Card
  if (splitBox) {
    const sp = data.split_proposal;
    if (sp && sp.is_viable) {
      splitBox.classList.remove("hidden");
      splitBox.innerHTML = `
        <div class="split-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong style="color:var(--mango-700);font-size:1rem;">✂️ Alternative Load Split Proposal (${escapeHtml(sp.allocations.map((a) => `${a.allocated_tonnes}t`).join(" + "))})</strong>
            <span class="badge badge-mango">Requires Explicit Farmer Approval</span>
          </div>
          <p style="font-size:0.84rem;color:var(--slate-700);margin:6px 0 12px;">${escapeHtml(sp.note)}</p>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Facility</th><th>Allocated</th><th>Slot</th><th>Road Dist</th><th>Est. Cost</th></tr></thead>
              <tbody>
                ${sp.allocations.map((a) => `
                  <tr>
                    <td><strong>${escapeHtml(a.facility_name)}</strong></td>
                    <td><strong>${escapeHtml(a.allocated_tonnes)} t</strong></td>
                    <td>${escapeHtml(a.slot?.slot_date)} ${escapeHtml(a.slot?.start_time)}–${escapeHtml(a.slot?.end_time)}</td>
                    <td>~${escapeHtml(a.distance?.distance_km)} km</td>
                    <td>₹${Number(a.cost_estimate?.total_estimated_cost || 0).toLocaleString()}</td>
                  </tr>`).join("")}
              </tbody>
            </table>
          </div>
          <div style="margin-top:12px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div style="font-size:0.88rem;"><strong>Combined Est. Cost: ₹${Number(sp.combined_estimated_cost || 0).toLocaleString()}</strong> · Total Road: ~${escapeHtml(sp.combined_road_distance_km)} km</div>
            <div class="inline-actions">
              <button id="approve-split-btn" type="button" class="btn btn-primary btn-sm">Approve &amp; Reserve Split Load</button>
              <button id="reject-split-btn" type="button" class="btn btn-outline btn-sm">Reject Proposal</button>
            </div>
          </div>
        </div>`;

      splitBox.querySelector("#approve-split-btn")?.addEventListener("click", async (e) => {
        const btn = e.currentTarget;
        setButtonLoading(btn, true, "Reserving...");
        try {
          const res = await apiRequest(`/api/crop-requests/${data.request_id}/split-approve`, {
            method: "POST",
            body: {
              farmer_approved: true,
              allocations: sp.allocations.map((a) => ({
                facility_id: a.facility_id,
                slot_id: a.slot.slot_id,
                allocated_tonnes: a.allocated_tonnes,
              })),
            },
          });
          showToast(res.message, "success", 4200);
          splitBox.classList.add("hidden");
          await refreshFarmerOps();
        } catch (err) {
          showToast(err.message, "error", 4500);
          setButtonLoading(btn, false);
        }
      });
      splitBox.querySelector("#reject-split-btn")?.addEventListener("click", () => {
        splitBox.classList.add("hidden");
        showToast("Split proposal rejected. No capacity was reserved.", "info");
      });
    } else {
      splitBox.classList.add("hidden");
      splitBox.innerHTML = "";
    }
  }
}

function renderOffers() {
  const tbody = document.getElementById("farmer-offers-body");
  if (!tbody) return;
  if (!fState.offers.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:var(--slate-500);">No procurement offers from facilities yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = fState.offers
    .map(
      (o) => `
      <tr>
        <td><strong>${escapeHtml(o.facility_name)}</strong> ${o.facility_verified ? verificationBadgeHtml("verified") : ""}</td>
        <td>${escapeHtml(o.offered_quantity_tonnes)}t ${escapeHtml(o.variety || o.crop_id)}</td>
        <td><strong>₹${Number(o.offered_price_per_tonne || 0).toLocaleString()}/t</strong> <span style="font-size:0.75rem;color:var(--slate-500);">(${o.is_binding ? "Accepted" : "Non-binding"})</span></td>
        <td><span class="badge ${o.status === "accepted" ? "badge-green" : o.status === "rejected" ? "badge-red" : "badge-mango"}">${escapeHtml(o.status)}</span></td>
        <td>
          ${o.status === "offer_sent"
            ? `<div class="inline-actions">
                <button type="button" class="btn btn-primary btn-sm" data-offer-resp="${escapeHtml(o.match_id)}" data-dec="accepted">Accept</button>
                <button type="button" class="btn btn-danger btn-sm" data-offer-resp="${escapeHtml(o.match_id)}" data-dec="rejected">Reject</button>
              </div>`
            : "—"}
        </td>
      </tr>`
    )
    .join("");

  tbody.querySelectorAll("[data-offer-resp]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/matches/offers/${btn.dataset.offerResp}/respond`, {
          method: "POST",
          body: { decision: btn.dataset.dec },
        });
        showToast(`Offer ${btn.dataset.dec}.`, "success");
        await refreshFarmerOps();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });
}

function renderBookings() {
  const tbody = document.getElementById("farmer-bookings-body");
  const bkSelect = document.getElementById("tb-booking-select");
  if (bkSelect) {
    const active = fState.bookings.filter((b) => ["pending_confirmation", "confirmed"].includes(b.status));
    bkSelect.innerHTML = active.length
      ? active.map((b) => `<option value="${escapeHtml(b.booking_id)}" data-qty="${escapeHtml(b.quantity_tonnes)}" data-dist="${escapeHtml(b.distance?.distance_km || 25)}">${escapeHtml(b.booking_ref)} — ${escapeHtml(b.facility_name)} (${escapeHtml(b.quantity_tonnes)}t)</option>`).join("")
      : `<option value="">Create a facility booking first</option>`;
  }
  if (!tbody) return;
  if (!fState.bookings.length) {
    tbody.innerHTML = `<tr><td colspan="6" style="color:var(--slate-500);">No facility bookings yet. Use 'Facility Matches & Map' to book a slot.</td></tr>`;
    return;
  }
  tbody.innerHTML = fState.bookings
    .map((b) => {
      const stCls = b.status === "confirmed" || b.status === "completed" ? "badge-green" : b.status === "rejected" || b.status === "cancelled" || b.status === "expired" ? "badge-red" : "badge-mango";
      return `
      <tr>
        <td>
          <strong>${escapeHtml(b.booking_ref)}</strong>
          ${b.is_split_child ? `<div><span class="badge badge-blue">Split Child</span></div>` : ""}
        </td>
        <td>
          <strong>${escapeHtml(b.facility_name)}</strong>
          <div style="font-size:0.78rem;color:var(--slate-500);">${escapeHtml(b.slot_date)} · ${escapeHtml(b.slot_time)}</div>
        </td>
        <td>${escapeHtml(b.quantity_tonnes)}t ${escapeHtml(b.variety || b.crop_id)}</td>
        <td>₹${Number(b.cost_estimate?.total_estimated_cost || 0).toLocaleString()}</td>
        <td>
          <span class="badge ${stCls}">${escapeHtml(b.status.replaceAll("_", " "))}</span>
          ${b.hold_expires_at && b.status === "pending_confirmation"
            ? `<div style="font-size:0.72rem;color:var(--slate-500);">Hold till ${escapeHtml(formatDateTime(b.hold_expires_at))}</div>` : ""}
        </td>
        <td>
          <div class="inline-actions">
            ${b.status === "alternative_proposed"
              ? `<button type="button" class="btn btn-primary btn-sm" data-acc-alt="${escapeHtml(b.booking_id)}">Accept Alt Slot</button>` : ""}
            ${["pending_confirmation", "confirmed", "alternative_proposed"].includes(b.status)
              ? `<button type="button" class="btn btn-danger btn-sm" data-cancel-bk="${escapeHtml(b.booking_id)}">Cancel</button>` : ""}
            ${["confirmed", "completed"].includes(b.status)
              ? `<button type="button" class="btn btn-outline btn-sm" data-rev-fac="${escapeHtml(b.facility_id)}" data-rev-name="${escapeHtml(b.facility_name)}">★ Review</button>` : ""}
          </div>
        </td>
      </tr>`;
    })
    .join("");

  tbody.querySelectorAll("[data-acc-alt]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/bookings/${btn.dataset.accAlt}/accept-alternative`, { method: "POST" });
        showToast("Alternative slot accepted & confirmed!", "success");
        await refreshFarmerOps();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });

  tbody.querySelectorAll("[data-cancel-bk]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const reason = prompt("Reason for cancelling booking (capacity will be released):") || "Changed harvest schedule";
      try {
        await apiRequest(`/api/bookings/${btn.dataset.cancelBk}/cancel`, { method: "POST", body: { reason } });
        showToast("Booking cancelled and capacity released.", "success");
        await refreshFarmerOps();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });

  tbody.querySelectorAll("[data-rev-fac]").forEach((btn) => {
    btn.addEventListener("click", () => promptAndSubmitReview("facility", btn.dataset.revFac, btn.dataset.revName));
  });
}

function renderTransportersAndDeliveries() {
  const tGrid = document.getElementById("farmer-transporters-grid");
  const dWrap = document.getElementById("farmer-deliveries-wrap");

  if (tGrid) {
    if (!fState.transporters.length) {
      tGrid.innerHTML = `<div class="alert alert-info">No verified available transporters match.</div>`;
    } else {
      tGrid.innerHTML = fState.transporters
        .map(
          (t) => `
          <div class="entity-card">
            <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">
              <div>
                <strong>${escapeHtml(t.company_name)}</strong>
                <div style="font-size:0.8rem;color:var(--slate-500);">${escapeHtml(t.vehicle_type)} · ${escapeHtml(t.vehicle_registration)}</div>
              </div>
              ${verificationBadgeHtml(t.verification_status)}
            </div>
            <div class="entity-meta">
              <div><strong>Capacity:</strong> ${escapeHtml(t.carrying_capacity_tonnes)} tonnes</div>
              <div><strong>Est. Trip Cost:</strong> ₹${Number(t.estimated_trip_charge_inr || 0).toLocaleString()} <span style="font-size:0.75rem;color:var(--slate-500);">(₹${t.base_charge_inr} base + ₹${t.rate_per_km}/km)</span></div>
              <div><strong>Areas:</strong> ${escapeHtml((t.service_areas || []).join(", "))}</div>
              ${t.average_rating ? `<div class="star-rating">★ ${escapeHtml(t.average_rating)} (${escapeHtml(t.review_count)} reviews)</div>` : ""}
            </div>
            <button type="button" class="btn btn-primary btn-sm" data-book-trn="${escapeHtml(t.transporter_id)}">Book Transporter for Selected Facility Booking</button>
          </div>`
        )
        .join("");

      tGrid.querySelectorAll("[data-book-trn]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const bkId = document.getElementById("tb-booking-select")?.value;
          if (!bkId) {
            showToast("Select an active facility booking first (transport must link to a facility booking).", "error");
            return;
          }
          setButtonLoading(btn, true, "Requesting...");
          try {
            await apiRequest("/api/transport-bookings", {
              method: "POST",
              body: { booking_id: bkId, transporter_id: btn.dataset.bookTrn },
            });
            showToast("Transport booking requested and linked!", "success");
            await refreshFarmerOps();
          } catch (err) {
            showToast(err.message, "error", 4200);
          } finally {
            setButtonLoading(btn, false);
          }
        });
      });
    }
  }

  if (dWrap) {
    if (!fState.deliveries.length) {
      dWrap.innerHTML = `<div style="color:var(--slate-500);font-size:0.88rem;">No active deliveries yet. Book a transporter above to start 8-stage tracking.</div>`;
    } else {
      dWrap.innerHTML = fState.deliveries
        .map((d) => {
          const idx = d.current_status === "Cancelled" ? -1 : Number(d.stage_index || 0);
          return `
          <div class="panel" style="margin-bottom:12px;">
            <div class="panel-header" style="margin-bottom:6px;">
              <strong>${escapeHtml(d.booking_ref)} → ${escapeHtml(d.facility_name)} (${escapeHtml(d.load_tonnes)}t)</strong>
              <span class="badge ${d.current_status === "Delivery Completed" ? "badge-green" : d.current_status === "Cancelled" ? "badge-red" : "badge-mango"}">${escapeHtml(d.current_status)}</span>
            </div>
            <div style="font-size:0.82rem;color:var(--slate-500);">Vehicle: ${escapeHtml(d.vehicle_registration)} · ETA: ${escapeHtml(d.eta_minutes ?? "—")} mins ${d.current_location ? `· Live GPS: ${d.current_location.lat}, ${d.current_location.lng}` : ""}</div>
            <div class="stage-stepper">
              ${STAGES.map((st, i) => `<div class="stage-step ${i < idx ? "done" : i === idx ? "current" : ""}">${i + 1}. ${escapeHtml(st)}</div>`).join("")}
            </div>
            <div class="inline-actions" style="justify-content:space-between;">
              <span style="font-size:0.78rem;color:var(--slate-500);">
                ${d.pickup_proof ? `Pickup Proof: ${escapeHtml(d.pickup_proof.reference_no)} (${d.pickup_proof.weight_tonnes}t)` : "Pickup proof pending"} ·
                ${d.delivery_proof ? `Delivery Proof: ${escapeHtml(d.delivery_proof.reference_no)} (${d.delivery_proof.weight_tonnes}t)` : "Delivery proof pending"}
              </span>
              ${d.current_status === "Delivery Completed"
                ? `<button type="button" class="btn btn-outline btn-sm" data-rev-trn="${escapeHtml(d.transporter_id)}" data-rev-name="${escapeHtml(d.vehicle_registration)}">★ Review Transporter</button>` : ""}
            </div>
          </div>`;
        })
        .join("");

      dWrap.querySelectorAll("[data-rev-trn]").forEach((btn) => {
        btn.addEventListener("click", () => promptAndSubmitReview("transporter", btn.dataset.revTrn, btn.dataset.revName));
      });
    }
  }
}

async function populateDirectBookingSlots() {
  const facId = document.getElementById("db-facility-select")?.value;
  const slotSel = document.getElementById("db-slot-select");
  if (!slotSel) return;
  if (!facId) {
    slotSel.innerHTML = `<option value="">Select a facility first</option>`;
    return;
  }
  slotSel.innerHTML = `<option value="">Loading open slots...</option>`;
  try {
    const res = await apiRequest(`/api/facilities/${facId}/slots`);
    const openSlots = (res.slots || []).filter((s) => s.status === "open" && Number(s.available_capacity_tonnes || 0) > 0);
    slotSel.innerHTML = openSlots.length
      ? openSlots.map((s) => `<option value="${escapeHtml(s.slot_id)}">${escapeHtml(s.slot_date)} (${escapeHtml(s.start_time)}–${escapeHtml(s.end_time)}) · ${escapeHtml(s.available_capacity_tonnes)}t open</option>`).join("")
      : `<option value="">No open slots at this facility</option>`;
  } catch {
    slotSel.innerHTML = `<option value="">Unable to load slots</option>`;
  }
}

function populateDirectBookingForm() {
  const reqSel = document.getElementById("db-request-select");
  const facSel = document.getElementById("db-facility-select");
  if (!reqSel || !facSel) return;

  const openReqs = fState.requests.filter((r) => r.status === "open");
  const prevReq = reqSel.value;
  reqSel.innerHTML = openReqs.length
    ? openReqs.map((r) => `<option value="${escapeHtml(r.request_id)}" data-crop="${escapeHtml(r.crop_id)}">${r.crop_id === "mango" ? "🥭 " : ""}${escapeHtml(r.crop_id)} ${escapeHtml(r.variety || "")} — ${escapeHtml(r.quantity_tonnes)}t</option>`).join("")
    : `<option value="">Create an open crop request first</option>`;
  if (prevReq && openReqs.some((r) => r.request_id === prevReq)) reqSel.value = prevReq;

  const selectedReq = openReqs.find((r) => r.request_id === reqSel.value) || openReqs[0];
  const compatFacs = selectedReq
    ? fState.facilities.filter((f) => (f.accepted_crops || []).includes(String(selectedReq.crop_id || "").toLowerCase()))
    : fState.facilities;

  const prevFac = facSel.value;
  facSel.innerHTML = compatFacs.length
    ? compatFacs.map((f) => `<option value="${escapeHtml(f.facility_id)}">${escapeHtml(f.name)} (${escapeHtml(f.available_capacity_tonnes)}t avail)</option>`).join("")
    : `<option value="">No compatible verified facilities</option>`;
  if (prevFac && compatFacs.some((f) => f.facility_id === prevFac)) facSel.value = prevFac;

  populateDirectBookingSlots();
}

async function refreshFarmerOps() {
  const [reqRes, facRes, bkRes, offRes, trnRes, dlvRes] = await Promise.all([
    apiRequest("/api/crop-requests"),
    apiRequest("/api/facilities"),
    apiRequest("/api/bookings"),
    apiRequest("/api/matches/offers"),
    apiRequest("/api/transporters"),
    apiRequest("/api/deliveries"),
  ]);
  fState.requests = (reqRes.requests || []).filter((r) => r.status !== "cancelled");
  fState.facilities = facRes.facilities || [];
  fState.bookings = bkRes.bookings || [];
  fState.offers = offRes.offers || [];
  fState.transporters = trnRes.transporters || [];
  fState.deliveries = dlvRes.deliveries || [];

  const reqSel = document.getElementById("match-request-select");
  if (reqSel) {
    const prev = reqSel.value;
    reqSel.innerHTML = fState.requests.length
      ? fState.requests.map((r) => `<option value="${escapeHtml(r.request_id)}">${r.crop_id === "mango" ? "🥭 " : ""}${escapeHtml(r.crop_id)} ${escapeHtml(r.variety)} — ${escapeHtml(r.quantity_tonnes)}t (${escapeHtml(r.status)})</option>`).join("")
      : `<option value="">No open requests — create one first</option>`;
    if (prev) reqSel.value = prev;
  }

  populateDirectBookingForm();
  renderOffers();
  renderBookings();
  renderTransportersAndDeliveries();
}

export async function initFarmerFull() {
  if (document.body.dataset.role !== "farmer") return;
  try {
    await refreshFarmerOps();
  } catch (err) {
    showToast(`Matching/Booking module notice: ${err.message}`, "error");
  }

  // Keep dropdowns & bookings synced whenever farmer creates/cancels a request or switches tabs
  window.addEventListener("mangoflow:requests-updated", () => {
    refreshFarmerOps().catch(() => {});
  });
  document.querySelectorAll('.side-link[data-section="matches"], .side-link[data-section="bookings"], .side-link[data-section="transport"]').forEach((tab) => {
    tab.addEventListener("click", () => {
      refreshFarmerOps().catch(() => {});
    });
  });

  document.getElementById("db-request-select")?.addEventListener("change", populateDirectBookingForm);
  document.getElementById("db-facility-select")?.addEventListener("change", populateDirectBookingSlots);

  document.getElementById("direct-book-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const alertBox = document.getElementById("direct-book-alert");
    const btn = document.getElementById("db-book-btn");
    showAlert(alertBox, "");

    const requestId = document.getElementById("db-request-select")?.value;
    const facilityId = document.getElementById("db-facility-select")?.value;
    const slotId = document.getElementById("db-slot-select")?.value;
    if (!requestId || !facilityId || !slotId) {
      showAlert(alertBox, "Please select an open crop request, verified facility, and available delivery slot.", "error");
      return;
    }

    const reqObj = fState.requests.find((r) => r.request_id === requestId);
    setButtonLoading(btn, true, "Booking...");
    try {
      const res = await apiRequest("/api/bookings", {
        method: "POST",
        body: {
          request_id: requestId,
          facility_id: facilityId,
          slot_id: slotId,
          quantity_tonnes: reqObj?.quantity_tonnes,
        },
      });
      showAlert(alertBox, `Booking ${res.booking.booking_ref} reserved (${res.booking.slot_date} ${res.booking.slot_time})!`, "success");
      showToast(`Booked ${res.booking.booking_ref}!`, "success");
      await refreshFarmerOps();
    } catch (err) {
      showAlert(alertBox, err.message, "error");
    } finally {
      setButtonLoading(btn, false);
    }
  });

  document.getElementById("run-match-btn")?.addEventListener("click", async (e) => {
    const reqId = document.getElementById("match-request-select")?.value;
    if (!reqId) {
      showToast("Create or select a crop request first.", "error");
      return;
    }
    const btn = e.currentTarget;
    setButtonLoading(btn, true, "Matching...");
    try {
      const weights = {
        capacity: Number(document.getElementById("w-c")?.value ?? 0.35),
        distance: Number(document.getElementById("w-d")?.value ?? 0.25),
        waiting_time: Number(document.getElementById("w-w")?.value ?? 0.20),
        total_cost: Number(document.getElementById("w-t")?.value ?? 0.20),
      };
      const storageDays = Number(document.getElementById("match-storage-days")?.value || 1);
      const res = await apiRequest(`/api/matches/recommend/${reqId}`, {
        method: "POST",
        body: { weights, storage_days: storageDays },
      });
      fState.lastMatch = res;
      fState.selectedMapFacId = res.recommendations?.[0]?.facility_id || null;
      renderMatchResults();
      showToast(`Found ${res.recommendations.length} full match(es)${res.split_proposal?.is_viable ? " + split proposal" : ""}.`, "success");
    } catch (err) {
      showAlert(document.getElementById("match-alert"), err.message, "error");
    } finally {
      setButtonLoading(btn, false);
    }
  });
}
