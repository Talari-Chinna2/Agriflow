const mongoose = require("mongoose");

const reviewSchema = new mongoose.Schema(
  {
    review_id: { type: String, required: true, unique: true, index: true },
    author_uid: { type: String, required: true },
    author_ref: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    author_name: { type: String, default: "" },
    author_role: { type: String, default: "" },
    target_type: { type: String, enum: ["facility", "transporter"], required: true, index: true },
    target_id: { type: String, required: true, index: true },
    target_name: { type: String, default: "" },
    rating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, default: "" },
    is_simulated: { type: Boolean, default: false },
    created_at: { type: String, required: true },
  },
  { collection: "reviews", versionKey: false }
);

module.exports = mongoose.model("Review", reviewSchema);
