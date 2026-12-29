/**
 * MongoDB / Mongoose connection manager with automatic replica-set transaction detection
 * and DNS SRV fallback for Windows Node.js (fixes querySrv ECONNREFUSED when Node defaults to 127.0.0.1).
 */

const dns = require("dns");
const mongoose = require("mongoose");

let replicaSetSupported = false;

function ensureSrvDnsServers() {
  const current = dns.getServers();
  const isLoopbackOnly =
    current.length > 0 && current.every((s) => s === "127.0.0.1" || s === "::1");
  if (isLoopbackOnly) {
    const fallback = (process.env.MONGODB_DNS_SERVERS || "8.8.8.8,1.1.1.1")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (fallback.length) {
      dns.setServers(fallback);
    }
  }
}

async function connectDB(uriOverride) {
  const uri = uriOverride || process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/mangoflow_agriflow";
  mongoose.set("strictQuery", true);

  if (uri.startsWith("mongodb+srv://")) {
    ensureSrvDnsServers();
  }

  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 12000 });
  } catch (err) {
    // If SRV DNS lookup still failed with ECONNREFUSED/ETIMEOUT, retry once with public DNS
    if (
      uri.startsWith("mongodb+srv://") &&
      (err.code === "ECONNREFUSED" || err.code === "ETIMEOUT" || /querySrv/i.test(err.message))
    ) {
      const fallback = (process.env.MONGODB_DNS_SERVERS || "8.8.8.8,1.1.1.1")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      dns.setServers(fallback);
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 12000 });
    } else {
      throw err;
    }
  }

  // Detect whether multi-document ACID transactions (Atlas / replica set / mongos) are supported
  try {
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    replicaSetSupported = Boolean(hello.setName || hello.msg === "isdbgrid");
  } catch {
    replicaSetSupported = false;
  }

  return {
    host: mongoose.connection.host,
    port: mongoose.connection.port,
    name: mongoose.connection.name,
    transactionsSupported: replicaSetSupported,
  };
}

function supportsTransactions() {
  return replicaSetSupported;
}

async function disconnectDB() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

module.exports = { connectDB, disconnectDB, supportsTransactions };
