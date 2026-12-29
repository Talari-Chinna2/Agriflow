/**
 * Shared Notifications Bell/Drawer, Reviews Prompt & Lightweight Bar Chart Renderer.
 */

import { apiRequest, getStoredToken } from "./api.js";
import { getApiBaseUrl } from "./config.js";
import { escapeHtml, formatDateTime, showToast } from "./ui.js";

let socketInstance = null;

function connectRealtimeSocket(onNotification) {
  const token = getStoredToken();
  if (!token || socketInstance) return;
  const baseUrl = getApiBaseUrl() || window.location.origin;

  const initIo = () => {
    if (!window.io || socketInstance) return;
    socketInstance = window.io(baseUrl, { auth: { token }, transports: ["websocket", "polling"] });
    socketInstance.on("notification:new", (notif) => {
      showToast(`🔔 ${notif.title}: ${notif.message}`, "info", 4200);
      if (typeof onNotification === "function") onNotification(notif);
    });
    socketInstance.on("booking:updated", (bk) => {
      showToast(`Booking ${bk.booking_ref || ""} updated → ${bk.status}`, "info", 3200);
    });
    socketInstance.on("delivery:updated", (dlv) => {
      showToast(`Delivery ${dlv.booking_ref || ""} → ${dlv.current_status}`, "info", 3200);
    });
  };

  if (window.io) {
    initIo();
  } else {
    const script = document.createElement("script");
    script.src = `${baseUrl}/socket.io/socket.io.js`;
    script.async = true;
    script.onload = initIo;
    document.head.appendChild(script);
  }
}

export async function initNotificationsWidget() {
  const controls = document.querySelector(".topbar-controls");
  if (!controls || document.getElementById("notif-toggle-btn")) return;

  const bellBtn = document.createElement("button");
  bellBtn.id = "notif-toggle-btn";
  bellBtn.type = "button";
  bellBtn.className = "btn btn-outline btn-sm notif-btn";
  bellBtn.innerHTML = `🔔 Alerts <span id="notif-unread-badge" class="notif-count hidden">0</span>`;
  controls.prepend(bellBtn);

  const drawer = document.createElement("div");
  drawer.id = "notif-drawer";
  drawer.className = "notif-drawer hidden";
  const topbar = document.querySelector(".dash-topbar");
  topbar?.after(drawer);

  async function refreshNotifs() {
    try {
      const res = await apiRequest("/api/notifications");
      const badge = document.getElementById("notif-unread-badge");
      if (badge) {
        badge.textContent = String(res.unread_count || 0);
        badge.classList.toggle("hidden", !res.unread_count);
      }
      const list = res.notifications || [];
      drawer.innerHTML = `
        <div class="panel-header" style="margin-bottom:10px;">
          <h3 style="margin:0;">Notifications (${res.unread_count} unread)</h3>
          <button id="notif-read-all-btn" type="button" class="btn btn-outline btn-sm">Mark all read</button>
        </div>
        ${list.length
          ? list.slice(0, 12).map((n) => `
            <div class="notif-item ${n.is_read ? "" : "unread"}">
              <div>
                <strong>${escapeHtml(n.title)}</strong>
                <div style="color:var(--slate-700);">${escapeHtml(n.message)}</div>
                <div style="font-size:0.74rem;color:var(--slate-500);">${escapeHtml(formatDateTime(n.created_at))}</div>
              </div>
              ${!n.is_read
                ? `<button type="button" class="btn btn-outline btn-sm" data-mark-read="${escapeHtml(n.notification_id)}">Read</button>`
                : ""}
            </div>`).join("")
          : `<div style="color:var(--slate-500);font-size:0.86rem;">No notifications yet.</div>`
        }`;

      drawer.querySelector("#notif-read-all-btn")?.addEventListener("click", async () => {
        await apiRequest("/api/notifications/read-all", { method: "POST" });
        await refreshNotifs();
      });
      drawer.querySelectorAll("[data-mark-read]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          await apiRequest(`/api/notifications/${btn.dataset.markRead}/read`, { method: "POST" });
          await refreshNotifs();
        });
      });
    } catch {
      // Silent if offline
    }
  }

  bellBtn.addEventListener("click", async () => {
    drawer.classList.toggle("hidden");
    if (!drawer.classList.contains("hidden")) {
      await refreshNotifs();
    }
  });

  await refreshNotifs();
  connectRealtimeSocket(() => refreshNotifs());
}

export function renderBarChart(container, rows, colorClass = "green", emptyText = "No data yet.") {
  if (!container) return;
  if (!rows || !rows.length) {
    container.innerHTML = `<div style="color:var(--slate-500);font-size:0.86rem;">${escapeHtml(emptyText)}</div>`;
    return;
  }
  const maxVal = Math.max(1, ...rows.map((r) => Number(r.value || 0)));
  container.innerHTML = rows
    .map((r) => {
      const pct = Math.max(3, Math.round((Number(r.value || 0) / maxVal) * 100));
      return `
      <div class="chart-row">
        <span style="text-transform:capitalize;color:var(--slate-700);font-weight:500;">${escapeHtml(r.label)}</span>
        <div class="bar-track"><div class="bar-fill ${colorClass}" style="width:${pct}%;"></div></div>
        <strong style="text-align:right;color:var(--green-950);">${escapeHtml(r.value)}</strong>
      </div>`;
    })
    .join("");
}

export async function promptAndSubmitReview(targetType, targetId, targetName) {
  const ratingStr = prompt(`Rate ${targetName} (1 to 5 stars):`, "5");
  if (!ratingStr) return;
  const rating = Number(ratingStr);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    showToast("Please enter an integer rating between 1 and 5.", "error");
    return;
  }
  const comment = prompt("Add an optional review comment:") || "";
  try {
    const res = await apiRequest("/api/reviews", {
      method: "POST",
      body: { target_type: targetType, target_id: targetId, rating, comment },
    });
    showToast(`Review submitted! Average rating: ${res.average_rating} ★`, "success");
  } catch (err) {
    showToast(err.message, "error");
  }
}
