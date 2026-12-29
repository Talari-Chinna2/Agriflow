import { loadPublicConfig } from "./config.js";
import { signInUser, registerUser } from "./auth.js";
import { initLanguageToggle, getLanguage } from "./i18n.js";
import { renderSimulatedBanner, setButtonLoading, showAlert, showToast } from "./ui.js";

function clearFieldErrors(form) {
  form.querySelectorAll(".field-error").forEach((el) => {
    el.textContent = "";
  });
}

function showFieldErrors(form, details) {
  if (!details || typeof details !== "object") return;
  Object.entries(details).forEach(([field, msg]) => {
    const errEl = form.querySelector(`[data-error-for="${field}"]`);
    if (errEl) errEl.textContent = msg;
  });
}

async function initAuthPage() {
  initLanguageToggle();

  let cfg = { is_simulated: false, auth_mode: "demo" };
  try {
    cfg = await loadPublicConfig();
    renderSimulatedBanner(cfg.is_simulated);
  } catch (err) {
    const alertBox = document.getElementById("auth-alert");
    showAlert(
      alertBox,
      "Cannot reach the MangoFlow Flask API. Start it with: python backend/run.py",
      "error"
    );
  }

  // LOGIN PAGE
  const loginForm = document.getElementById("login-form");
  if (loginForm) {
    const demoBox = document.getElementById("demo-credentials-box");
    if (demoBox) {
      demoBox.classList.remove("hidden");
      demoBox.querySelectorAll(".demo-cred-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          document.getElementById("email").value = btn.dataset.email;
          document.getElementById("password").value = btn.dataset.password;
          showToast(`Filled ${btn.dataset.role} login credentials.`, "info", 2200);
        });
      });
    }

    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const alertBox = document.getElementById("auth-alert");
      const submitBtn = document.getElementById("login-submit-btn");
      showAlert(alertBox, "");
      clearFieldErrors(loginForm);

      const email = document.getElementById("email").value.trim();
      const password = document.getElementById("password").value;

      if (!email || !password) {
        showAlert(alertBox, "Please enter both your email address and password.", "error");
        return;
      }

      setButtonLoading(submitBtn, true, "Signing in...");
      try {
        const result = await signInUser(email, password);
        showToast("Signed in! Redirecting to your dashboard...", "success", 2000);
        window.location.href = result.dashboard_url;
      } catch (err) {
        showAlert(alertBox, err.message || "Sign in failed. Please check your credentials.", "error");
      } finally {
        setButtonLoading(submitBtn, false);
      }
    });
  }

  // REGISTER PAGE
  const registerForm = document.getElementById("register-form");
  if (registerForm) {
    const roleOptions = registerForm.querySelectorAll(".role-option");
    const facilityFields = document.getElementById("facility-extra-fields");
    const transporterFields = document.getElementById("transporter-extra-fields");

    function updateRoleUI(selectedRole) {
      roleOptions.forEach((opt) => {
        const input = opt.querySelector("input");
        const isMatch = input.value === selectedRole;
        input.checked = isMatch;
        opt.classList.toggle("selected", isMatch);
      });
      facilityFields?.classList.toggle("hidden", selectedRole !== "facility_operator");
      transporterFields?.classList.toggle("hidden", selectedRole !== "transporter");
    }

    // Pre-select role from URL query parameter (?role=facility_operator)
    const params = new URLSearchParams(window.location.search);
    const initialRole = ["farmer", "facility_operator", "transporter", "driver"].includes(params.get("role"))
      ? params.get("role")
      : "farmer";
    updateRoleUI(initialRole);

    roleOptions.forEach((opt) => {
      opt.addEventListener("click", () => {
        const val = opt.querySelector("input").value;
        updateRoleUI(val);
      });
    });

    registerForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const alertBox = document.getElementById("auth-alert");
      const submitBtn = document.getElementById("register-submit-btn");
      showAlert(alertBox, "");
      clearFieldErrors(registerForm);

      const selectedRole = registerForm.querySelector('input[name="role"]:checked')?.value || "farmer";
      const password = document.getElementById("password").value;
      const confirmPassword = document.getElementById("confirm_password").value;

      if (password !== confirmPassword) {
        showFieldErrors(registerForm, { confirm_password: "Passwords do not match." });
        return;
      }

      const payload = {
        role: selectedRole,
        display_name: document.getElementById("display_name").value.trim(),
        email: document.getElementById("email").value.trim(),
        phone: document.getElementById("phone").value.trim(),
        password,
        village: document.getElementById("village").value.trim(),
        district: document.getElementById("district").value.trim(),
        state: document.getElementById("state").value.trim() || "Andhra Pradesh",
        preferred_language: getLanguage(),
      };

      if (selectedRole === "facility_operator") {
        payload.facility_name = document.getElementById("facility_name").value.trim();
        payload.facility_type = document.getElementById("facility_type").value;
      } else if (selectedRole === "transporter") {
        payload.company_name = document.getElementById("company_name").value.trim();
        payload.vehicle_type = document.getElementById("vehicle_type").value;
      }

      setButtonLoading(submitBtn, true, "Creating account...");
      try {
        const result = await registerUser(payload);
        showToast("Account created! Opening your dashboard...", "success", 2200);
        window.location.href = result.dashboard_url;
      } catch (err) {
        showAlert(alertBox, err.message || "Could not create account.", "error");
        showFieldErrors(registerForm, err.details);
      } finally {
        setButtonLoading(submitBtn, false);
      }
    });
  }
}

initAuthPage();
