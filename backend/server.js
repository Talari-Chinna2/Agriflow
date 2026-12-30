/**
 * MangoFlow (AgriFlow) Express + Socket.IO + MongoDB Server
 */

const path = require("path");
const http = require("http");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { Server } = require("socket.io");

const { connectDB } = require("./config/db");
const { verifyTokenString } = require("./middleware/auth");
const { errorHandler, notFoundHandler } = require("./middleware/errorHandler");
const { setSocketIO } = require("./services/realtimeService");
const { getUploadsDir } = require("./services/storageService");

const healthRoutes = require("./routes/healthRoutes");
const authRoutes = require("./routes/authRoutes");
const catalogueRoutes = require("./routes/catalogueRoutes");
const farmerRoutes = require("./routes/farmerRoutes");
const facilityRoutes = require("./routes/facilityRoutes");
const matchingRoutes = require("./routes/matchingRoutes");
const bookingRoutes = require("./routes/bookingRoutes");
const transportRoutes = require("./routes/transportRoutes");
const paymentRoutes = require("./routes/paymentRoutes");
const adminRoutes = require("./routes/adminRoutes");

const FRONTEND_DIR = path.resolve(__dirname, "..", "frontend");

function createApp() {
  const app = express();
  const allowedOrigins = (process.env.ALLOWED_ORIGINS || "http://127.0.0.1:5000,http://localhost:5000,http://127.0.0.1:5500,http://localhost:5500")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "cross-origin" } }));
  app.use(cors({ origin: allowedOrigins, methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"], allowedHeaders: ["Content-Type", "Authorization"] }));
  app.use(express.json({ limit: "6mb" }));

  // Serve uploaded proof attachments (replaces Firebase Storage URLs)
  app.use("/uploads", express.static(getUploadsDir()));

  // Mount REST API routes
  app.use("/api", healthRoutes);
  app.use("/api", authRoutes);
  app.use("/api", catalogueRoutes);
  app.use("/api", farmerRoutes);
  app.use("/api", facilityRoutes);
  app.use("/api", matchingRoutes);
  app.use("/api", bookingRoutes);
  app.use("/api", transportRoutes);
  app.use("/api", paymentRoutes);
  app.use("/api", adminRoutes);

  // Serve existing HTML/CSS/JS frontend untouched
  app.use(express.static(FRONTEND_DIR));
  app.get("/", (req, res) => res.sendFile(path.join(FRONTEND_DIR, "index.html")));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

function attachSocketIO(server) {
  const io = new Server(server, {
    cors: { origin: "*", methods: ["GET", "POST"] },
  });

  // Optional JWT auth on Socket.IO connection for private user rooms
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (!token) return next(new Error("Authentication required for real-time updates."));
    try {
      socket.user = verifyTokenString(String(token));
      return next();
    } catch {
      return next(new Error("Invalid authentication token."));
    }
  });

  io.on("connection", (socket) => {
    const uid = socket.user?.sub;
    if (uid) socket.join(`user:${uid}`);

    socket.on("delivery:join", (deliveryId) => {
      if (typeof deliveryId === "string" && deliveryId.startsWith("del_")) {
        socket.join(`delivery:${deliveryId}`);
      }
    });
    socket.on("delivery:leave", (deliveryId) => {
      if (typeof deliveryId === "string") socket.leave(`delivery:${deliveryId}`);
    });
  });

  setSocketIO(io);
  return io;
}

async function startServer() {
  const host = process.env.HOST || "127.0.0.1";
  const port = parseInt(process.env.PORT || "5000", 10);

  const dbInfo = await connectDB();
  console.log(`Connected to MongoDB (${dbInfo.target}): ${dbInfo.name} (${dbInfo.host}:${dbInfo.port}) [transactions=${dbInfo.transactionsSupported ? "ACID replica-set" : "atomic conditional updates"}]`);

  const app = createApp();
  const server = http.createServer(app);
  attachSocketIO(server);

  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(`Port ${port} is already in use. Stop the other server or change PORT in backend/.env.`);
    } else {
      console.error("HTTP server error:", err);
    }
    process.exit(1);
  });

  server.listen(port, host, () => {
    console.log(`AgriFlow running at http://${host}:${port} [Node/Express + MongoDB + Socket.IO]`);
    console.log("Press Ctrl+C to stop.");
  });
  return { server, app };
}

process.on("unhandledRejection", (reason) => {
  console.error("[AgriFlow] Unhandled promise rejection:", reason);
});

process.on("uncaughtException", (err) => {
  console.error("[AgriFlow] Uncaught exception:", err);
});

if (require.main === module) {
  startServer().catch((err) => {
    console.error("Failed to start AgriFlow server:", err);
    process.exit(1);
  });
}

module.exports = { createApp, attachSocketIO, startServer };
