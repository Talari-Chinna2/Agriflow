/**
 * Centralized API client with Bearer token injection and consistent error handling.
 */

import { getApiBaseUrl } from "./config.js";

const TOKEN_STORAGE_KEY = "mangoflow_auth_token";

export function getStoredToken() {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export class ApiError extends Error {
  constructor(message, status, code = "API_ERROR", details = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function apiRequest(path, options = {}) {
  const {
    method = "GET",
    body = null,
    token = getStoredToken(),
    auth = true,
  } = options;

  const headers = {
    Accept: "application/json",
  };
  if (body !== null) {
    headers["Content-Type"] = "application/json";
  }
  if (auth && token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  let response;
  try {
    response = await fetch(`${getApiBaseUrl()}${path}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
    });
  } catch (networkErr) {
    throw new ApiError(
      "Cannot reach the MangoFlow server. Make sure the Node.js Express backend is running on port 5000.",
      0,
      "NETWORK_ERROR"
    );
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError(
      `Unexpected server response (HTTP ${response.status}).`,
      response.status,
      "INVALID_JSON"
    );
  }

  if (!response.ok || !payload.success) {
    const errObj = payload?.error || {};
    throw new ApiError(
      errObj.message || `Request failed with status ${response.status}.`,
      response.status,
      errObj.code || "REQUEST_FAILED",
      errObj.details || null
    );
  }

  return payload.data;
}
