/**
 * Two-Way Smart Matching, Google Routes Road Distance, Cost Estimation & Load Splitting Engine.
 * Exact mathematical parity with MangoFlow matching.py:
 *   Score = 0.35 × C + 0.25 × D + 0.20 × W + 0.20 × T (configurable weights, normalized 0–100)
 */

const DEFAULT_WEIGHTS = {
  capacity: 0.35,
  distance: 0.25,
  waiting_time: 0.20,
  total_cost: 0.20,
};

const ESTIMATED_TRANSPORT_BASE_INR = 600.0;
const ESTIMATED_TRANSPORT_RATE_PER_KM_PER_TONNE = 18.0;
const DEFAULT_ROAD_FACTOR = 1.28;
const DEFAULT_AVG_SPEED_KMH = 42.0;

function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const r = 6371.0;
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dphi = toRad(lat2 - lat1);
  const dlambda = toRad(lng2 - lng1);
  const a = Math.sin(dphi / 2) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dlambda / 2) ** 2;
  return r * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function computeRoadDistance(origin, destination, useLiveApi = true) {
  if (!origin || !destination || origin.lat == null || destination.lat == null) {
    return {
      distance_km: 35.0,
      travel_time_mins: 55,
      source: "missing_gps_default_estimate",
      is_estimated: true,
      note: "Add farmer & facility GPS coordinates for accurate distance.",
    };
  }

  const lat1 = Number(origin.lat);
  const lng1 = Number(origin.lng);
  const lat2 = Number(destination.lat);
  const lng2 = Number(destination.lng);

  const apiKey = (process.env.GOOGLE_MAPS_API_KEY || "").trim();
  if (useLiveApi && apiKey) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const resp = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": apiKey,
          "X-Goog-FieldMask": "routes.distanceMeters,routes.duration",
        },
        body: JSON.stringify({
          origin: { location: { latLng: { latitude: lat1, longitude: lng1 } } },
          destination: { location: { latLng: { latitude: lat2, longitude: lng2 } } },
          travelMode: "DRIVE",
          routingPreference: "TRAFFIC_AWARE",
        }),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (resp.ok) {
        const result = await resp.json();
        const route = (result.routes || [])[0];
        const meters = Number(route?.distanceMeters || 0);
        const durSecs = Number(String(route?.duration || "0s").replace(/s$/, ""));
        if (meters > 0) {
          return {
            distance_km: Math.round((meters / 1000) * 100) / 100,
            travel_time_mins: Math.max(1, Math.round(durSecs / 60)),
            source: "google_routes_api",
            is_estimated: false,
            note: "Live road distance & duration from Google Routes API.",
          };
        }
      }
    } catch {
      // Fallback transparently
    }
  }

  const straightKm = haversineKm(lat1, lng1, lat2, lng2);
  const roadKm = Math.max(1.0, Math.round(straightKm * DEFAULT_ROAD_FACTOR * 100) / 100);
  const travelMins = Math.max(5, Math.round((roadKm / DEFAULT_AVG_SPEED_KMH) * 60));
  return {
    distance_km: roadKm,
    travel_time_mins: travelMins,
    source: "estimated_road_fallback",
    is_estimated: true,
    note: "Estimated road distance (Haversine × 1.28 factor). Set GOOGLE_MAPS_API_KEY for live Google Routes API.",
  };
}

function normalizeWeights(customWeights) {
  if (!customWeights || typeof customWeights !== "object") return { ...DEFAULT_WEIGHTS };
  const raw = {};
  for (const [k, def] of Object.entries(DEFAULT_WEIGHTS)) {
    const val = Number(customWeights[k]);
    raw[k] = Number.isFinite(val) && val >= 0 ? val : def;
  }
  const sum = Object.values(raw).reduce((a, b) => a + b, 0);
  if (sum <= 0) return { ...DEFAULT_WEIGHTS };
  const out = {};
  for (const [k, v] of Object.entries(raw)) out[k] = Math.round((v / sum) * 10000) / 10000;
  return out;
}

function estimateLogisticsCost(facility, qtyTonnes, distanceKm, storageDays = 1, transportOverride = null, verifiedOfferPrice = null) {
  const qty = Math.max(0, Number(qtyTonnes || 0));
  const days = Math.max(0, parseInt(storageDays || 0, 10) || 0);
  const ch = facility.charges || {};
  const handling = Math.round(qty * Number(ch.handling_per_tonne || 0) * 100) / 100;
  const processing = Math.round(qty * Number(ch.processing_per_tonne || 0) * 100) / 100;
  const storage = Math.round(qty * days * Number(ch.storage_per_tonne_per_day || 0) * 100) / 100;
  const mandiRentPerTonne = ch.mandi_rent_per_tonne === undefined || ch.mandi_rent_per_tonne === null ? 200 : Number(ch.mandi_rent_per_tonne);
  const mandiRent = Math.round(qty * mandiRentPerTonne * 100) / 100;
  const other = Math.round(qty * Number(ch.other_per_tonne || 0) * 100) / 100;

  let transport;
  let transportStatus;
  if (transportOverride !== null && transportOverride !== undefined) {
    transport = Math.round(Number(transportOverride) * 100) / 100;
    transportStatus = "confirmed_quotation";
  } else {
    transport = Math.round((ESTIMATED_TRANSPORT_BASE_INR + distanceKm * qty * ESTIMATED_TRANSPORT_RATE_PER_KM_PER_TONNE) * 100) / 100;
    transportStatus = "estimated";
  }

  const total = Math.round((transport + handling + processing + storage + mandiRent + other) * 100) / 100;
  let expectedValue = null;
  let estimatedNet = null;
  if (verifiedOfferPrice !== null && verifiedOfferPrice !== undefined && Number(verifiedOfferPrice) > 0) {
    expectedValue = Math.round(qty * Number(verifiedOfferPrice) * 100) / 100;
    estimatedNet = Math.round((expectedValue - total) * 100) / 100;
  }

  return {
    currency: "INR",
    quantity_tonnes: qty,
    storage_days: days,
    transportation_cost: transport,
    transportation_status: transportStatus,
    handling_charges: handling,
    processing_charges: processing,
    storage_charges: storage,
    mandi_rent_per_tonne: mandiRentPerTonne,
    mandi_rent_charges: mandiRent,
    other_charges: other,
    total_estimated_cost: total,
    cost_per_tonne: qty > 0 ? Math.round((total / qty) * 100) / 100 : 0,
    expected_crop_value: expectedValue,
    estimated_net_amount: estimatedNet,
    is_estimate: transportStatus === "estimated",
    price_disclaimer:
      expectedValue !== null
        ? "Includes verified offer crop value."
        : "No verified crop offer linked — expected selling price not assumed.",
  };
}

function findBestOpenSlot(slots, cropId, minQty, targetDate = null) {
  const candidates = [];
  for (const s of slots) {
    if (s.status !== "open") continue;
    const avail = Number(s.available_capacity_tonnes || 0);
    if (avail <= 0 || avail < minQty) continue;
    const accepted = s.accepted_crops || [];
    if (accepted.length && !accepted.includes(cropId)) continue;
    let dateDiff = 999;
    if (targetDate && s.slot_date) {
      const t = new Date(`${targetDate}T00:00:00Z`).getTime();
      const d = new Date(`${s.slot_date}T00:00:00Z`).getTime();
      if (!Number.isNaN(t) && !Number.isNaN(d)) dateDiff = Math.abs(Math.round((d - t) / 86400000));
    }
    candidates.push({ dateDiff, date: s.slot_date || "", start: s.start_time || "", slot: s });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => a.dateDiff - b.dateDiff || a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
  return candidates[0].slot;
}

function checkFacilityCompatibility(facility, cropDoc, cropId, variety) {
  if (!facility.is_active || facility.verification_status !== "verified") {
    return [false, ["Facility is not active and admin-verified."]];
  }
  const acceptedCrops = (facility.accepted_crops || []).map((c) => c.toLowerCase());
  if (!acceptedCrops.includes(cropId)) {
    return [false, [`Facility does not accept ${cropId}.`]];
  }
  if (cropDoc && (cropDoc.compatible_facility_types || []).length) {
    if (!cropDoc.compatible_facility_types.includes(facility.facility_type)) {
      return [false, [`Facility type (${facility.facility_type}) is unsuitable for ${cropId}.`]];
    }
  }
  if (cropId === "mango" && variety) {
    const vars = (facility.accepted_mango_varieties || []).map((v) => v.toLowerCase());
    if (vars.length && !vars.includes(variety.toLowerCase())) {
      return [false, [`Facility does not accept mango variety '${variety}'.`]];
    }
  }
  return [true, []];
}

function normalizeInverse(values) {
  if (!values.length) return [];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  if (hi === lo) return values.map(() => 100);
  return values.map((v) => Math.round(100 * (1 - (v - lo) / (hi - lo)) * 100) / 100);
}

function buildSplitProposal(targetQty, fullCandidates, partialCandidates, storageDays = 1, excludedIds = new Set()) {
  const pool = [];
  const seen = new Set();
  for (const c of [...partialCandidates, ...fullCandidates]) {
    const fac = c.facility;
    const fid = fac.facility_id;
    if (excludedIds.has(fid) || seen.has(fid)) continue;
    seen.add(fid);
    const maxAlloc = Math.round(Math.min(Number(fac.available_capacity_tonnes || 0), Number(c.slot.available_capacity_tonnes || 0)) * 100) / 100;
    if (maxAlloc > 0) pool.push({ ...c, maxAlloc });
  }
  pool.sort((a, b) => a.distance.distance_km - b.distance.distance_km || b.maxAlloc - a.maxAlloc);

  let remaining = Math.round(Number(targetQty) * 100) / 100;
  const allocations = [];
  let combinedCost = 0;
  let combinedDist = 0;

  for (const item of pool) {
    if (remaining <= 0) break;
    const alloc = Math.round(Math.min(remaining, item.maxAlloc) * 100) / 100;
    if (alloc <= 0) continue;
    const cost = estimateLogisticsCost(item.facility, alloc, item.distance.distance_km, storageDays);
    allocations.push({
      facility_id: item.facility.facility_id,
      facility_name: item.facility.name,
      facility_type: item.facility.facility_type,
      verification_status: item.facility.verification_status,
      location: item.facility.location,
      allocated_tonnes: alloc,
      slot: item.slot,
      distance: item.distance,
      avg_waiting_time_mins: item.waitMins,
      cost_estimate: cost,
    });
    combinedCost += cost.total_estimated_cost;
    combinedDist += item.distance.distance_km;
    remaining = Math.round((remaining - alloc) * 100) / 100;
  }

  const isViable = allocations.length >= 2 && remaining <= 0.01;
  return {
    is_viable: isViable,
    requires_farmer_approval: true,
    target_quantity_tonnes: Math.round(Number(targetQty) * 100) / 100,
    allocated_total_tonnes: Math.round((Number(targetQty) - Math.max(remaining, 0)) * 100) / 100,
    unallocated_tonnes: Math.max(0, remaining),
    allocations,
    combined_estimated_cost: Math.round(combinedCost * 100) / 100,
    combined_road_distance_km: Math.round(combinedDist * 100) / 100,
    note: isViable
      ? `Proposed split across ${allocations.length} facilities. Explicit farmer approval required before reserving.`
      : "Insufficient combined compatible capacity to cover the full harvest.",
  };
}

async function matchFarmerToFacilities({ cropRequest, facilities, allSlots, cropDoc = null, weights = null, storageDays = 1, verifiedOfferMap = {} }) {
  const w = normalizeWeights(weights);
  const cropId = String(cropRequest.crop_id || "").toLowerCase();
  const variety = cropRequest.variety || "";
  const qty = Number(cropRequest.remaining_quantity_tonnes || cropRequest.quantity_tonnes || 0);
  const origin = cropRequest.location;
  const targetDate = cropRequest.expected_delivery_date;

  const slotsByFac = new Map();
  for (const s of allSlots) {
    if (!slotsByFac.has(s.facility_id)) slotsByFac.set(s.facility_id, []);
    slotsByFac.get(s.facility_id).push(s);
  }

  const fullCandidates = [];
  const partialCandidates = [];
  const filteredOut = [];

  for (const fac of facilities) {
    const fid = fac.facility_id;
    const [ok, reasons] = checkFacilityCompatibility(fac, cropDoc, cropId, variety);
    if (!ok) {
      filteredOut.push({ facility_id: fid, name: fac.name, reasons });
      continue;
    }
    const availCap = Number(fac.available_capacity_tonnes || 0);
    if (availCap <= 0) {
      filteredOut.push({ facility_id: fid, name: fac.name, reasons: ["No available capacity."] });
      continue;
    }

    const facSlots = slotsByFac.get(fid) || [];
    const bestSlot = findBestOpenSlot(facSlots, cropId, qty, targetDate);
    const partialSlot = findBestOpenSlot(facSlots, cropId, 0.1, targetDate);
    const distance = await computeRoadDistance(origin, fac.location);
    const waitMins = parseInt(fac.avg_waiting_time_mins || 45, 10);
    const verifiedPrice = verifiedOfferMap[fid] ?? null;

    if (availCap >= qty && bestSlot) {
      fullCandidates.push({
        facility: fac,
        slot: bestSlot,
        distance,
        waitMins,
        cost: estimateLogisticsCost(fac, qty, distance.distance_km, storageDays, null, verifiedPrice),
        availCap,
      });
    } else if (partialSlot) {
      const maxFit = Math.round(Math.min(qty, availCap, Number(partialSlot.available_capacity_tonnes || 0)) * 100) / 100;
      if (maxFit > 0) {
        partialCandidates.push({
          facility: fac,
          slot: partialSlot,
          maxFit,
          distance,
          waitMins,
          cost: estimateLogisticsCost(fac, maxFit, distance.distance_km, storageDays, null, verifiedPrice),
          availCap,
        });
      }
    } else {
      filteredOut.push({
        facility_id: fid,
        name: fac.name,
        reasons: [
          availCap < qty
            ? `Available capacity (${availCap}t) is below requested ${qty}t and no open slot matches.`
            : "No open compatible delivery slot available.",
        ],
      });
    }
  }

  const recommendations = [];
  if (fullCandidates.length) {
    const dScores = normalizeInverse(fullCandidates.map((c) => c.distance.distance_km));
    const wScores = normalizeInverse(fullCandidates.map((c) => c.waitMins));
    const tScores = normalizeInverse(fullCandidates.map((c) => c.cost.total_estimated_cost));

    fullCandidates.forEach((c, idx) => {
      const fac = c.facility;
      const ratio = qty > 0 ? c.availCap / qty : 1;
      const cScore = Math.round(Math.min(100, 60 + Math.min(ratio - 1, 2) * 20) * 100) / 100;
      const overall = Math.round((w.capacity * cScore + w.distance * dScores[idx] + w.waiting_time * wScores[idx] + w.total_cost * tScores[idx]) * 100) / 100;

      recommendations.push({
        facility_id: fac.facility_id,
        facility_name: fac.name,
        facility_type: fac.facility_type,
        address: fac.address || "",
        district: fac.district || "",
        location: fac.location,
        verification_status: fac.verification_status,
        is_verified: fac.verification_status === "verified",
        available_capacity_tonnes: c.availCap,
        total_capacity_tonnes: Number(fac.total_capacity_tonnes || 0),
        last_capacity_updated_at: fac.last_capacity_updated_at,
        accepted_crops: fac.accepted_crops || [],
        accepted_mango_varieties: fac.accepted_mango_varieties || [],
        average_rating: fac.average_rating ?? null,
        review_count: fac.review_count || 0,
        recommended_slot: c.slot,
        distance: c.distance,
        avg_waiting_time_mins: c.waitMins,
        cost_estimate: c.cost,
        scores: {
          capacity: cScore,
          distance: dScores[idx],
          waiting_time: wScores[idx],
          total_cost: tScores[idx],
          overall,
        },
        weights_used: w,
        categories: [],
        reasons: [
          `Accepts ${cropId}${variety ? ` (${variety})` : ""}`,
          `${c.availCap}t available (covers full ${qty}t request)`,
          `~${c.distance.distance_km} km road (${c.distance.travel_time_mins} min travel)`,
          `~${c.waitMins} min avg waiting time · Est. ₹${Math.round(c.cost.total_estimated_cost).toLocaleString()}`,
        ],
      });
    });

    recommendations.sort((a, b) => b.scores.overall - a.scores.overall);
    recommendations[0].categories.push("Best Overall");

    const nearest = recommendations.reduce((best, r) => (r.distance.distance_km < best.distance.distance_km ? r : best), recommendations[0]);
    nearest.categories.push("Nearest Facility");

    const fastest = recommendations.reduce((best, r) => ((r.distance.travel_time_mins + r.avg_waiting_time_mins) < (best.distance.travel_time_mins + best.avg_waiting_time_mins) ? r : best), recommendations[0]);
    fastest.categories.push("Fastest Facility");

    const cheapest = recommendations.reduce((best, r) => (r.cost_estimate.total_estimated_cost < best.cost_estimate.total_estimated_cost ? r : best), recommendations[0]);
    cheapest.categories.push("Lowest Cost");

    recommendations.slice(1).forEach((r) => {
      if (!r.categories.length) r.categories.push("Alternative Facility");
    });
  }

  const splitProposal = buildSplitProposal(qty, fullCandidates, partialCandidates, storageDays);

  return {
    request_id: cropRequest.request_id,
    crop_id: cropId,
    variety,
    quantity_tonnes: qty,
    weights: w,
    formula: "Score = w_C × C + w_D × D + w_W × W + w_T × T",
    recommendations,
    split_proposal: !recommendations.length || splitProposal.is_viable ? splitProposal : null,
    requires_split: recommendations.length === 0 && Boolean(splitProposal.is_viable),
    filtered_out: filteredOut,
  };
}

async function matchFacilityToFarmers(requirement, facility, cropRequests) {
  const reqCrop = String(requirement.crop_id || "").toLowerCase();
  const reqVar = String(requirement.variety || "").trim().toLowerCase();
  const reqQty = Number(requirement.required_quantity_tonnes || 0);
  const reqGrades = new Set((requirement.accepted_grades || []).map((g) => g.toLowerCase()));
  const reqDate = requirement.delivery_by_date;

  const matched = [];
  for (const cr of cropRequests) {
    if (cr.status !== "open") continue;
    if (String(cr.crop_id || "").toLowerCase() !== reqCrop) continue;
    if (reqVar && String(cr.variety || "").trim().toLowerCase() !== reqVar) continue;
    const availQty = Number(cr.remaining_quantity_tonnes || cr.quantity_tonnes || 0);
    if (availQty <= 0) continue;
    if (reqGrades.size && !reqGrades.has(String(cr.quality_grade || "").toLowerCase())) continue;

    const distance = await computeRoadDistance(cr.location, facility.location);
    const coveragePct = reqQty > 0 ? Math.min(100, Math.round((availQty / reqQty) * 1000) / 10) : 100;
    const dateMatch = reqDate && cr.expected_delivery_date ? cr.expected_delivery_date <= reqDate : true;

    matched.push({
      request_id: cr.request_id,
      farmer_id: cr.farmer_id,
      farmer_name: cr.farmer_name || "Farmer",
      crop_id: cr.crop_id,
      variety: cr.variety || "",
      available_quantity_tonnes: availQty,
      quality_grade: cr.quality_grade || "",
      ripeness: cr.ripeness,
      expected_delivery_date: cr.expected_delivery_date,
      urgency: cr.urgency,
      pickup_address: cr.pickup_address || "",
      location: cr.location,
      distance,
      coverage_percent: coveragePct,
      within_delivery_window: dateMatch,
      match_reason: `${availQty}t ${cr.variety || cr.crop_id} (${cr.quality_grade}) — covers ${coveragePct}% of ${reqQty}t requirement (~${distance.distance_km} km).`,
    });
  }

  matched.sort((a, b) => (a.within_delivery_window === b.within_delivery_window ? 0 : a.within_delivery_window ? -1 : 1) || a.distance.distance_km - b.distance.distance_km || b.available_quantity_tonnes - a.available_quantity_tonnes);
  return matched;
}

module.exports = {
  DEFAULT_WEIGHTS,
  haversineKm,
  computeRoadDistance,
  normalizeWeights,
  estimateLogisticsCost,
  matchFarmerToFacilities,
  matchFacilityToFarmers,
};
