/**
 * Atomic capacity reservation & release service.
 * - On MongoDB Atlas / replica sets: uses full multi-document ACID Mongoose transactions.
 * - On standalone local MongoDB:     uses atomic conditional findOneAndUpdate ($gte + $inc)
 *   with compensating rollback so capacity can NEVER go negative or overbook under concurrency.
 */

const mongoose = require("mongoose");
const Facility = require("../models/Facility");
const FacilityCapacity = require("../models/FacilityCapacity");
const { supportsTransactions } = require("../config/db");
const { utcNowIso } = require("../utils/helpers");

async function reserveCapacityAtomic(facilityId, slotId, qtyTonnes) {
  const qty = Math.round(Number(qtyTonnes) * 100) / 100;
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error("Booking quantity must be greater than 0.");
  }
  const now = utcNowIso();

  if (supportsTransactions()) {
    const session = await mongoose.startSession();
    try {
      let result = null;
      await session.withTransaction(async () => {
        const fac = await Facility.findOneAndUpdate(
          { facility_id: facilityId, available_capacity_tonnes: { $gte: qty } },
          {
            $inc: { available_capacity_tonnes: -qty },
            $set: { last_capacity_updated_at: now, updated_at: now },
          },
          { new: true, session }
        );
        if (!fac) throw new Error("Insufficient facility capacity or facility not found.");

        const slot = await FacilityCapacity.findOneAndUpdate(
          { slot_id: slotId, facility_id: facilityId, status: "open", available_capacity_tonnes: { $gte: qty } },
          {
            $inc: { available_capacity_tonnes: -qty, reserved_capacity_tonnes: qty },
            $set: { updated_at: now },
          },
          { new: true, session }
        );
        if (!slot) throw new Error("Insufficient slot capacity or slot is not open.");

        if (slot.available_capacity_tonnes <= 0.001) {
          slot.status = "full";
          await slot.save({ session });
        }
        fac.available_capacity_tonnes = Math.round(fac.available_capacity_tonnes * 100) / 100;
        slot.available_capacity_tonnes = Math.round(slot.available_capacity_tonnes * 100) / 100;
        result = { facility: fac, slot };
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  // Standalone MongoDB atomic conditional updates + compensating rollback
  const fac = await Facility.findOneAndUpdate(
    { facility_id: facilityId, available_capacity_tonnes: { $gte: qty } },
    {
      $inc: { available_capacity_tonnes: -qty },
      $set: { last_capacity_updated_at: now, updated_at: now },
    },
    { new: true }
  );
  if (!fac) {
    const existing = await Facility.findOne({ facility_id: facilityId });
    if (!existing) throw new Error("Facility not found.");
    throw new Error(`Insufficient facility capacity (${existing.available_capacity_tonnes}t available, ${qty}t requested).`);
  }

  const slot = await FacilityCapacity.findOneAndUpdate(
    { slot_id: slotId, facility_id: facilityId, status: "open", available_capacity_tonnes: { $gte: qty } },
    {
      $inc: { available_capacity_tonnes: -qty, reserved_capacity_tonnes: qty },
      $set: { updated_at: now },
    },
    { new: true }
  );
  if (!slot) {
    // Roll back facility capacity immediately!
    await Facility.findOneAndUpdate(
      { facility_id: facilityId },
      { $inc: { available_capacity_tonnes: qty }, $set: { last_capacity_updated_at: now, updated_at: now } }
    );
    const exSlot = await FacilityCapacity.findOne({ slot_id: slotId, facility_id: facilityId });
    if (!exSlot) throw new Error("Delivery slot not found for this facility.");
    if (exSlot.status !== "open") throw new Error("Selected delivery slot is not open.");
    throw new Error(`Insufficient slot capacity (${exSlot.available_capacity_tonnes}t available, ${qty}t requested).`);
  }

  if (slot.available_capacity_tonnes <= 0.001 && slot.status === "open") {
    await FacilityCapacity.updateOne({ slot_id: slotId }, { $set: { status: "full", available_capacity_tonnes: 0 } });
    slot.status = "full";
    slot.available_capacity_tonnes = 0;
  }
  return { facility: fac, slot };
}

async function releaseCapacityAtomic(facilityId, slotId, qtyTonnes) {
  const qty = Math.round(Number(qtyTonnes) * 100) / 100;
  if (!Number.isFinite(qty) || qty <= 0) return;
  const now = utcNowIso();

  const fac = await Facility.findOne({ facility_id: facilityId });
  if (fac) {
    const nextAvail = Math.round(Math.min(fac.total_capacity_tonnes, fac.available_capacity_tonnes + qty) * 100) / 100;
    await Facility.updateOne(
      { facility_id: facilityId },
      { $set: { available_capacity_tonnes: nextAvail, last_capacity_updated_at: now, updated_at: now } }
    );
  }

  const slot = await FacilityCapacity.findOne({ slot_id: slotId });
  if (slot) {
    const nextSlot = Math.round(Math.min(slot.max_capacity_tonnes, slot.available_capacity_tonnes + qty) * 100) / 100;
    const nextReserved = Math.max(0, Math.round((slot.reserved_capacity_tonnes - qty) * 100) / 100);
    const nextStatus = slot.status === "full" && nextSlot > 0 ? "open" : slot.status;
    await FacilityCapacity.updateOne(
      { slot_id: slotId },
      {
        $set: {
          available_capacity_tonnes: nextSlot,
          reserved_capacity_tonnes: nextReserved,
          status: nextStatus,
          updated_at: now,
        },
      }
    );
  }
}

module.exports = { reserveCapacityAtomic, releaseCapacityAtomic };
