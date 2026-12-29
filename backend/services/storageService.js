/**
 * Local file storage service (replaces Firebase Storage for proof-of-pickup/delivery images).
 * Validates base64 image payloads safely and stores with randomized filenames (no path traversal).
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ALLOWED_MIMES = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "application/pdf": ".pdf",
};

const MAX_BYTES = 5 * 1024 * 1024; // 5 MB

function getUploadsDir() {
  const dir = path.resolve(__dirname, "..", process.env.UPLOADS_DIR || "uploads");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function saveBase64Proof(dataUrl, prefix = "proof") {
  if (!dataUrl || typeof dataUrl !== "string") return null;
  const match = dataUrl.match(/^data:([a-zA-Z0-9/+.\-]+);base64,(.+)$/);
  if (!match) throw new Error("Invalid file data URL format.");
  const mime = match[1].toLowerCase();
  const ext = ALLOWED_MIMES[mime];
  if (!ext) throw new Error("Unsupported file type. Allowed: JPEG, PNG, WebP, PDF.");
  const buffer = Buffer.from(match[2], "base64");
  if (buffer.length > MAX_BYTES) throw new Error("File exceeds maximum allowed size (5 MB).");
  const filename = `${prefix}_${crypto.randomBytes(10).toString("hex")}${ext}`;
  const fullPath = path.join(getUploadsDir(), filename);
  fs.writeFileSync(fullPath, buffer);
  return { filename, url: `/uploads/${filename}`, mime, size_bytes: buffer.length };
}

module.exports = { getUploadsDir, saveBase64Proof };
