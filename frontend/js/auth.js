/**
 * MangoFlow (AgriFlow) Authentication Client — JWT + bcrypt (MongoDB / Express backend).
 * Replaces Firebase Authentication Web SDK completely.
 */

import { apiRequest, getStoredToken, setStoredToken } from "./api.js";

const USER_CACHE_KEY = "mangoflow_user_cache";

export function getCachedUser() {
  try {
    const raw = localStorage.getItem(USER_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function setCachedUser(user) {
  if (user) {
    localStorage.setItem(USER_CACHE_KEY, JSON.stringify(user));
  } else {
    localStorage.removeItem(USER_CACHE_KEY);
  }
}

export async function signInUser(email, password) {
  const data = await apiRequest("/api/auth/login", {
    method: "POST",
    body: { email, password },
    auth: false,
  });
  setStoredToken(data.token);
  setCachedUser(data.user);
  return data;
}

export async function registerUser(formData) {
  const result = await apiRequest("/api/auth/register", {
    method: "POST",
    body: formData,
    auth: false,
  });
  setStoredToken(result.token);
  setCachedUser(result.user);
  return result;
}

export async function fetchCurrentSession() {
  const token = getStoredToken();
  if (!token) return null;
  try {
    const data = await apiRequest("/api/auth/me", { method: "GET", token });
    setCachedUser(data.user);
    return data;
  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      setStoredToken(null);
      setCachedUser(null);
      return null;
    }
    throw err;
  }
}

export async function signOutUser() {
  const token = getStoredToken();
  if (token) {
    try {
      await apiRequest("/api/auth/logout", { method: "POST", token });
    } catch {
      // Ensure local session is always cleared even if server is unreachable
    }
  }
  setStoredToken(null);
  setCachedUser(null);
  window.location.href = "/login.html";
}
