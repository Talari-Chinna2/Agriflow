/**
 * MongoDB / Mongoose connection manager:
 *  - Resolves MongoDB Atlas SRV DNS via public DNS when Node defaults to 127.0.0.1
 *  - Automatically falls back to local MongoDB (127.0.0.1:27017/mangoflow_agriflow) in development
 *    when Atlas rejects a rotating IP address, preventing application startup crashes!
 *  - Auto-detects replica-set ACID transaction support.
 */

const dns = require("dns");
const mongoose = require("mongoose");

let replicaSetSupported = false;
let activeTarget = "primary";

function ensureSrvDnsServers() {
  const current = dns.getServers();
  const isLoopbackOnly =
    current.length > 0 && current.every((s) => s === "127.0.0.1" || s === "::1");
  if (isLoopbackOnly) {
    const fallback = (process.env.MONGODB_DNS_SERVERS || "8.8.8.8,1.1.1.1")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (fallback.length) dns.setServers(fallback);
  }
}

async function detectReplicaSet() {
  try {
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    replicaSetSupported = Boolean(hello.setName || hello.msg === "isdbgrid");
  } catch {
    replicaSetSupported = false;
  }
}

async function connectWithUri(uri, timeoutMs = 6000) {
  if (uri.startsWith("mongodb+srv://")) {
    ensureSrvDnsServers();
  }
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: timeoutMs });
  } catch (err) {
    if (
      uri.startsWith("mongodb+srv://") &&
      (err.code === "ECONNREFUSED" || err.code === "ETIMEOUT" || /querySrv/i.test(err.message))
    ) {
      const fallbackDns = (process.env.MONGODB_DNS_SERVERS || "8.8.8.8,1.1.1.1")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      dns.setServers(fallbackDns);
      await mongoose.connect(uri, { serverSelectionTimeoutMS: timeoutMs });
    } else {
      throw err;
    }
  }
}

async function connectDB(uriOverride) {
  const primaryUri = uriOverride || process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/mangoflow_agriflow";
  const localFallbackUri = process.env.MONGODB_FALLBACK_URI || "mongodb://127.0.0.1:27017/mangoflow_agriflow";
  const allowFallback =
    !uriOverride &&
    process.env.NODE_ENV !== "production" &&
    process.env.ALLOW_LOCAL_MONGO_FALLBACK !== "false" &&
    primaryUri !== localFallbackUri;

  mongoose.set("strictQuery", true);

  try {
    await connectWithUri(primaryUri, 6000);
    activeTarget = primaryUri.startsWith("mongodb+srv://") ? "atlas" : "primary";
  } catch (primaryErr) {
    if (!allowFallback) throw primaryErr;

    console.warn(
      `[DB] Primary MongoDB unreachable (${primaryErr.message.split("\n")[0]}). ` +
      `Falling back to local MongoDB at ${localFallbackUri} so the app stays online.`
    );
    try {
      if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    } catch {
      // ignore
    }
    await connectWithUri(localFallbackUri, 5000);
    activeTarget = "local_fallback";
  }

  await detectReplicaSet();

  return {
    host: mongoose.connection.host,
    port: mongoose.connection.port,
    name: mongoose.connection.name,
    target: activeTarget,
    transactionsSupported: replicaSetSupported,
  };
}

function supportsTransactions() {
  return replicaSetSupported;
}

function getDbTarget() {
  return activeTarget;
}

async function disconnectDB() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

module.exports = { connectDB, disconnectDB, supportsTransactions, getDbTarget };
