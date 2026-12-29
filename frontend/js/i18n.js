/**
 * MangoFlow Internationalization (English & Telugu - తెలుగు)
 * Groundwork built in Phase 1; expanded across Phases 2–6.
 */

const TRANSLATIONS = {
  en: {
    brand_tagline: "From Farm to Facility, Smarter and Faster.",
    nav_features: "Features",
    nav_roles: "Roles",
    nav_roadmap: "Phases",
    nav_login: "Sign In",
    nav_register: "Get Started",
    hero_eyebrow: "Mango-First AgriTech Logistics Platform",
    hero_title: "Smart Mango Logistics, Facility Matching & Booking",
    hero_lead:
      "Connect mango farmers, processing factories, warehouses, cold storages, procurement centres, and transporters in one transparent platform. Support for bananas, tomatoes, onions, chillies, paddy, wheat, maize and more.",
    hero_cta_primary: "Create Account",
    hero_cta_secondary: "Sign In to Dashboard",
    sim_banner_text: "Connected to MongoDB with seeded demonstration accounts.",
    login_title: "Welcome back to MangoFlow",
    login_subtitle: "Sign in to access your role-based logistics dashboard.",
    register_title: "Join MangoFlow",
    register_subtitle: "Register as a Farmer, Facility Operator, or Transporter.",
    btn_sign_out: "Sign Out",
    btn_save_profile: "Save Account Settings",
    account_section_title: "Account Profile & Language",
  },
  te: {
    brand_tagline: "పొలం నుండి ఫ్యాక్టరీ వరకు, మరింత స్మార్ట్‌గా మరియు వేగంగా.",
    nav_features: "ఫీచర్లు",
    nav_roles: "పాత్రలు",
    nav_roadmap: "దశలు",
    nav_login: "లాగిన్",
    nav_register: "నమోదు చేసుకోండి",
    hero_eyebrow: "మామిడి ప్రధాన అగ్రిటెక్ లాజిస్టిక్స్ ప్లాట్‌ఫారమ్",
    hero_title: "స్మార్ట్ మామిడి లాజిస్టిక్స్, ఫెసిలిటీ మ్యాచింగ్ & బుకింగ్",
    hero_lead:
      "మామిడి రైతులు, ప్రాసెసింగ్ ఫ్యాక్టరీలు, గోదాములు, కోల్డ్ స్టోరేజ్, కొనుగోలు కేంద్రాలు మరియు రవాణాదారులను ఒకే ప్లాట్‌ఫారమ్‌పై కలుపుతుంది. అరటి, టమోటా, ఉల్లి, మిర్చి, వరి, గోధుమ, మొక్కజొన్న పంటలకు కూడా మద్దతు.",
    hero_cta_primary: "ఖాతా సృష్టించండి",
    hero_cta_secondary: "డ్యాష్‌బోర్డ్‌కు లాగిన్",
    sim_banner_text: "MongoDB డేటాబేస్‌కు కనెక్ట్ చేయబడింది.",
    login_title: "MangoFlow కు తిరిగి స్వాగతం",
    login_subtitle: "మీ డ్యాష్‌బోర్డ్‌ను తెరవడానికి సైన్ ఇన్ చేయండి.",
    register_title: "MangoFlow లో చేరండి",
    register_subtitle: "రైతు, ఫెసిలిటీ ఆపరేటర్ లేదా రవాణాదారుగా నమోదు చేసుకోండి.",
    btn_sign_out: "సైన్ అవుట్",
    btn_save_profile: "ప్రొఫైల్ సేవ్ చేయండి",
    account_section_title: "ఖాతా ప్రొఫైల్ & భాష",
  },
};

const LANG_KEY = "mangoflow_lang";

export function getLanguage() {
  const saved = localStorage.getItem(LANG_KEY);
  return saved === "te" ? "te" : "en";
}

export function setLanguage(lang) {
  const normalized = lang === "te" ? "te" : "en";
  localStorage.setItem(LANG_KEY, normalized);
  document.documentElement.lang = normalized;
  applyTranslations(normalized);
  document.querySelectorAll(".lang-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.lang === normalized);
  });
}

export function t(key, fallback = "") {
  const lang = getLanguage();
  return TRANSLATIONS[lang]?.[key] || TRANSLATIONS.en[key] || fallback || key;
}

export function applyTranslations(lang = getLanguage()) {
  const dict = TRANSLATIONS[lang] || TRANSLATIONS.en;
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.getAttribute("data-i18n");
    if (dict[key]) el.textContent = dict[key];
  });
}

export function initLanguageToggle() {
  const current = getLanguage();
  document.documentElement.lang = current;
  applyTranslations(current);
  document.querySelectorAll(".lang-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.lang === current);
    btn.addEventListener("click", () => setLanguage(btn.dataset.lang));
  });
}
