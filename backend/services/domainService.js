/**
 * Domain constants & transparent rule-based helpers (exact port of MangoFlow domain.py).
 */

const FACILITY_TYPE_LABELS = {
  processing_factory: "Processing Factory",
  warehouse: "Warehouse",
  cold_storage: "Cold Storage Facility",
  procurement_centre: "Agricultural Procurement Centre",
};

const RIPENESS_STAGES = [
  "raw_green",
  "mature_green",
  "semi_ripe",
  "ripe",
  "over_ripe",
];

const RIPENESS_LABELS = {
  raw_green: "Raw / Unripe Green",
  mature_green: "Mature Green",
  semi_ripe: "Semi-Ripe (Breaker)",
  ripe: "Ripe",
  over_ripe: "Fully Ripe / Urgent",
};

const QUALITY_GRADES = [
  "Export / Premium",
  "Grade A",
  "Grade B",
  "Grade C",
  "Processing Grade",
];

const CROP_CONDITIONS = [
  "Excellent",
  "Good",
  "Minor Blemish",
  "Mixed Lot",
  "Needs Immediate Processing",
];

const SEASON_NOTES = {
  early: "Early season (Mar–Apr): higher demand for table fruit; gentler handling advised.",
  peak: "Peak season (May–Jun): high factory inflow; book processing & cold slots early.",
  late: "Late season (Jul–Aug): monitor rain damage and ripeness closely before transport.",
  off_season: "Off-season harvest: verify active facility availability before dispatch.",
};

function getMangoSeason(harvestDateStr) {
  if (!harvestDateStr) return { season: "peak", note: SEASON_NOTES.peak };
  const parsed = new Date(`${harvestDateStr}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return { season: "peak", note: SEASON_NOTES.peak };
  const month = parsed.getUTCMonth() + 1;
  if (month === 3 || month === 4) return { season: "early", note: SEASON_NOTES.early };
  if (month === 5 || month === 6) return { season: "peak", note: SEASON_NOTES.peak };
  if (month === 7 || month === 8) return { season: "late", note: SEASON_NOTES.late };
  return { season: "off_season", note: SEASON_NOTES.off_season };
}

function computeHarvestUrgency(cropId, harvestDateStr, expectedShelfLifeDays, ripeness = null, cropCondition = null, referenceDate = null) {
  const today = referenceDate ? new Date(referenceDate) : new Date();
  today.setUTCHours(0, 0, 0, 0);

  let shelfDays = parseInt(expectedShelfLifeDays || (cropId === "mango" ? 7 : 10), 10);
  if (!Number.isFinite(shelfDays)) shelfDays = 7;
  shelfDays = Math.max(1, Math.min(shelfDays, 365));

  const factorMap = {
    raw_green: 1.15,
    mature_green: 1.0,
    semi_ripe: 0.65,
    ripe: 0.35,
    over_ripe: 0.15,
  };
  const factor = factorMap[String(ripeness || "").toLowerCase()] ?? 1.0;
  const effectiveShelf = Math.max(1, Math.round(shelfDays * factor));

  let daysSinceHarvest = 0;
  if (harvestDateStr) {
    const hDate = new Date(`${harvestDateStr}T00:00:00Z`);
    if (!Number.isNaN(hDate.getTime())) {
      daysSinceHarvest = Math.max(0, Math.floor((today - hDate) / 86400000));
    }
  }

  let remainingDays = Math.max(0, effectiveShelf - daysSinceHarvest);
  if (cropCondition === "Needs Immediate Processing") remainingDays = Math.min(remainingDays, 1);

  let level = "low";
  let label = "Low — Standard scheduling";
  if (remainingDays <= 1 || ripeness === "over_ripe") {
    level = "critical";
    label = "Critical — Dispatch within 24 hrs";
  } else if (remainingDays <= 3 || ripeness === "ripe") {
    level = "high";
    label = "High — Prioritize slot & transport";
  } else if (remainingDays <= 7) {
    level = "moderate";
    label = "Moderate — Book within 2–3 days";
  }

  return {
    level,
    label,
    effective_shelf_life_days: effectiveShelf,
    days_since_harvest: daysSinceHarvest,
    estimated_remaining_days: remainingDays,
    method: "rule_based_shelf_life",
  };
}

function validateOptionalGps(locationObj) {
  if (locationObj === null || locationObj === undefined || locationObj === "") return [null, null];
  if (typeof locationObj !== "object") return [null, "Location must be an object containing lat and lng."];
  const rawLat = locationObj.lat;
  const rawLng = locationObj.lng;
  if ((rawLat === null || rawLat === undefined || rawLat === "") && (rawLng === null || rawLng === undefined || rawLng === "")) {
    return [null, null];
  }
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [null, "Latitude and longitude must be valid numbers."];
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return [null, "Latitude must be between -90 and 90, and longitude between -180 and 180."];
  }
  const allowedSources = new Set(["gps", "manual", "geocoded", "simulated"]);
  const src = String(locationObj.source || "manual").trim().toLowerCase();
  const result = {
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    source: allowedSources.has(src) ? src : "manual",
  };
  if (locationObj.label) result.label = String(locationObj.label).trim().slice(0, 160);
  return [result, null];
}

module.exports = {
  FACILITY_TYPE_LABELS,
  RIPENESS_STAGES,
  RIPENESS_LABELS,
  QUALITY_GRADES,
  CROP_CONDITIONS,
  getMangoSeason,
  computeHarvestUrgency,
  validateOptionalGps,
};
