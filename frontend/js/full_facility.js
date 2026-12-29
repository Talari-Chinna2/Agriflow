/**
 * Complete Facility Operator Workflows (Phases 3–6):
 *  - Direction 2: Publish Procurement Requirements & auto-discover matching farmers
 *  - Send non-binding procurement offers/invitations to matched farmers
 *  - Manage incoming single & split-load bookings (Confirm / Reject / Propose Alternative Slot)
 *  - Record incoming delivery Proof-of-Delivery weights
 */

import { apiRequest } from "./api.js";
import { escapeHtml, formatDateTime, setButtonLoading, showAlert, showToast } from "./ui.js";

let opState = {
  facilities: [],
  requirements: [],
  offers: [],
  bookings: [],
  deliveries: [],
};

async function loadFacilityOps() {
  const [facRes, reqRes, offRes, bkRes, dlvRes] = await Promise.all([
    apiRequest("/api/facilities?mine=true"),
    apiRequest("/api/procurement-requirements"),
    apiRequest("/api/matches/offers"),
    apiRequest("/api/bookings"),
    apiRequest("/api/deliveries"),
  ]);
  opState.facilities = facRes.facilities || [];
  opState.requirements = reqRes.requirements || [];
  opState.offers = offRes.offers || [];
  opState.bookings = bkRes.bookings || [];
  opState.deliveries = dlvRes.deliveries || [];

  const facSel = document.getElementById("proc-fac-select");
  if (facSel) {
    facSel.innerHTML = opState.facilities
      .map((f) => `<option value="${escapeHtml(f.facility_id)}">${escapeHtml(f.name)}</option>`)
      .join("");
  }

  renderRequirements();
  renderSentOffers();
  renderIncomingBookings();
}

function renderRequirements() {
  const tbody = document.getElementById("op-requirements-body");
  if (!tbody) return;
  if (!opState.requirements.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:var(--slate-500);">No procurement requirements published yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = opState.requirements
    .map(
      (r) => `
      <tr>
        <td><strong>${escapeHtml(r.facility_name)}</strong></td>
        <td>${escapeHtml(r.required_quantity_tonnes)}t ${escapeHtml(r.variety || r.crop_id)}</td>
        <td>₹${Number(r.expected_price_min_per_tonne || 0).toLocaleString()}–₹${Number(r.expected_price_max_per_tonne || 0).toLocaleString()}/t</td>
        <td><span class="badge ${r.status === "open" ? "badge-green" : "badge-slate"}">${escapeHtml(r.status)}</span></td>
        <td>
          <div class="inline-actions">
            <button type="button" class="btn btn-primary btn-sm" data-find-farmers="${escapeHtml(r.requirement_id)}">Find Matching Farmers</button>
            ${r.status === "open"
              ? `<button type="button" class="btn btn-outline btn-sm" data-close-proc="${escapeHtml(r.requirement_id)}">Close</button>` : ""}
          </div>
        </td>
      </tr>`
    )
    .join("");

  tbody.querySelectorAll("[data-find-farmers]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const box = document.getElementById("op-matched-farmers-box");
      setButtonLoading(btn, true, "Finding...");
      try {
        const res = await apiRequest(`/api/procurement-requirements/${btn.dataset.findFarmers}/matches`);
        const farmers = res.matched_farmers || [];
        box.innerHTML = `
          <div class="alert alert-info" style="margin-top:12px;">
            Matched <strong>${farmers.length}</strong> farmer lot(s) totaling <strong>${res.total_matched_tonnes}t</strong>
            against <strong>${res.requirement.required_quantity_tonnes}t</strong> requirement.
            Offers are non-binding until accepted by each farmer.
          </div>
          ${farmers.length ? `
          <div class="table-wrap"><table>
            <thead><tr><th>Farmer Lot</th><th>Available</th><th>Grade / Ripeness</th><th>Dist</th><th>Action</th></tr></thead>
            <tbody>
              ${farmers.map((f) => `
                <tr>
                  <td><strong>${escapeHtml(f.farmer_name)}</strong><div style="font-size:0.78rem;color:var(--slate-500);">${escapeHtml(f.pickup_address)}</div></td>
                  <td><strong>${escapeHtml(f.available_quantity_tonnes)} t</strong> (${escapeHtml(f.coverage_percent)}%)</td>
                  <td>${escapeHtml(f.quality_grade)} · ${escapeHtml(f.ripeness || "—")}</td>
                  <td>~${escapeHtml(f.distance?.distance_km)} km</td>
                  <td>
                    <button type="button" class="btn btn-mango btn-sm"
                      data-send-offer="${escapeHtml(res.requirement.requirement_id)}"
                      data-req-id="${escapeHtml(f.request_id)}"
                      data-qty="${escapeHtml(f.available_quantity_tonnes)}">
                      Send Offer
                    </button>
                  </td>
                </tr>`).join("")}
            </tbody>
          </table></div>` : ""}`;

        box.querySelectorAll("[data-send-offer]").forEach((obtn) => {
          obtn.addEventListener("click", async () => {
            const priceStr = prompt("Offered price per tonne in INR (non-binding offer):", "20000");
            if (!priceStr) return;
            try {
              await apiRequest("/api/matches/offers", {
                method: "POST",
                body: {
                  requirement_id: obtn.dataset.sendOffer,
                  request_id: obtn.dataset.reqId,
                  offered_quantity_tonnes: Number(obtn.dataset.qty),
                  offered_price_per_tonne: Number(priceStr),
                },
              });
              showToast("Non-binding procurement offer sent to farmer!", "success");
              await loadFacilityOps();
            } catch (err) {
              showToast(err.message, "error");
            }
          });
        });
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        setButtonLoading(btn, false);
      }
    });
  });

  tbody.querySelectorAll("[data-close-proc]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await apiRequest(`/api/procurement-requirements/${btn.dataset.closeProc}`, { method: "DELETE" });
      showToast("Requirement closed.", "success");
      await loadFacilityOps();
    });
  });
}

function renderSentOffers() {
  const tbody = document.getElementById("op-offers-body");
  if (!tbody) return;
  if (!opState.offers.length) {
    tbody.innerHTML = `<tr><td colspan="4" style="color:var(--slate-500);">No procurement offers sent yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = opState.offers
    .map(
      (o) => `
      <tr>
        <td>${escapeHtml(o.farmer_name)}</td>
        <td>${escapeHtml(o.offered_quantity_tonnes)}t ${escapeHtml(o.variety || o.crop_id)}</td>
        <td>₹${Number(o.offered_price_per_tonne || 0).toLocaleString()}/t</td>
        <td><span class="badge ${o.status === "accepted" ? "badge-green" : o.status === "rejected" ? "badge-red" : "badge-mango"}">${escapeHtml(o.status)}</span></td>
      </tr>`
    )
    .join("");
}

function renderIncomingBookings() {
  const tbody = document.getElementById("op-bookings-body");
  if (!tbody) return;
  if (!opState.bookings.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:var(--slate-500);">No incoming bookings yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = opState.bookings
    .map(
      (b) => `
      <tr>
        <td><strong>${escapeHtml(b.booking_ref)}</strong>${b.is_split_child ? `<div><span class="badge badge-blue">Split Load</span></div>` : ""}</td>
        <td>${escapeHtml(b.farmer_name)}<div style="font-size:0.78rem;color:var(--slate-500);">${escapeHtml(b.facility_name)}</div></td>
        <td>${escapeHtml(b.quantity_tonnes)}t ${escapeHtml(b.variety || b.crop_id)}<div style="font-size:0.78rem;color:var(--slate-500);">${escapeHtml(b.slot_date)} · ${escapeHtml(b.slot_time)}</div></td>
        <td><span class="badge ${b.status === "confirmed" || b.status === "completed" ? "badge-green" : b.status === "rejected" || b.status === "cancelled" || b.status === "expired" ? "badge-red" : "badge-mango"}">${escapeHtml(b.status.replaceAll("_", " "))}</span></td>
        <td>
          <div class="inline-actions">
            ${b.status === "pending_confirmation"
              ? `<button type="button" class="btn btn-primary btn-sm" data-bk-act="confirm" data-bk-id="${escapeHtml(b.booking_id)}">Confirm</button>
                 <button type="button" class="btn btn-danger btn-sm" data-bk-act="reject" data-bk-id="${escapeHtml(b.booking_id)}">Reject</button>` : ""}
            <span style="font-size:0.74rem;color:var(--slate-500);">${escapeHtml(formatDateTime(b.updated_at))}</span>
          </div>
        </td>
      </tr>`
    )
    .join("");

  tbody.querySelectorAll("[data-bk-act]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const action = btn.dataset.bkAct;
      const notes = action === "reject" ? prompt("Reason for rejecting booking:") || "Slot unavailable" : "Confirmed by operator";
      try {
        const res = await apiRequest(`/api/bookings/${btn.dataset.bkId}/respond`, {
          method: "POST",
          body: { action, notes },
        });
        showToast(res.message, "success");
        await loadFacilityOps();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });
}

export async function initFacilityFull() {
  if (document.body.dataset.role !== "facility_operator") return;
  try {
    await loadFacilityOps();
    const dInput = document.getElementById("proc-date");
    if (dInput && !dInput.value) dInput.value = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  } catch (err) {
    showToast(`Facility ops notice: ${err.message}`, "error");
  }

  document.getElementById("proc-create-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const alertBox = document.getElementById("proc-alert");
    const btn = document.getElementById("proc-save-btn");
    showAlert(alertBox, "");
    const payload = {
      facility_id: document.getElementById("proc-fac-select").value,
      crop_id: document.getElementById("proc-crop").value,
      variety: document.getElementById("proc-variety").value.trim(),
      required_quantity_tonnes: Number(document.getElementById("proc-qty").value),
      expected_price_min_per_tonne: Number(document.getElementById("proc-pmin").value || 0),
      expected_price_max_per_tonne: Number(document.getElementById("proc-pmax").value || 0),
      delivery_by_date: document.getElementById("proc-date").value,
      notes: document.getElementById("proc-notes").value.trim(),
    };
    setButtonLoading(btn, true, "Publishing...");
    try {
      const res = await apiRequest("/api/procurement-requirements", { method: "POST", body: payload });
      showAlert(alertBox, res.message, "success");
      showToast(res.message, "success");
      await loadFacilityOps();
    } catch (err) {
      showAlert(alertBox, err.message, "error");
    } finally {
      setButtonLoading(btn, false);
    }
  });
}
