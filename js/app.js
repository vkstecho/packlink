
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged, RecaptchaVerifier, signInWithPhoneNumber, signOut }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { initializeFirestore, memoryLocalCache,
  collection, doc, getDoc, getDocFromServer, getDocsFromServer, getDocs, setDoc, addDoc, updateDoc, deleteDoc, onSnapshot,
  query, where, orderBy, limit, startAfter, startAt, endAt, documentId, serverTimestamp, writeBatch, arrayUnion, arrayRemove, runTransaction }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getStorage, ref as sref, uploadBytes, getDownloadURL }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";

import { firebaseConfig, SUPER_ADMIN, practiceContentBaseUrl } from "./config.js";
import { $, $$, esc, linkify, colors, colorOf, initial, toast, sheet, closeSheet, confirmSheet, fmtTime, shrink } from "./utils.js";
import { applicationDestination, jobSkills, openJobApplication } from "./job-application.js";
import { initResume, resetResume } from "./resume.js";
import { loadRoleSet, roleKey, validatePracticeSet } from "./practice-content.js";
import { showInterviewPractice } from "./interview-practice.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app); auth.languageCode = "en";
const db = initializeFirestore(app, { localCache: memoryLocalCache() });
const storage = getStorage(app);

/* ---------- device remember + PIN / fingerprint ---------- */
const DEV_KEY = "packlink_device_v1";
function loadDeviceCred() {
  try { return JSON.parse(localStorage.getItem(DEV_KEY) || "null"); } catch { return null; }
}
function saveDeviceCred(data) {
  localStorage.setItem(DEV_KEY, JSON.stringify(data));
}
function clearDeviceCred() {
  localStorage.removeItem(DEV_KEY);
}
async function hashPin(pin) {
  const enc = new TextEncoder().encode("packlink|" + pin);
  const buf = await crypto.subtle.digest("SHA-256", enc);
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function bioSupported() {
  return !!(window.PublicKeyCredential && navigator.credentials);
}

/* splash safety – never leave user stuck (auth/network hang) */
function forceClearSplash() {
  const s = document.getElementById("splash");
  if (!s) return;
  s.classList.add("out");
  s.style.display = "none";
  const app = document.getElementById("app");
  const lock = document.getElementById("appLock");
  const login = document.getElementById("login");
  const pending = document.getElementById("pending");
  const welcome = document.getElementById("welcomeVerify");
  const anyVisible =
    (app && !app.classList.contains("hide")) ||
    (lock && !lock.classList.contains("hide")) ||
    (login && !login.classList.contains("hide")) ||
    (pending && !pending.classList.contains("hide")) ||
    (welcome && !welcome.classList.contains("hide"));
  if (!anyVisible) {
    const land = document.getElementById("landing");
    if (land) land.classList.remove("hide");
    else login?.classList.remove("hide");
  }
}
setTimeout(forceClearSplash, 3500);

function withTimeout(promise, ms, fallback) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms))
  ]);
}

/* ---------- theme ---------- */
function applyTheme(t) {
  document.documentElement.setAttribute("data-theme", t === "dark" ? "dark" : "light");
  localStorage.setItem("packlink-theme", t);
  const btn = $("#themeBtn"); if (btn) btn.textContent = t === "dark" ? "Light mode" : "Dark mode";
}
(function initTheme() {
  const saved = localStorage.getItem("packlink-theme");
  const preferDark = matchMedia("(prefers-color-scheme: dark)").matches;
  applyTheme(saved || (preferDark ? "dark" : "light"));
})();
document.addEventListener("click", (e) => { if (e.target.id === "themeBtn") applyTheme(document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark"); });

/* ---------- notifications ---------- */
let notifEnabled = localStorage.getItem("packlink-notif") === "1";
function refreshNotifBtn() {
  const b = $("#notifBtn"); if (!b) return;
  if (!("Notification" in window)) { b.textContent = "Not supported"; b.disabled = true; return; }
  if (Notification.permission === "granted" && notifEnabled) b.textContent = "On";
  else if (Notification.permission === "denied") b.textContent = "Blocked";
  else b.textContent = notifEnabled ? "On" : "Enable";
}
async function enableNotifs() {
  if (!("Notification" in window)) return toast("Notifications not supported");
  if (Notification.permission === "denied") return toast("Notifications blocked in browser settings");
  const p = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  notifEnabled = p === "granted";
  localStorage.setItem("packlink-notif", notifEnabled ? "1" : "0");
  refreshNotifBtn();
  toast(notifEnabled ? "Notifications enabled" : "Permission denied");
}
document.addEventListener("click", (e) => { if (e.target.id === "notifBtn") enableNotifs(); });
function notifyNewMsg(name, text) {
  if (!notifEnabled || Notification.permission !== "granted" || document.hasFocus() && curPage === "chat") return;
  try {
    const n = new Notification(name || "PackLink – Packaging Industry Network", { body: text || "New message", icon: "/Assets/icon-192.png", tag: "packlink-msg" });
    n.onclick = () => { window.focus(); n.close(); };
  } catch {}
}

/* ---------- sheet + keyboard ---------- */
$("#scrim").addEventListener("click", (e) => { if (e.target.id === "scrim") closeSheet(); });
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeSheet();
  if ((e.ctrlKey || e.metaKey) && e.key === "k") {
    e.preventDefault();
    if (curPage === "chat") $("#cSearch")?.focus();
    else if (curPage === "members") $("#mSearch")?.focus();
    else if (curPage === "jobs") $("#jSearch")?.focus();
    else if (curPage === "resume") $("#resumeRoot")?.querySelector("input,textarea")?.focus();
  }
});


/* ---------- PWA install + share (Man Power-style) ---------- */
let deferredPrompt = window.__plDeferredPrompt || null;
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
const isAndroid = /android/i.test(navigator.userAgent);

function isStandaloneApp() {
  return standalone || window.__plPwaInstalled === true ||
    (window.matchMedia && matchMedia("(display-mode: standalone)").matches);
}

function showInstallBar(v) {
  const bar = $("#installBar");
  if (bar) bar.classList.toggle("hide", !v);
  document.body.classList.toggle("hasBar", !!v);
}

function canOfferInstall() {
  if (isStandaloneApp()) return false;
  if (deferredPrompt || window.__plDeferredPrompt) return true;
  if (isIOS || isAndroid) return true;
  return true; // still show guidance on desktop browsers
}

function refreshInstallUI() {
  deferredPrompt = deferredPrompt || window.__plDeferredPrompt || null;
  const can = canOfferInstall();
  // Never cover the landing header — Install is already in hero/nav there
  const onLanding = !!$("#landing") && !$("#landing").classList.contains("hide");
  showInstallBar(can && !onLanding && !sessionStorage.getItem("barX") && !isStandaloneApp());
  const hideInstall = isStandaloneApp();
  ["installBtn2", "pwaInstallBtn", "loginPwaBtn", "ldInstallTop", "ldInstallHero"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (hideInstall) el.classList.add("hide");
    else el.classList.remove("hide");
  });
}
window.refreshInstallUI = refreshInstallUI;

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredPrompt = e;
  window.__plDeferredPrompt = e;
  refreshInstallUI();
});
window.addEventListener("appinstalled", () => {
  deferredPrompt = null;
  window.__plDeferredPrompt = null;
  refreshInstallUI();
  toast("PackLink installed");
});

function openInstallHelpModal() {
  const modal = document.getElementById("plInstallModal");
  const body = document.getElementById("plInstallBody");
  const choices = document.getElementById("plInstallChoices");
  const okBtn = document.getElementById("plInstallOk");
  if (!modal || !body) {
    const isiOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    toast(isiOS ? "iPhone: Share → Add to Home Screen" : "Browser menu → Install app / Add to Home screen");
    return;
  }
  if (choices) choices.classList.add("hide");
  body.classList.remove("hide");
  if (okBtn) okBtn.classList.remove("hide");
  const title = $("#plInstallTitle");
  if (title) title.textContent = "Install on this device";
  const isiOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (isiOS) {
    body.innerHTML = `<p>Install PackLink on iPhone / iPad:</p>
      <ol>
        <li>Open this site in <b>Safari</b></li>
        <li>Tap the <b>Share</b> button</li>
        <li>Scroll and tap <b>Add to Home Screen</b></li>
        <li>Tap <b>Add</b></li>
      </ol>`;
  } else if (/Android/i.test(navigator.userAgent)) {
    body.innerHTML = `<p>Prefer the Play Store app when available.</p>
      <p>Or install from browser:</p>
      <ol>
        <li>Open this site in <b>Chrome</b></li>
        <li>Menu → <b>Install app</b> / <b>Add to Home screen</b></li>
        <li>Confirm <b>Install</b></li>
      </ol>`;
  } else {
    body.innerHTML = `<p>Install PackLink on Windows / desktop:</p>
      <ol>
        <li>Look for an <b>Install</b> icon in the address bar (Chrome / Edge)</li>
        <li>Or open the browser menu → <b>Install app</b> / <b>Apps</b></li>
      </ol>`;
  }
  modal.classList.remove("hide");
}

function openInstallChoiceModal() {
  openLinkChoiceModal("install");
}

async function doPwaInstall() {
  const prompt = deferredPrompt || window.__plDeferredPrompt;
  if (prompt) {
    try {
      prompt.prompt();
      await prompt.userChoice;
    } catch (e) {}
    deferredPrompt = null;
    window.__plDeferredPrompt = null;
    refreshInstallUI();
    $("#plInstallModal")?.classList.add("hide");
    return;
  }
  openInstallHelpModal();
}

/** Landing / Install buttons → choose Android Play Store or iOS/Windows PWA */
function doInstall() {
  openInstallChoiceModal();
}
window.triggerFPInstall = doInstall;

const PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=com.vkstech.packlink";
const WEB_APP_URL = "https://packlink.vkstech.com/";

function openLinkChoiceModal(mode) {
  // mode: "install" | "share"
  const modal = document.getElementById("plInstallModal");
  if (!modal) {
    if (mode === "install") doPwaInstall();
    else window.open(WEB_APP_URL, "_blank");
    return;
  }
  const choices = document.getElementById("plInstallChoices");
  const body = document.getElementById("plInstallBody");
  const okBtn = document.getElementById("plInstallOk");
  const title = document.getElementById("plInstallTitle");
  const sub = modal.querySelector(".pl-install-sub");
  if (title) title.textContent = mode === "share" ? "Share PackLink" : "Install PackLink";
  if (sub) sub.textContent = mode === "share" ? "Choose a link to share" : "Choose your device";
  // Update option labels for share vs install
  const andText = document.querySelector("#plInstallAndroid .pl-opt-text");
  const pwaText = document.querySelector("#plInstallPwa .pl-opt-text");
  if (andText) {
    andText.innerHTML = mode === "share"
      ? "<strong>Android – Play Store</strong><small>Share Google Play link</small>"
      : "<strong>Android</strong><small>Get it on Google Play</small>";
  }
  if (pwaText) {
    pwaText.innerHTML = mode === "share"
      ? "<strong>iOS / Windows / Web</strong><small>Share packlink.vkstech.com</small>"
      : "<strong>iOS / Windows</strong><small>Install as app (PWA)</small>";
  }
  const andLink = document.getElementById("plInstallAndroid");
  if (andLink) {
    andLink.href = PLAY_STORE_URL;
    andLink.dataset.mode = mode;
  }
  const pwaBtn = document.getElementById("plInstallPwa");
  if (pwaBtn) pwaBtn.dataset.mode = mode;

  if (choices) choices.classList.remove("hide");
  if (body) { body.classList.add("hide"); body.innerHTML = ""; }
  if (okBtn) okBtn.classList.add("hide");
  modal.classList.remove("hide");
}

async function shareApp() {
  openLinkChoiceModal("share");
}
window.shareApp = shareApp;

async function shareSpecificLink(url, label) {
  const data = {
    title: "PackLink – Packaging Industry Network",
    text: label === "play"
      ? "Install PackLink on Android from Google Play"
      : "Join PackLink — packaging industry network (works on iOS, Windows & web)",
    url
  };
  try {
    if (navigator.share) {
      await navigator.share(data);
      return;
    }
  } catch (e) {
    if (e && e.name === "AbortError") return;
  }
  try {
    await navigator.clipboard.writeText(url);
    toast(label === "play" ? "Play Store link copied" : "Web app link copied");
  } catch (e2) {
    toast(url);
  }
}


function wireInstallShareClicks() {
  const bind = (id, fn) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      fn(e);
    };
  };
  bind("installBtn", doInstall);
  bind("installBtn2", doInstall);
  bind("loginPwaBtn", doInstall);
  bind("pwaInstallBtn", doInstall);
  bind("ldInstallTop", doInstall);
  bind("ldInstallHero", doInstall);
  bind("shareAppBtn", shareApp);
  bind("loginShareBtn", shareApp);
  bind("shareBtnProfile", shareApp);
  bind("plInstallClose", () => document.getElementById("plInstallModal")?.classList.add("hide"));
  bind("plInstallOk", () => document.getElementById("plInstallModal")?.classList.add("hide"));

  const and = document.getElementById("plInstallAndroid");
  if (and) {
    and.addEventListener("click", (e) => {
      const mode = and.dataset.mode || "install";
      if (mode === "share") {
        e.preventDefault();
        shareSpecificLink(PLAY_STORE_URL, "play");
        document.getElementById("plInstallModal")?.classList.add("hide");
      } else {
        // install: let the link open Play Store; close modal
        setTimeout(() => document.getElementById("plInstallModal")?.classList.add("hide"), 200);
      }
    });
  }
  const pwa = document.getElementById("plInstallPwa");
  if (pwa) {
    pwa.onclick = (e) => {
      e.preventDefault();
      const mode = pwa.dataset.mode || "install";
      document.getElementById("plInstallModal")?.classList.add("hide");
      if (mode === "share") {
        shareSpecificLink(WEB_APP_URL, "web");
      } else {
        doPwaInstall();
      }
    };
  }
  const x = document.getElementById("installX");
  if (x) x.onclick = () => { sessionStorage.setItem("barX", "1"); showInstallBar(false); };
  const modal = document.getElementById("plInstallModal");
  if (modal) modal.addEventListener("click", (e) => { if (e.target === modal) modal.classList.add("hide"); });
}
// Defer wiring so DOM is ready even if module evaluates early
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => { wireInstallShareClicks(); refreshInstallUI(); });
} else {
  wireInstallShareClicks();
  refreshInstallUI();
}
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js?v=4.1-join-review").then((reg) => {
      try { reg.update(); } catch (_) {}
    }).catch(() => {});
  });
}

/* ---------- Landing → Login ---------- */
function showLanding() {
  $("#landing")?.classList.remove("hide");
  $("#login")?.classList.add("hide");
  $("#app")?.classList.add("hide");
  try { initLandingLangShare(); } catch (_) {}
  try { refreshInstallUI(); } catch (_) {}
}
function showLoginFromLanding() {
  // exported for inline fallback
  $("#landing")?.classList.add("hide");
  $("#login")?.classList.remove("hide");
  $("#app")?.classList.add("hide");
  try { window.scrollTo(0, 0); } catch (e) {}
  try { refreshInstallUI(); } catch (_) {}
  showDeviceOrPhoneStep();
}
function showDeviceOrPhoneStep() {
  const cred = loadDeviceCred();
  loginErr("");
  $("#stepOtp")?.classList.add("hide");
  $("#login")?.classList.remove("otp-step");
  if (cred && cred.phone && cred.pinHash) {
    $("#stepPhone")?.classList.add("hide");
    $("#stepDevice")?.classList.remove("hide");
    if ($("#devPhoneShow")) $("#devPhoneShow").value = cred.phone;
    if ($("#devPin")) $("#devPin").value = "";
    const bioBtn = $("#devBioLogin");
    if (bioBtn) bioBtn.style.display = (cred.bio && bioSupported()) ? "block" : "none";
  } else {
    $("#stepDevice")?.classList.add("hide");
    $("#stepPhone")?.classList.remove("hide");
  }
}
["ldLoginTop", "ldLoginHero", "ldLoginFoot", "ldLoginMid"].forEach((id) => {
  const el = document.getElementById(id);
  if (el) el.onclick = showLoginFromLanding;
});
window.showLoginFromLanding = showLoginFromLanding;

/* ---------- Landing: EN / Hindi + WhatsApp share ---------- */
const LD_I18N = {
  en: {
    navTag: "Packaging industry network",
    install: "Install",
    login: "Log in",
    eyebrow: "🇮🇳 Made in India · Packaging industry only",
    heroTitle: "Find colleagues.<br><span>Find packaging jobs.</span>",
    lead: "Members-only network for film, converting, printing & plant professionals — not a public job board full of strangers.",
    statTxt: "Members already inside",
    trust1: "See people from your company",
    trust2: "Jobs with skills & urgent hires",
    trust3: "No 1024 member limit",
    trust4: "Free for members",
    loginOtp: "Join PackLink / Log in with OTP",
    installApp: "Install app",
    note: "If your number is already registered, OTP works in seconds. Android on Play Store · iOS & Windows via Install.",
    purposeTitle: "Built for packaging people",
    purposeSub: "For operators, engineers, supervisors, managers, vendors and plant teams — Uflex, Jindal, Cosmo, GLS and the wider ecosystem.",
    card1t: "Find your colleagues",
    card1p: "Search by company, plant, designation & department. One tap: My company.",
    card2t: "Jobs that fit the plant",
    card2p: "Hiring & seeking posts with skills, CTC, experience and urgent-hire tags.",
    card3t: "Industry chats",
    card3p: "Group chat and private messages with approved members.",
    card4t: "Real plant context",
    card4p: "Profiles with company, plant/city and role — so you know who you are talking to.",
    card5t: "Resume workspace",
    card5p: "Build an ATS-friendly resume in-app, or open the free VKS Resume Builder.",
    card6t: "Grows past WhatsApp",
    card6p: "WhatsApp groups stop at 1024. PackLink has no member limit for the industry.",
    compareTitle: "Why not only WhatsApp?",
    waTitle: "WhatsApp group",
    wa1: "Max 1024 members",
    wa2: "Hard to search who works where",
    wa3: "Jobs get buried in chat",
    wa4: "Open to whoever is added",
    pl1: "Unlimited members",
    pl2: "Directory by company & plant",
    pl3: "Dedicated job board",
    pl4: "Verified mobiles only",
    howTitle: "How to join",
    step1t: "Enter your mobile",
    step1p: "Use the number already registered for your plant / group.",
    step2t: "Enter the OTP",
    step2p: "No password to remember. Takes a few seconds.",
    step3t: "Complete your profile",
    step3p: "Add company, plant, designation — then explore colleagues and jobs.",
    step4t: "Install for daily use",
    step4p: "Home-screen app on Android, iPhone or Windows.",
    shareTitle: "Share with your WhatsApp group",
    shareSub: "Copy this invite or open WhatsApp with a ready message. Best for groups where numbers are already on PackLink.",
    shareWa: "Share on WhatsApp",
    shareCopy: "Copy message",
    footerBy: 'by <a href="https://vkstech.com" target="_blank" rel="noopener">VKS Tech</a> · <a href="/privacy.html">Privacy</a>',
    shareMsg: "PackLink — packaging industry network (members only).\n\n• Find colleagues by company & plant\n• Jobs with skills & urgent hires\n• No 1024 WhatsApp limit\n• Free for members\n\nIf your number is already registered, open the link and log in with OTP:\n"
  },
  hi: {
    navTag: "पैकेजिंग इंडस्ट्री नेटवर्क",
    install: "इंस्टॉल",
    login: "लॉग इन",
    eyebrow: "🇮🇳 मेड इन इंडिया · केवल पैकेजिंग इंडस्ट्री",
    heroTitle: "सहकर्मी खोजें।<br><span>पैकेजिंग जॉब्स खोजें।</span>",
    lead: "फिल्म, कन्वर्टिंग, प्रिंटिंग और प्लांट प्रोफेशनल्स के लिए मेंबर-ओनली नेटवर्क — अजनबियों वाला आम जॉब बोर्ड नहीं।",
    statTxt: "सदस्य पहले से जुड़े हैं",
    trust1: "अपनी कंपनी के लोग देखें",
    trust2: "स्किल और अर्जेंट हायर वाली जॉब्स",
    trust3: "1024 मेंबर की सीमा नहीं",
    trust4: "सदस्यों के लिए मुफ़्त",
    loginOtp: "पैकलिंक से जुड़ें / OTP लॉग इन",
    installApp: "ऐप इंस्टॉल करें",
    note: "अगर आपका नंबर रजिस्टर्ड है तो OTP सेकंडों में लग जाता है। Android Play Store · iOS और Windows इंस्टॉल से।",
    purposeTitle: "पैकेजिंग वालों के लिए",
    purposeSub: "ऑपरेटर, इंजीनियर, सुपरवाइजर, मैनेजर, वेंडर और प्लांट टीम — Uflex, Jindal, Cosmo, GLS और पूरा इकोसिस्टम।",
    card1t: "अपने सहकर्मी खोजें",
    card1p: "कंपनी, प्लांट, पद और विभाग से खोजें। एक टैप: My company.",
    card2t: "प्लांट के हिसाब से जॉब्स",
    card2p: "हायरिंग और सीकिंग — स्किल, CTC, अनुभव और अर्जेंट टैग के साथ।",
    card3t: "इंडस्ट्री चैट",
    card3p: "स्वीकृत सदस्यों से ग्रुप और निजी चैट करें।",
    card4t: "असली प्लांट कॉन्टेक्स्ट",
    card4p: "प्रोफाइल में कंपनी, प्लांट/शहर और पद — जानें किससे बात हो रही है।",
    card5t: "रिज्यूमे वर्कस्पेस",
    card5p: "ऐप में ATS-फ्रेंडली रिज्यूमे बनाएं, या फ्री VKS Resume Builder खोलें।",
    card6t: "WhatsApp से आगे",
    card6p: "WhatsApp ग्रुप 1024 पर रुकते हैं। PackLink में मेंबर लिमिट नहीं।",
    compareTitle: "केवल WhatsApp क्यों नहीं?",
    waTitle: "WhatsApp ग्रुप",
    wa1: "अधिकतम 1024 मेंबर",
    wa2: "कौन कहाँ काम करता है ढूँढना मुश्किल",
    wa3: "जॉब्स चैट में दब जाती हैं",
    wa4: "जो भी ऐड हो जाए",
    pl1: "असीमित मेंबर",
    pl2: "कंपनी और प्लांट डायरेक्टरी",
    pl3: "अलग जॉब बोर्ड",
    pl4: "केवल वेरिफाइड मोबाइल",
    howTitle: "कैसे जुड़ें",
    step1t: "अपना मोबाइल डालें",
    step1p: "वही नंबर जिस पर प्लांट / ग्रुप में रजिस्टर हैं।",
    step2t: "OTP डालें",
    step2p: "पासवर्ड याद रखने की जरूरत नहीं। कुछ सेकंड।",
    step3t: "प्रोफाइल पूरा करें",
    step3p: "कंपनी, प्लांट, पद जोड़ें — फिर सहकर्मी और जॉब्स देखें।",
    step4t: "रोज के लिए इंस्टॉल करें",
    step4p: "Android, iPhone या Windows होम स्क्रीन ऐप।",
    shareTitle: "अपने WhatsApp ग्रुप में शेयर करें",
    shareSub: "यह इनवाइट कॉपी करें या तैयार मैसेज के साथ WhatsApp खोलें। उन ग्रुप्स के लिए बेहतर जहाँ नंबर पहले से PackLink पर हैं।",
    shareWa: "WhatsApp पर शेयर",
    shareCopy: "मैसेज कॉपी करें",
    footerBy: '<a href="https://vkstech.com" target="_blank" rel="noopener">VKS Tech</a> द्वारा · <a href="/privacy.html">प्राइवेसी</a>',
    shareMsg: "PackLink — पैकेजिंग इंडस्ट्री नेटवर्क (केवल मेंबर्स)।\n\n• कंपनी और प्लांट से सहकर्मी खोजें\n• स्किल और अर्जेंट हायर वाली जॉब्स\n• WhatsApp जैसी 1024 लिमिट नहीं\n• सदस्यों के लिए मुफ़्त\n\nअगर आपका नंबर रजिस्टर्ड है तो लिंक खोलें और OTP से लॉग इन करें:\n"
  }
};

function landingShareText(lang) {
  const L = LD_I18N[lang] || LD_I18N.en;
  const url = location.origin + location.pathname.replace(/\/$/, "") + "/";
  return (L.shareMsg || LD_I18N.en.shareMsg) + url;
}

function applyLandingLang(lang) {
  const L = LD_I18N[lang] || LD_I18N.en;
  const root = document.getElementById("landing");
  if (!root) return;
  root.setAttribute("data-lang", lang);
  root.querySelectorAll("[data-i18n]").forEach((el) => {
    const k = el.getAttribute("data-i18n");
    if (k && L[k] != null) el.textContent = L[k];
  });
  root.querySelectorAll("[data-i18n-html]").forEach((el) => {
    const k = el.getAttribute("data-i18n-html");
    if (k && L[k] != null) el.innerHTML = L[k];
  });
  root.querySelectorAll(".ld-lang-btn").forEach((b) => {
    const on = b.getAttribute("data-lang-set") === lang;
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  });
  // Keep short label on narrow screens
  const hiBtn = document.getElementById("langHi");
  if (hiBtn) hiBtn.textContent = "हिं";
  const prev = document.getElementById("ldSharePreview");
  if (prev) prev.textContent = landingShareText(lang);
  try { localStorage.setItem("packlink_landing_lang", lang); } catch (_) {}
}

function initLandingLangShare() {
  let lang = "en";
  try {
    const saved = localStorage.getItem("packlink_landing_lang");
    if (saved === "hi" || saved === "en") lang = saved;
  } catch (_) {}
  applyLandingLang(lang);
  const root = document.getElementById("landing");
  if (root && !root.dataset.langWired) {
    root.dataset.langWired = "1";
    root.addEventListener("click", (e) => {
      const btn = e.target.closest(".ld-lang-btn");
      if (btn) {
        e.preventDefault();
        e.stopPropagation();
        applyLandingLang(btn.getAttribute("data-lang-set") || "en");
      }
    });
  }
  const copyBtn = document.getElementById("ldShareCopy");
  const waBtn = document.getElementById("ldShareWa");
  if (copyBtn && !copyBtn.dataset.wired) {
    copyBtn.dataset.wired = "1";
    copyBtn.addEventListener("click", async () => {
      const lang = document.getElementById("landing")?.getAttribute("data-lang") || "en";
      const text = landingShareText(lang);
      try {
        await navigator.clipboard.writeText(text);
        toast(lang === "hi" ? "मैसेज कॉपी हो गया" : "Message copied");
      } catch (_) {
        toast(lang === "hi" ? "कॉपी नहीं हुआ — मैन्युअली चुनें" : "Could not copy — select text manually");
      }
    });
  }
  if (waBtn && !waBtn.dataset.wired) {
    waBtn.dataset.wired = "1";
    waBtn.addEventListener("click", () => {
      const lang = document.getElementById("landing")?.getAttribute("data-lang") || "en";
      const text = landingShareText(lang);
      window.open("https://wa.me/?text=" + encodeURIComponent(text), "_blank", "noopener");
    });
  }
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initLandingLangShare);
} else {
  initLandingLangShare();
}

const resumeScrollBtn = document.getElementById("resumeScrollBtn");
if (resumeScrollBtn) {
  resumeScrollBtn.onclick = () => {
    const root = document.getElementById("resumeRoot");
    if (root) root.scrollIntoView({ behavior: "smooth", block: "start" });
  };
}

/* ---------- country codes (auto-discover) ---------- */
const CC_NAMES = {
  "1": "USA/Canada", "7": "Russia/KZ", "20": "Egypt", "27": "S. Africa",
  "30": "Greece", "31": "Netherlands", "32": "Belgium", "33": "France",
  "34": "Spain", "36": "Hungary", "39": "Italy", "40": "Romania",
  "41": "Switzerland", "43": "Austria", "44": "UK", "45": "Denmark",
  "46": "Sweden", "47": "Norway", "48": "Poland", "49": "Germany",
  "51": "Peru", "52": "Mexico", "54": "Argentina", "55": "Brazil",
  "56": "Chile", "57": "Colombia", "60": "Malaysia", "61": "Australia",
  "62": "Indonesia", "63": "Philippines", "64": "New Zealand", "65": "Singapore",
  "66": "Thailand", "81": "Japan", "82": "S. Korea", "84": "Vietnam",
  "86": "China", "90": "Turkey", "91": "India", "92": "Pakistan",
  "93": "Afghanistan", "94": "Sri Lanka", "95": "Myanmar", "98": "Iran",
  "212": "Morocco", "213": "Algeria", "216": "Tunisia", "218": "Libya",
  "220": "Gambia", "221": "Senegal", "234": "Nigeria", "254": "Kenya",
  "255": "Tanzania", "256": "Uganda", "260": "Zambia", "263": "Zimbabwe",
  "351": "Portugal", "352": "Luxembourg", "353": "Ireland", "354": "Iceland",
  "358": "Finland", "380": "Ukraine", "381": "Serbia", "420": "Czechia",
  "421": "Slovakia", "880": "Bangladesh", "886": "Taiwan", "960": "Maldives",
  "961": "Lebanon", "962": "Jordan", "963": "Syria", "964": "Iraq",
  "965": "Kuwait", "966": "Saudi", "967": "Yemen", "968": "Oman",
  "970": "Palestine", "971": "UAE", "972": "Israel", "973": "Bahrain",
  "974": "Qatar", "975": "Bhutan", "976": "Mongolia", "977": "Nepal",
  "992": "Tajikistan", "993": "Turkmenistan", "994": "Azerbaijan",
  "995": "Georgia", "996": "Kyrgyzstan", "998": "Uzbekistan"
};
const DEFAULT_CCS = ["91","971","966","968","973","974","965","977","880","94","92","234","27","98","60","62","44","31","34","36","1"];
// longest-first for prefix matching
const CC_PREFIXES = Object.keys(CC_NAMES).sort((a, b) => b.length - a.length || a.localeCompare(b));

function loadExtraCCs() {
  try {
    const arr = JSON.parse(localStorage.getItem("packlink-ccs") || "[]");
    return Array.isArray(arr) ? arr.map(String).filter(Boolean) : [];
  } catch { return []; }
}
function persistExtraCC(cc) {
  if (!cc || DEFAULT_CCS.includes(cc)) return;
  const extra = loadExtraCCs();
  if (extra.includes(cc)) return;
  extra.push(cc);
  try { localStorage.setItem("packlink-ccs", JSON.stringify(extra)); } catch {}
}
/** Extract dialing country code digits from an E.164 phone (+91..., +971...). */
function extractCC(e164) {
  const d = String(e164 || "").replace(/\D/g, "");
  if (!d) return null;
  for (const p of CC_PREFIXES) {
    if (d.startsWith(p) && d.length > p.length + 4) return p;
  }
  // heuristic fallback for unknown countries
  if (d.startsWith("1") && d.length >= 11) return "1";
  if (d.length >= 12) return d.slice(0, 3);
  if (d.length >= 11) return d.slice(0, 2);
  return null;
}
function registerCCFromPhone(e164) {
  const cc = extractCC(e164);
  if (!cc || DEFAULT_CCS.includes(cc)) return;
  persistExtraCC(cc);
}
function allCountryCodes() {
  const set = new Set(DEFAULT_CCS);
  loadExtraCCs().forEach((c) => set.add(c));
  try {
    for (const id of membersMap.keys()) {
      const cc = extractCC(id);
      if (cc) set.add(cc);
    }
  } catch {}
  return [...set];
}
function rebuildCCSelect() {
  const sel = document.getElementById("cc");
  if (!sel) return;
  const prev = sel.value || "+91";
  const codes = allCountryCodes().sort((a, b) => {
    if (a === "91") return -1;
    if (b === "91") return 1;
    const na = CC_NAMES[a] || a, nb = CC_NAMES[b] || b;
    return na.localeCompare(nb) || a.localeCompare(b);
  });
  sel.innerHTML = codes.map((c) => {
    const label = CC_NAMES[c] ? `+${c} ${CC_NAMES[c]}` : `+${c}`;
    return `<option value="+${c}">${label}</option>`;
  }).join("");
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
  else sel.value = "+91";
}
// initial populate (membersMap may be empty; still shows defaults + localStorage)
rebuildCCSelect();

/* ---------- login (OTP) ---------- */
let confirmation = null, verifier = null, resendT;
const loginErr = (m) => ($("#loginErr").textContent = m || "");
const niceErr = (e) => ({
  "auth/invalid-phone-number": "Enter a valid mobile number.",
  "auth/too-many-requests": "Too many attempts. Try again after some time.",
  "auth/invalid-verification-code": "Wrong OTP. Check and try again.",
  "auth/code-expired": "OTP expired. Tap Resend OTP.",
  "auth/network-request-failed": "No internet connection."
}[e.code] || e.message || "Something went wrong");

function startResendTimer() {
  let s = 30; const b = $("#resend"); b.disabled = true;
  clearInterval(resendT);
  resendT = setInterval(() => { s--; b.textContent = s > 0 ? `Resend in ${s}s` : "Resend OTP"; if (s <= 0) { b.disabled = false; clearInterval(resendT); } }, 1000);
  b.textContent = "Resend in 30s";
}
async function sendOtp() {
  const cc = $("#cc").value;
  let n = $("#phone").value.replace(/\D/g, "").replace(/^0+/, "");
  if (cc === "+91") { n = n.slice(-10); if (n.length !== 10) return loginErr("Enter your 10-digit mobile number."); }
  else if (n.length < 6 || n.length > 13) return loginErr("Enter a valid mobile number.");
  loginErr(""); $("#sendOtp").disabled = true; $("#sendOtp").textContent = "Sending…";
  try {
    try { verifier?.clear(); } catch {}
    $("#recaptcha").innerHTML = "";
    verifier = new RecaptchaVerifier(auth, "recaptcha", { size: "invisible" });
    confirmation = await signInWithPhoneNumber(auth, cc + n, verifier);
    $("#sentTo").textContent = cc + " " + n;
    $("#stepPhone").classList.add("hide"); $("#stepOtp").classList.remove("hide"); $("#login")?.classList.add("otp-step");
    $("#otp").focus(); startResendTimer();
  } catch (e) { loginErr(niceErr(e)); }
  $("#sendOtp").disabled = false; $("#sendOtp").textContent = "Send OTP";
}
$("#sendOtp").onclick = sendOtp;
$("#resend").onclick = sendOtp;
$("#changeNum").onclick = () => { $("#stepOtp").classList.add("hide"); $("#stepPhone").classList.remove("hide"); $("#login")?.classList.remove("otp-step"); loginErr(""); };
$("#phone").addEventListener("keydown", (e) => { if (e.key === "Enter") sendOtp(); });
let verifying = false;
async function verifyOtp() {
  if (verifying) return;
  const code = $("#otp").value.trim();
  if (code.length !== 6) return loginErr("Enter the 6-digit OTP.");
  verifying = true;
  loginErr(""); $("#verifyOtp").disabled = true; $("#verifyOtp").textContent = "Verifying…";
  try { await confirmation.confirm(code); } catch (e) { loginErr(niceErr(e)); }
  verifying = false;
  $("#verifyOtp").disabled = false; $("#verifyOtp").textContent = "Verify and sign in";
}
$("#verifyOtp").onclick = verifyOtp;
$("#otp").addEventListener("input", (e) => { if (e.target.value.length === 6) verifyOtp(); });

/* ---------- session ---------- */
let me = null, isAdmin = false, unsubs = [], booted = false;
const showSplash = (v) => { const s = $("#splash"); if (v) { s.classList.remove("out"); s.style.display = "flex"; } else { s.classList.add("out"); setTimeout(() => (s.style.display = "none"), 260); } };
const isUnlocked = () => sessionStorage.getItem("packlink_unlocked") === "1";
const setUnlocked = (v) => { if (v) sessionStorage.setItem("packlink_unlocked", "1"); else sessionStorage.removeItem("packlink_unlocked"); };

async function maybeShowAppLock(phone) {
  const cred = loadDeviceCred();
  if (!cred || !cred.pinHash || cred.phone !== phone) {
    setUnlocked(true);
    return false;
  }
  if (isUnlocked()) return false;
  clearJobPractice();
  $("#app")?.classList.add("hide");
  $("#login")?.classList.add("hide");
  $("#landing")?.classList.add("hide");
  $("#pending")?.classList.add("hide");
  $("#welcomeVerify")?.classList.add("hide");
  $("#appLock")?.classList.remove("hide");
  if ($("#lockPin")) $("#lockPin").value = "";
  const bio = $("#lockBio");
  if (bio) bio.style.display = (cred.bio && bioSupported()) ? "block" : "none";
  return true;
}

async function tryUnlockWithPin(pin) {
  const cred = loadDeviceCred();
  if (!cred || !cred.pinHash) return true;
  const h = await hashPin(pin);
  return h === cred.pinHash;
}


/* ---------- Welcome + verify details (after OTP for registered members) ---------- */
function welcomeKey(phone) {
  return "packlink_details_ok_" + String(phone || "");
}
function shouldShowWelcomeVerify(phone, member) {
  try {
    if (localStorage.getItem(welcomeKey(phone)) === "1") {
      const name = (member?.name || "").trim();
      const co = (member?.company || "").trim();
      const looksPhone = !name || (typeof looksLikePhone === "function" && looksLikePhone(name));
      if (!looksPhone && co) return false;
    }
  } catch (_) {}
  return true;
}
function markWelcomeDone(phone) {
  try { localStorage.setItem(welcomeKey(phone), "1"); } catch (_) {}
}
function showWelcomeVerify(member) {
  $("#app")?.classList.add("hide");
  $("#appLock")?.classList.add("hide");
  $("#pending")?.classList.add("hide");
  $("#login")?.classList.add("hide");
  $("#landing")?.classList.add("hide");
  const el = $("#welcomeVerify");
  if (!el) {
    enterAppAfterAuth(member.id, loadDeviceCred() || {});
    return;
  }
  const rawName = (member.name || "").trim();
  const display = rawName && !(typeof looksLikePhone === "function" && looksLikePhone(rawName)) ? rawName : "";
  const hello = $("#wvHello");
  if (hello) {
    hello.textContent = display ? ("Welcome, " + display + "!") : "Welcome to PackLink!";
  }
  if ($("#wvName")) $("#wvName").value = display;
  if ($("#wvCompany")) $("#wvCompany").value = member.company || "";
  if ($("#wvDes")) $("#wvDes").value = member.designation || "";
  if ($("#wvDept")) $("#wvDept").value = member.department || "";
  el.classList.remove("hide");
  showSplash(false);
}
async function enterAppAfterAuth(phone, existingCred) {
  $("#welcomeVerify")?.classList.add("hide");
  const existing = existingCred || loadDeviceCred() || {};
  const locked = await maybeShowAppLock(phone);
  if (!locked) {
    $("#appLock")?.classList.add("hide");
    $("#app").classList.remove("hide");
    // First open this session: land on Members (value vs empty chat)
    try {
      if (!sessionStorage.getItem("pl_landed_members")) {
        sessionStorage.setItem("pl_landed_members", "1");
        goToPage("members");
      }
    } catch (_) {}
    if (!existing.pinHash) {
      setTimeout(() => {
        toast("Tip: set a PIN in Profile so you can unlock this device without OTP every time");
      }, 1800);
    }
  }
}

/** Once per session: show company-mates or recent-jobs insight after data loads */
let welcomeInsightShown = false;
async function maybeShowWelcomeInsight() {
  if (welcomeInsightShown || !me) return;
  try {
    await startMembers();
    // small delay so maps are populated
    await new Promise((r) => setTimeout(r, 600));
    if (welcomeInsightShown) return;
    const mates = typeof countCompanyMates === "function" ? countCompanyMates() : 0;
    const co = typeof myCompanyName === "function" ? myCompanyName() : (me.company || "");
    const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const recentJobs = (jobsData || []).filter((j) => j.createdAt?.toMillis && j.createdAt.toMillis() >= weekAgo).length;

    if (mates > 0 && co) {
      welcomeInsightShown = true;
      const msg = mates === 1
        ? `1 colleague from ${co} is on PackLink — open Members to see them`
        : `${mates} colleagues from ${co} are on PackLink — open Members to see them`;
      toast(msg);
    } else if (recentJobs > 0) {
      welcomeInsightShown = true;
      toast(recentJobs === 1
        ? "1 new job posted this week — check the Jobs tab"
        : `${recentJobs} new jobs this week — check the Jobs tab`);
    }
  } catch (_) {}
}
async function saveWelcomeDetails() {
  if (!me) return;
  const name = ($("#wvName")?.value || "").trim();
  const company = ($("#wvCompany")?.value || "").trim();
  const designation = ($("#wvDes")?.value || "").trim();
  const department = ($("#wvDept")?.value || "").trim();
  const btn = $("#wvSave");
  if (btn) { btn.disabled = true; btn.textContent = "Saving…"; }
  try {
    const patch = {};
    if (name) patch.name = name;
    patch.company = company;
    patch.designation = designation;
    patch.department = department;
    await updateDoc(doc(db, "members", me.id), patch);
    me = { ...me, ...patch };
    markWelcomeDone(me.id);
    renderProfile();
    toast(name ? ("Welcome aboard, " + name.split(" ")[0] + "!") : "Details saved");
    await enterAppAfterAuth(me.id, loadDeviceCred() || {});
  } catch (e) {
    console.error(e);
    toast("Could not save — try again or skip");
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Looks good — Continue"; }
  }
}
function skipWelcomeDetails() {
  if (me) markWelcomeDone(me.id);
  toast("You can update details anytime in Profile");
  enterAppAfterAuth(me?.id, loadDeviceCred() || {});
}
function wireWelcomeVerify() {
  const save = document.getElementById("wvSave");
  const skip = document.getElementById("wvSkip");
  if (save && !save.dataset.wired) {
    save.dataset.wired = "1";
    save.addEventListener("click", () => saveWelcomeDetails());
  }
  if (skip && !skip.dataset.wired) {
    skip.dataset.wired = "1";
    skip.addEventListener("click", () => skipWelcomeDetails());
  }
  ["wvName", "wvCompany", "wvDes", "wvDept"].forEach((id) => {
    const el = document.getElementById(id);
    if (el && !el.dataset.wired) {
      el.dataset.wired = "1";
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); saveWelcomeDetails(); }
      });
    }
  });
}
wireWelcomeVerify();

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    const signedOutMember = booted;
    teardown();
    if (signedOutMember) { location.reload(); return; }
    $("#app").classList.add("hide");
    $("#login").classList.add("hide");
    $("#pending")?.classList.add("hide");
    $("#welcomeVerify")?.classList.add("hide");
    $("#appLock")?.classList.add("hide");
    $("#landing")?.classList.remove("hide");
    showSplash(false);
    refreshInstallUI();
    return;
  }
  try {
    const phone = user.phoneNumber;
    if (!phone) {
      showSplash(false);
      $("#landing")?.classList.remove("hide");
      return;
    }
    const mref = doc(db, "members", phone);
    // Don't hang forever on slow Firestore
    let snap = null;
    try {
      snap = await withTimeout(getDocFromServer(mref), 4000, null);
    } catch (_) { snap = null; }
    if (phone === SUPER_ADMIN && snap && !snap.exists()) {
      try {
        await setDoc(mref, {
          mobile: phone, name: "Admin", company: "", designation: "", department: "",
          role: "admin", active: true, createdAt: serverTimestamp()
        });
        snap = await withTimeout(getDocFromServer(mref), 3000, null);
      } catch (_) {}
    }
    if (!snap || typeof snap.exists !== "function" || !snap.exists() || snap.data().active === false) {
      await showPending(phone);
      showSplash(false);
      return;
    }
    // Registered and active
    $("#pending")?.classList.add("hide");
    if (booted) {
      showSplash(false);
      return;
    }
    booted = true;
    me = { id: phone, ...snap.data() };
    $("#moderateBtn").classList.toggle("hide", phone !== SUPER_ADMIN && !["admin","chatModerator"].includes(me.role));
    isAdmin = me.role === "admin" || phone === SUPER_ADMIN;
    $("#login").classList.add("hide");
    $("#landing")?.classList.add("hide");

    // Remember this device phone for quick return
    const existing = loadDeviceCred() || {};
    saveDeviceCred({ ...existing, phone });

    // Welcome + verify details (once per device, or when profile looks incomplete)
    const needWelcome = shouldShowWelcomeVerify(phone, me);
    if (needWelcome) {
      showWelcomeVerify(me);
      showSplash(false);
    } else {
      await enterAppAfterAuth(phone, existing);
      showSplash(false);
    }

    refreshInstallUI();
    $("#tabAdmin").classList.toggle("hide", !isAdmin);
    // mark online / last active (non-blocking)
    updateDoc(mref, { lastActive: serverTimestamp() }).catch(() => {});
    setInterval(() => {
      if (me) updateDoc(doc(db, "members", me.id), { lastActive: serverTimestamp() }).catch(() => {});
    }, 120000);
    // Light boot: chat/jobs first; members load when tab opens (or shortly after)
    renderProfile(); startChat(); startChatSettings(); startDMs(); startJobs(); refreshNotifBtn();
    applyChatSendLock();
    setTimeout(() => {
      try { startMembers(); maybeShowWelcomeInsight(); } catch (_) {}
    }, 400);
    // live watch of own record: removed or role changed by admin -> apply instantly
    unsubs.push(onSnapshot(mref, (d) => {
      if (!d.exists() || d.data().active === false) {
        if (phone !== SUPER_ADMIN) { signOut(auth); toast("You were removed by the admin"); }
        return;
      }
      me = { id: phone, ...d.data() };
      $("#moderateBtn").classList.toggle("hide", phone !== SUPER_ADMIN && !["admin","chatModerator"].includes(me.role));
      const a = me.role === "admin" || phone === SUPER_ADMIN;
      if (a !== isAdmin) {
        if (!a && curPage === "admin") goToPage("chat");
        isAdmin = a;
        $("#tabAdmin").classList.toggle("hide", !a);
        $("#chatSettingsBtn")?.classList.toggle("hide", !a);
        renderJobs();
      }
      applyChatSendLock();
      renderProfile();
    }, () => { signOut(auth); }));
  } catch (e) {
    loginErr(niceErr(e));
    await signOut(auth);
  } finally {
    showSplash(false);
  }
});

const scenarios = {
  production: "A roll slips during changeover. What would you do? · रोल बदलते समय फिसल गया। आप क्या करेंगे?",
  quality: "A seal fails inspection. What would you do? · जाँच में सील खराब मिली। आप क्या करेंगे?",
  supply: "A delivery has the wrong material. What would you do? · डिलीवरी में गलत सामग्री आई। आप क्या करेंगे?"
};
async function loadViewerJobs(phone) {
  const roles = { operator: "Operator · ऑपरेटर", quality: "Quality · गुणवत्ता", maintenance: "Maintenance · रखरखाव", supply: "Supply · आपूर्ति", trainee: "Trainee · प्रशिक्षु" };
  const schedules = { fullTime: "Full time · पूर्णकालिक", partTime: "Part time · अंशकालिक", apprenticeship: "Apprenticeship · शिक्षुता" };
  const slots = await Promise.allSettled(Array.from({length: 8}, (_, i) =>
    getDocFromServer(doc(db, "publicJobSummaries", "slot-" + (i + 1)))));
  if (auth.currentUser?.phoneNumber !== phone) return;
  const list = $("#viewerJobs");
  list.replaceChildren();
  for (const slot of slots) {
    const data = slot.status === "fulfilled" && slot.value.data();
    if (!data?.published || !Object.hasOwn(roles, data.role) || !Object.hasOwn(schedules, data.schedule)) continue;
    const item = document.createElement("p");
    item.textContent = roles[data.role] + " · " + schedules[data.schedule];
    list.append(item);
  }
  if (list.childElementCount) {
    const title = document.createElement("h3");
    title.textContent = "Public openings · सार्वजनिक रिक्तियाँ";
    list.prepend(title);
  }
}
async function showPending(phone) {
  for (const id of ["login","landing","app","welcomeVerify"]) $("#" + id).classList.add("hide");
  $("#pending").classList.remove("hide");
  const form = $("#joinForm"), status = $("#joinStatus");
  const request = doc(db, "accessRequests", phone);
  $("#viewerJobs").replaceChildren();
  form.hidden = true;
  form.reset();
  $("#scenarioPrompt").textContent = "Select an area · क्षेत्र चुनें";
  status.textContent = "Checking access… · प्रवेश जाँचा जा रहा है…";
  try {
    const existing = await getDocFromServer(request);
    if (existing.exists()) {
      if (existing.data().status === "pending") void loadViewerJobs(phone);
      status.textContent = existing.data().status === "pending"
        ? "Viewer access · दर्शक प्रवेश। Membership review pending · सदस्यता समीक्षा जारी है।"
        : "Access reviewed · प्रवेश की समीक्षा हो चुकी है।";
    } else {
      const flag = await getDocFromServer(doc(db, "releaseFlags", "selfJoin"));
      form.hidden = flag.data()?.enabled !== true || flag.data()?.privateMediaVerified !== true;
      status.textContent = form.hidden ? "Self-join is closed · स्व-पंजीकरण बंद है।" : "";
    }
  } catch { status.textContent = "Access unavailable. If suspended, return after expiry or ask an app administrator for review. · निलंबन की अवधि पूरी होने पर वापस आएं या प्रशासक से समीक्षा मांगें।"; }
  form.area.onchange = () => {
    $("#scenarioPrompt").textContent = scenarios[form.area.value] || "Select an area · क्षेत्र चुनें";
    form.scenario.value = "";
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const submit = form.querySelector("button");
    submit.disabled = true;
    try {
      await runTransaction(db, async tx => {
        if (!(await tx.get(request)).exists()) tx.set(request, {
          mobile: phone, requestedAt: serverTimestamp(), status: "pending",
          relation: form.relation.value, area: form.area.value, scenario: form.scenario.value
        });
      });
      form.hidden = true;
      void loadViewerJobs(phone);
      status.textContent = "Viewer access · दर्शक प्रवेश। Membership review pending · सदस्यता समीक्षा जारी है।";
    } catch { status.textContent = "Unable to join. Retry when registration is open. · पंजीकरण खुलने पर फिर प्रयास करें।"; }
    finally { submit.disabled = false; }
  };
  unsubs.push(onSnapshot(request, snap => {
    if (!snap.metadata.fromCache && snap.data()?.status === "approved") {
      getDocFromServer(doc(db, "members", phone)).then(m => { if (m.exists()) location.reload(); }).catch(() => {});
    }
  }, () => {}));
}

function teardown() {
  if (dmMsgUnsub) { dmMsgUnsub(); dmMsgUnsub = null; }
  activeDmThreadId = null;
  unsubs.forEach((u) => u()); unsubs = []; isAdmin = false; membersMap.clear(); parsed = []; booted = false; me = null; membersStarted = false;
  jobApplicationRun++;
  clearJobPractice();
  setChatMode("group");
  if ($(".job-application")) {
    closeSheet();
    $("#sheet").replaceChildren();
  }
  const resumeBack = $("#resumeApplicationBack");
  resumeBack?.classList.add("hide");
  if (resumeBack) resumeBack.onclick = null;
  resetResume();
  $("#chatList").innerHTML = ""; nodes.clear(); jobsData = [];
  firstLoad = true; oldestSnap = null; hasMore = true; unread = 0; setBadge();
  if ($("#cSearch")) $("#cSearch").value = "";
  if ($("#jSearch")) $("#jSearch").value = "";
  if ($("#mSearch")) $("#mSearch").value = "";
  jobFilter = "all";
  memberDesFilter = "all";
  memberCoFilter = "all";
  memberDeptFilter = "all";
  memberTypeFilter = "all";
  memberQuickFilter = "all";
  welcomeInsightShown = false;
}
$("#logout").onclick = () => {
  const cred = loadDeviceCred();
  const hasPin = !!(cred && cred.pinHash && me && cred.phone === me.id);
  if (hasPin) {
    // Soft lock: keep Firebase session → next time only PIN (no OTP)
    confirmSheet(
      "Lock PackLink?",
      "You stay signed in on this device. Next time only your PIN is needed — no OTP.",
      "Lock",
      () => {
        setUnlocked(false);
        clearJobPractice();
        $("#app")?.classList.add("hide");
        $("#login")?.classList.add("hide");
        $("#landing")?.classList.add("hide");
        $("#pending")?.classList.add("hide");
        $("#appLock")?.classList.remove("hide");
        if ($("#lockPin")) $("#lockPin").value = "";
        if ($("#lockErr")) $("#lockErr").textContent = "";
        const bio = $("#lockBio");
        if (bio) bio.style.display = (cred.bio && bioSupported()) ? "block" : "none";
        toast("Locked — unlock with your PIN");
      }
    );
  } else {
    confirmSheet(
      "Log out?",
      "No PIN is set on this device, so the next login will need OTP. Set a PIN in Profile first if you want PIN-only unlock next time.",
      "Log out",
      () => {
        setUnlocked(false);
        signOut(auth);
      }
    );
  }
};
document.addEventListener("click", (e) => {
  if (e.target.id === "pendingLogout") signOut(auth);
});

/* App lock unlock */
async function doUnlock() {
  const pin = ($("#lockPin")?.value || "").trim();
  if (pin.length < 4) {
    if ($("#lockErr")) $("#lockErr").textContent = "Enter your 4–8 digit PIN";
    return;
  }
  const ok = await tryUnlockWithPin(pin);
  if (!ok) {
    if ($("#lockErr")) $("#lockErr").textContent = "Wrong PIN";
    return;
  }
  setUnlocked(true);
  $("#appLock")?.classList.add("hide");
  if ($("#lockErr")) $("#lockErr").textContent = "";
  $("#app")?.classList.remove("hide");
}
$("#lockUnlock")?.addEventListener("click", doUnlock);
$("#lockPin")?.addEventListener("keydown", (e) => { if (e.key === "Enter") doUnlock(); });
// Full sign-out from lock screen → clears session; next login needs OTP (PIN can still be kept on device)
$("#lockLogout")?.addEventListener("click", () => {
  confirmSheet(
    "Sign out completely?",
    "This clears your session. Next login will need OTP. Your PIN on this device is kept so you can unlock after OTP.",
    "Sign out",
    () => {
      setUnlocked(false);
      signOut(auth);
    }
  );
});
$("#lockBio")?.addEventListener("click", async () => {
  // Soft biometric gate: if device supports WebAuthn, prompt a platform authenticator
  // (does not replace PIN; success unlocks this session)
  try {
    if (!bioSupported()) return toast("Not supported on this device");
    await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        timeout: 60000,
        userVerification: "required",
        rpId: location.hostname
      }
    }).catch(() => null);
    // Many browsers throw if no credential registered — treat PIN as primary
    toast("Use PIN if fingerprint is not set up yet");
  } catch {
    toast("Use your PIN to unlock");
  }
});

/* Device-step on login screen */
$("#devPinLogin")?.addEventListener("click", async () => {
  const pin = ($("#devPin")?.value || "").trim();
  if (pin.length < 4) return loginErr("Enter your PIN");
  const ok = await tryUnlockWithPin(pin);
  if (!ok) return loginErr("Wrong PIN");
  // PIN correct: still need an active Firebase session. If none, fall through to OTP for that number.
  const cred = loadDeviceCred();
  if (auth.currentUser && auth.currentUser.phoneNumber === cred?.phone) {
    setUnlocked(true);
    loginErr("");
    return; // onAuthStateChanged will open app
  }
  // Pre-fill and send OTP for remembered number
  loginErr("PIN OK. Sending OTP once to restore your session…");
  if (cred?.phone) {
    const digits = cred.phone.replace(/\D/g, "");
    const local = digits.startsWith("91") && digits.length === 12 ? digits.slice(2) : digits.slice(-10);
    if ($("#phone")) $("#phone").value = local;
    if ($("#cc") && cred.phone.startsWith("+")) {
      const ccVal = "+" + cred.phone.replace(/\D/g, "").slice(0, cred.phone.length - 10);
      // keep +91 default if present
    }
    $("#stepDevice")?.classList.add("hide");
    $("#stepPhone")?.classList.remove("hide");
    sendOtp();
  }
});
$("#devUseOtp")?.addEventListener("click", () => {
  const cred = loadDeviceCred();
  $("#stepDevice")?.classList.add("hide");
  $("#stepPhone")?.classList.remove("hide");
  if (cred?.phone && $("#phone")) {
    const digits = cred.phone.replace(/\D/g, "");
    $("#phone").value = digits.startsWith("91") && digits.length === 12 ? digits.slice(2) : digits.slice(-10);
  }
  loginErr("");
});
$("#devOtherNum")?.addEventListener("click", () => {
  $("#stepDevice")?.classList.add("hide");
  $("#stepPhone")?.classList.remove("hide");
  if ($("#phone")) $("#phone").value = "";
  loginErr("");
});

/* Profile: save PIN / bio / clear device / delete account */
$("#savePin")?.addEventListener("click", async () => {
  const p1 = ($("#ePin")?.value || "").trim();
  const p2 = ($("#ePin2")?.value || "").trim();
  if (p1.length < 4 || p1.length > 8 || !/^\d+$/.test(p1)) return toast("PIN must be 4–8 digits");
  if (p1 !== p2) return toast("PIN confirmation does not match");
  if (!me) return;
  const pinHash = await hashPin(p1);
  const prev = loadDeviceCred() || {};
  saveDeviceCred({ ...prev, phone: me.id, pinHash, bio: !!prev.bio });
  if ($("#ePin")) $("#ePin").value = "";
  if ($("#ePin2")) $("#ePin2").value = "";
  setUnlocked(true); // stay inside the app after saving PIN (you are already logged in)
  toast("PIN saved. Use Log out to lock — next time only PIN, no OTP");
  refreshBioBtn();
});
function refreshBioBtn() {
  const b = $("#bioBtn");
  if (!b) return;
  const cred = loadDeviceCred();
  if (!bioSupported()) {
    b.textContent = "Not supported";
    b.disabled = true;
    return;
  }
  b.disabled = false;
  b.textContent = cred?.bio ? "On · tap to disable" : "Enable";
}
$("#bioBtn")?.addEventListener("click", () => {
  if (!bioSupported()) return toast("Fingerprint / face not available in this browser");
  const prev = loadDeviceCred() || {};
  if (!prev.pinHash) return toast("Set a PIN first");
  const next = !prev.bio;
  saveDeviceCred({ ...prev, bio: next });
  toast(next ? "Fingerprint / face unlock preferred on this device" : "Fingerprint unlock disabled");
  refreshBioBtn();
});
$("#clearDeviceLogin")?.addEventListener("click", () => {
  clearDeviceCred();
  setUnlocked(false);
  if ($("#ePin")) $("#ePin").value = "";
  if ($("#ePin2")) $("#ePin2").value = "";
  refreshBioBtn();
  toast("Saved login removed from this device");
});
$("#deleteAccount")?.addEventListener("click", () => {
  if (!me) return;
  sheet(`<h3>Delete account</h3>
    <p style="margin:0 0 12px;font-size:14px;color:var(--muted)">This permanently removes <b>${esc(me.id)}</b> from PackLink. You will need admin approval to join again.</p>
    <div class="field"><label>Type DELETE to confirm</label><input id="delConfirm" maxlength="10" placeholder="DELETE" autocomplete="off"></div>
    <div class="acts">
      <button class="btn sm danger" id="delGo">Delete forever</button>
      <button class="btn sm ghost" id="delNo">Cancel</button>
    </div>`);
  $("#delNo").onclick = () => closeSheet();
  $("#delGo").onclick = async () => {
    if (($("#delConfirm")?.value || "").trim() !== "DELETE") return toast('Type DELETE in capital letters');
    try {
      const id = me.id;
      const b = writeBatch(db);
      b.delete(doc(db, "members", id));
      b.delete(doc(db, "memberPrivate", id));
      b.delete(doc(db, "accessRequests", id));
      await b.commit();
      clearDeviceCred();
      setUnlocked(false);
      closeSheet();
      toast("Account deleted");
      await signOut(auth);
    } catch {
      toast("Could not delete account");
    }
  };
});
// refresh bio button when profile opens
const _origTabs = $("#tabs");
document.addEventListener("click", (e) => {
  if (e.target.closest?.("#tabs button[data-p='profile']")) setTimeout(refreshBioBtn, 50);
});

/* ---------- tabs ---------- */
const titles = { chat: "Chats", members: "Members", jobs: "Jobs", resume: "Resume", profile: "Profile", admin: "Admin" };
let curPage = "chat";
function goToPage(p) {
  if (!p || !titles[p] || (p === "admin" && !isAdmin)) return;
  if (p !== "chat" && chatMode === "practice") clearJobPractice();
  curPage = p;
  $$("#tabs button").forEach((x) => x.classList.toggle("on", x.dataset.p === p));
  $$(".page").forEach((x) => x.classList.toggle("on", x.id === "page-" + p));
  if ($("#pageTitle")) $("#pageTitle").textContent = titles[p];
  if (p === "chat") { try { markRead(); scrollDown(); } catch (_) {} }
  if (p === "members" || p === "admin") startMembers();
  if (p === "admin") startPending();
  if (p === "profile") refreshNotifBtn();
  if (p === "resume") void initResume(me);
}
$("#tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return; const p = b.dataset.p;
  goToPage(p);
});
document.addEventListener("click", (e) => {
  if (e.target.id === "goProfile") {
    const btn = $("#tabs button[data-p='profile']");
    if (btn) btn.click();
  }
});

/* ==================== CHAT ==================== */
const PAGE = 40;
const REACT_EMOJIS = ["👍", "❤️", "👏", "🔥"];
const nodes = new Map();
let oldestSnap = null, hasMore = true, loadingOlder = false, firstLoad = true, unread = 0, lastReadMs = 0;
const list = $("#chatList");
const nearBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 120;
const scrollDown = () => requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; $("#toBottom").classList.add("hide"); markRead(); });
const setBadge = () => { const b = $("#unread"); b.textContent = unread > 99 ? "99+" : unread; b.classList.toggle("hide", !unread); };
const tsOf = (d) => (d.createdAt && d.createdAt.toMillis ? d.createdAt.toMillis() : Number.MAX_SAFE_INTEGER);

function markRead() {
  if (!me) return;
  const now = Date.now();
  if (now - lastReadMs < 3000) return;
  lastReadMs = now;
  unread = 0; setBadge();
  updateDoc(doc(db, "members", me.id), { lastReadAt: serverTimestamp() }).catch(() => {});
}

function reactHtml(d, id) {
  const reacts = d.reactions || {};
  const parts = REACT_EMOJIS.map((e) => {
    const users = reacts[e] || [];
    const on = users.includes(me?.id);
    const count = users.length;
    return `<button type="button" class="react ${on ? "on" : ""}" data-react="${e}" data-mid="${id}" title="${count ? count + " reaction(s)" : "React"}">${e}${count ? " " + count : ""}</button>`;
  }).join("");
  return `<div class="reacts">${parts}</div>`;
}

function vacancyText(english, hindi) {
  return $("#landing")?.dataset.lang === "hi" ? hindi : english;
}
function openVacancy(job) {
  return !!job && typeof job.title === "string" && !!job.title.trim()
    && (job.jobKind === undefined || job.jobKind === "hiring")
    && (job.status === undefined || job.status === "open")
    && (job.closed === undefined || job.closed === false) && (job.deleted === undefined || job.deleted === false);
}
function vacancyMarkup(message) {
  if (message.messageType !== "vacancy") return null;
  const id = message.jobId;
  if (typeof id !== "string" || !id || id.length > 1500 || /[/]/.test(id) || id === "." || id === "..")
    return esc(vacancyText("Opening unavailable", "रिक्ति उपलब्ध नहीं है"));
  return `<packlink-vacancy data-job="${esc(id)}"></packlink-vacancy>`;
}
// Subscribe by document ID, including for openings outside the Jobs tab's latest 100.
customElements.define("packlink-vacancy", class extends HTMLElement {
  connectedCallback() {
    const heading = document.createElement("strong"), action = document.createElement("button");
    action.type = "button"; action.className = "btn sm amber"; action.disabled = true;
    action.textContent = vacancyText("I’m interested", "मुझे रुचि है");
    heading.textContent = vacancyText("Loading opening…", "रिक्ति लोड हो रही है…");
    this.replaceChildren(heading, action);
    const id = this.dataset.job;
    const unavailable = () => {
      heading.textContent = vacancyText("Opening unavailable", "रिक्ति उपलब्ध नहीं है");
      this.available = false;
      action.disabled = true;
    };
    this.stop = onSnapshot(doc(db, "jobs", id), {includeMetadataChanges:true}, snap => {
      if (snap.metadata.fromCache || !openVacancy(snap.data())) return unavailable();
      this.available = true;
      heading.textContent = snap.data().title;
      action.setAttribute("aria-label", action.textContent + " · " + heading.textContent);
      action.disabled = savingJobInterests.has(jobInterestKey(me?.id,id));
    }, unavailable);
    action.onclick = event => { event.stopPropagation(); handleJobInterest(id, action, true); };
  }
  disconnectedCallback() { this.stop?.(); }
});

function buildNode(id, d, pending) {
  const mine = d.senderPhone === me.id, el = document.createElement("div");
  el.className = "row " + (mine ? "mine" : "other"); el.dataset.id = id; el.dataset.ts = tsOf(d);
  el.dataset.text = ((d.senderName || "") + " " + (d.text || "") + (d.imageURL ? " photo image" : "")).toLowerCase();
  const ms = tsOf(d), time = ms === Number.MAX_SAFE_INTEGER ? "" : fmtTime(ms);
  let body;
  if (d.deleted) body = `<div class="txt gone">🚫 This message was deleted</div>`;
  else if (d.messageType === "vacancy") body = vacancyMarkup(d) + reactHtml(d, id);
  else body = (d.imageURL ? `<img class="pic" loading="lazy" src="${esc(d.imageURL)}" alt="photo">` : "") + (d.text ? `<div class="txt">${linkify(d.text)}</div>` : "") + (d.deleted ? "" : reactHtml(d, id));
  const whoLabel = mine ? "" : displayNameOrPhone(d.senderName, d.senderPhone);
  el.innerHTML = `<div class="bub">${mine ? "" : `<div class="who" style="color:${colorOf(d.senderPhone)}">${esc(whoLabel)}</div>`}${body}<div class="meta"><span>${time}</span>${mine ? `<span>${pending ? "🕓" : "✓"}</span>` : ""}</div></div>`;
  el.querySelector(".bub").addEventListener("click", (e) => {
    if (e.target.closest("a, .react, packlink-vacancy")) return;
    const img = e.target.closest(".pic"); if (img) return sheet(`<img class="full" src="${esc(img.src)}" alt=""><div class="acts"><button class="btn sm ghost" onclick="document.getElementById('scrim').classList.remove('on')">Close</button></div>`);
    if (d.deleted) return;
    const canDelete = mine || isAdmin;
    sheet(`<h3>Message options</h3>
      <div class="acts" style="flex-direction:column;align-items:stretch">
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">${REACT_EMOJIS.map((em) => `<button class="btn sm ghost" data-r="${em}">${em}</button>`).join("")}</div>
        ${canDelete ? `<button class="btn sm danger" id="msgDel">Delete for everyone</button>` : ""}
        <button class="btn sm ghost" id="msgReport">Report</button>
        <button class="btn sm ghost" onclick="document.getElementById('scrim').classList.remove('on')">Close</button>
      </div>`);
    $$("#sheet [data-r]").forEach((b) => b.onclick = () => { closeSheet(); toggleReact(id, d, b.dataset.r); });
    if (canDelete) $("#msgDel").onclick = () => { closeSheet(); confirmSheet("Delete message?", mine ? "This will delete the message for everyone." : "Delete this member's message for everyone?", "Delete", () =>
      updateDoc(doc(db, "messages", id), { deleted: true, text: "", imageURL: "", reactions: {} }).catch(() => toast("Could not delete"))); };
    $("#msgReport").onclick = () => { closeSheet(); toast("Reported to admin. Thank you."); };
  });
  el.querySelectorAll(".react").forEach((btn) => {
    btn.addEventListener("click", (e) => { e.stopPropagation(); toggleReact(id, d, btn.dataset.react); });
  });
  return el;
}
async function toggleReact(id, d, emoji) {
  const reacts = { ...(d.reactions || {}) };
  const arr = [...(reacts[emoji] || [])];
  const i = arr.indexOf(me.id);
  if (i >= 0) arr.splice(i, 1); else arr.push(me.id);
  if (arr.length) reacts[emoji] = arr; else delete reacts[emoji];
  try { await updateDoc(doc(db, "messages", id), { reactions: reacts }); } catch { toast("Could not react"); }
}
function insertNode(id, d, pending) {
  const el = buildNode(id, d, pending), ts = +el.dataset.ts;
  let i = list.lastElementChild;
  while (i && (i.classList.contains("older") || +i.dataset.ts > ts)) { if (i.classList.contains("older")) break; i = i.previousElementSibling; }
  if (i && !i.classList.contains("older")) i.after(el); else { const o = list.querySelector(".older"); o ? o.after(el) : list.prepend(el); }
  nodes.set(id, el);
  applyChatSearch();
}
function startChat() {
  lastReadMs = me.lastReadAt?.toMillis ? me.lastReadAt.toMillis() : 0;
  const q = query(collection(db, "messages"), orderBy("createdAt", "desc"), limit(PAGE));
  unsubs.push(onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
    const stick = nearBottom() || firstLoad;
    let newFromOthers = 0, added = false;
    snap.docChanges().forEach((ch) => {
      const d = ch.doc.data(), id = ch.doc.id, pending = ch.doc.metadata.hasPendingWrites;
      if (ch.type === "added" && !nodes.has(id)) {
        insertNode(id, d, pending); added = true;
        if (!firstLoad && d.senderPhone !== me.id) {
          newFromOthers++;
          notifyNewMsg(d.senderName, d.text || (d.imageURL ? "📷 Photo" : "New message"));
        }
      } else if (ch.type === "modified" || nodes.has(id)) {
        const old = nodes.get(id); if (!old) return;
        const fresh = buildNode(id, d, pending);
        if (old.innerHTML !== fresh.innerHTML || old.dataset.ts !== fresh.dataset.ts) { old.replaceWith(fresh); nodes.set(id, fresh); applyChatSearch(); }
      }
    });
    if (firstLoad) {
      oldestSnap = snap.docs[snap.docs.length - 1] || null; hasMore = snap.size >= PAGE;
      if (hasMore) { const o = document.createElement("div"); o.className = "older"; o.textContent = "Scroll up for older messages"; list.prepend(o); }
      // count unread from lastReadAt
      let u = 0;
      snap.docs.forEach((docSnap) => {
        const d = docSnap.data();
        if (d.senderPhone !== me.id && tsOf(d) > lastReadMs) u++;
      });
      unread = u; setBadge();
      firstLoad = false;
      if (!snap.metadata.fromCache || snap.size) scrollDown();
    } else if (added) {
      const lastMine = snap.docChanges().some((c) => c.type === "added" && c.doc.data().senderPhone === me.id);
      if (stick || lastMine) scrollDown(); else if (newFromOthers) $("#toBottom").classList.remove("hide");
      if (newFromOthers && curPage !== "chat") { unread += newFromOthers; setBadge(); }
      else if (curPage === "chat" && stick) markRead();
    }
  }, (err) => {
    if (err.code === "permission-denied") { list.replaceChildren(); nodes.clear(); }
    else console.error("chat", err);
  }));
}
function applyChatSearch() {
  const q = ($("#cSearch")?.value || "").trim().toLowerCase();
  let hits = 0, total = 0;
  nodes.forEach((el) => {
    total++;
    const show = !q || (el.dataset.text || "").includes(q);
    el.classList.toggle("hide-search", !show);
    if (show && q) hits++;
  });
  const hit = $("#chatSearchHit");
  if (!hit) return;
  if (!q) { hit.classList.add("hide"); hit.textContent = ""; }
  else { hit.classList.remove("hide"); hit.textContent = hits + " match" + (hits === 1 ? "" : "es"); }
}
$("#cSearch")?.addEventListener("input", applyChatSearch);
list.addEventListener("scroll", () => {
  if (nearBottom()) { $("#toBottom").classList.add("hide"); if (curPage === "chat") markRead(); }
  if (list.scrollTop < 100 && hasMore && !loadingOlder && oldestSnap) loadOlder();
}, { passive: true });
$("#toBottom").onclick = scrollDown;
async function loadOlder() {
  loadingOlder = true;
  try {
    const s = await getDocs(query(collection(db, "messages"), orderBy("createdAt", "desc"), startAfter(oldestSnap), limit(PAGE)));
    const before = list.scrollHeight, top = list.scrollTop;
    s.docs.forEach((d) => { if (!nodes.has(d.id)) insertNode(d.id, d.data(), false); });
    if (s.docs.length) oldestSnap = s.docs[s.docs.length - 1];
    hasMore = s.size >= PAGE; if (!hasMore) list.querySelector(".older")?.remove();
    list.scrollTop = top + (list.scrollHeight - before);
  } catch (e) { console.error(e); }
  loadingOlder = false;
}
let chatOnlyAdmins = false, groupMuteRecorded = false;
function groupPostingMuted() {
  return groupMuteRecorded && !isAdmin && me?.role !== "chatModerator";
}
function applyChatSendLock() {
  const locked = (chatOnlyAdmins && !isAdmin) || groupPostingMuted();
  const composer = document.querySelector(".composer");
  if (composer) composer.classList.toggle("disabled", locked);
  const banner = $("#chatOnlyAdminsBanner");
  if (banner) banner.classList.toggle("hide", !chatOnlyAdmins || isAdmin);
  const msg = $("#msg");
  if (msg) {
    msg.disabled = locked;
    msg.placeholder = groupPostingMuted() ? "Group posting is muted" : locked ? "Only admins can send messages" : "Message";
  }
  if ($("#attachBtn")) $("#attachBtn").disabled = locked;
  if ($("#sendBtn")) $("#sendBtn").disabled = locked;
}
function startChatSettings() {
  groupMuteRecorded = false;
  unsubs.push(onSnapshot(doc(db,"groupMutes",me.id), snap => {
    groupMuteRecorded = !!snap.data()?.muted;
    applyChatSendLock();
  }, () => {}));
  $("#chatSettingsBtn")?.classList.toggle("hide", !isAdmin);
  unsubs.push(onSnapshot(doc(db, "settings", "chat"), (s) => {
    chatOnlyAdmins = !!(s.exists() && s.data().onlyAdminsCanSend);
    applyChatSendLock();
  }, () => {}));
}
$("#moderateBtn")?.addEventListener("click", async () => {
  if (!isAdmin && me?.role !== "chatModerator") return;
  let directory, gate;
  try { [directory, gate] = await Promise.all([getDocsFromServer(collection(db, "members")),getDocFromServer(doc(db,"releaseFlags","moderation"))]); }
  catch { return toast("Could not load current members."); }
  const choices = directory.docs.map(d => ({...d.data(), id:d.id})).filter(m => m.id !== me.id && m.id !== SUPER_ADMIN && (m.role || "member") === "member");
  sheet(`<h3>Moderate the group chat</h3>
    <label>Members (choose up to 25)<select multiple id="modTargets">${choices.map(m =>
      `<option value="${esc(m.id)}">${esc(displayNameOrPhone(m.name,m.id))}</option>`).join("")}</select></label>
    <label>Action<select id="modAction">
    <option value="removeFromChat">Remove from group</option><option value="restoreChat">Restore group access</option>
    <option value="suspend">Suspend app access temporarily</option><option value="restoreAccount">Restore app access</option></select></label>
    <label>Suspension duration (hours)<input type="number" id="modHours" min="1" max="168" value="24"></label>
    <label>Reason<input id="modReason" maxlength="300"></label>
    <button id="modApply" class="btn">Apply action</button>
    ${isAdmin ? '<div id="modReviews"></div>' : '<button id="modReview" class="btn">Send for app admin review</button>'}
    <p role="status" id="modStatus"></p>`);
  if (gate.data()?.enabled !== true) {
    for (const option of [...$("#modAction").options]) {
      if (!["restoreAccount","restoreChat"].includes(option.value)) option.remove();
    }
    $("#modReview")?.remove();
    $("#modStatus").textContent = "New actions are closed. Existing restrictions can be restored.";
  }
  if (gate.data()?.privateMediaVerified !== true) {
    $("#modAction [value=suspend]")?.remove();
    $("#modAction [value=removeFromChat]")?.remove();
  }
  async function apply(data, button) {
    button.disabled = true;
    try {
      const {getFunctions, httpsCallable} = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js");
      await httpsCallable(getFunctions(app, "asia-south1"), "moderateMembers")(data);
      closeSheet(); toast(data.submitForReview ? "Sent for review" : "Action recorded");
    } catch (err) { $("#modStatus").textContent = err.message; button.disabled = false; }
  }
  for (const button of [$("#modApply"), $("#modReview")].filter(Boolean)) button.onclick = () =>
    apply({ targets: [...$("#modTargets").selectedOptions].map(o => o.value), action: $("#modAction").value,
      reason: $("#modReason").value, hours: Number($("#modHours").value), submitForReview: button.id === "modReview" }, button);
  if (isAdmin) {
    const list = $("#modReviews");
    const reviews = await getDocs(query(collection(db,"moderationReviews"),where("status","==","pending"),limit(25)));
    for (const r of reviews.docs) {
      const data = r.data(), row = document.createElement("p");
      row.textContent = `${data.action} · ${data.targets.join(", ")} · ${data.reason} · requested by ${data.actor} `;
      const approve = document.createElement("button"), decline = document.createElement("button");
      approve.textContent = "Approve"; decline.textContent = "Decline";
      approve.onclick = () => apply({action:data.action, targets:data.targets, hours:data.hours, reason:data.reason, reviewId:r.id}, approve);
      decline.onclick = async () => { try { await updateDoc(r.ref,{status:"declined",reviewedBy:me.id,reviewedAt:serverTimestamp()}); row.remove(); } catch { toast("Review failed"); } };
      row.append(approve, decline); list.append(row);
    }
  }
});
$("#chatSettingsBtn")?.addEventListener("click", () => {
  if (!isAdmin) return;
  sheet(`<h3>Chat settings</h3>
    <p style="margin:0 0 14px;font-size:13px;color:var(--muted)">Control who can send messages in the group chat (like WhatsApp group admin).</p>
    <label class="check-row" style="display:flex;align-items:flex-start;gap:10px;margin-bottom:16px;cursor:pointer">
      <input type="checkbox" id="setOnlyAdmins" ${chatOnlyAdmins ? "checked" : ""} style="margin-top:3px">
      <span>Only admins can send messages<br><small style="color:var(--muted);font-weight:400">Members can still read and react</small></span>
    </label>
    <div class="acts">
      <button class="btn sm" id="chatSetSave">Save</button>
      <button class="btn sm ghost" onclick="document.getElementById('scrim').classList.remove('on')">Cancel</button>
    </div>`);
  $("#chatSetSave").onclick = async () => {
    const val = !!$("#setOnlyAdmins")?.checked;
    try {
      await setDoc(doc(db, "settings", "chat"), { onlyAdminsCanSend: val, updatedAt: serverTimestamp(), updatedBy: me.id }, { merge: true });
      closeSheet();
      toast(val ? "Only admins can send messages now" : "Everyone can send messages again");
    } catch { toast("Could not save settings"); }
  };
});

async function writeChatMessage(fields, threadId = null) {
  const sender = {senderPhone: me.id, senderName: me.name || me.id, createdAt: serverTimestamp()};
  if (!threadId) {
    await addDoc(collection(db, "messages"), {...sender, deleted:false, reactions:{}, ...fields});
    markRead();
    return;
  }
  const batch = writeBatch(db);
  batch.set(doc(collection(db,"dmMessages")), {...sender, threadId, ...fields});
  batch.update(doc(db,"dmThreads",threadId), {
    lastMessage: fields.messageType === "vacancy" ? "💼" : fields.text.slice(0,120), updatedAt:serverTimestamp()
  });
  await batch.commit();
}

async function sendMsg(extra = {}) {
  if (chatOnlyAdmins && !isAdmin) return toast("Only admins can send messages right now");
  const t = $("#msg").value.trim();
  if (!t && !extra.imageURL) return;
  const data = { ...extra };
  if (t) data.text = t;
  $("#msg").value = ""; autosize();
  try { await writeChatMessage(data); } catch (e) { toast("Message not sent"); if (t) $("#msg").value = t; }
}
const autosize = () => { const m = $("#msg"); m.style.height = "auto"; m.style.height = Math.min(m.scrollHeight, 120) + "px"; };
$("#msg").addEventListener("input", autosize);
$("#msg").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && matchMedia("(hover:hover)").matches) { e.preventDefault(); sendMsg(); } });
$("#sendBtn").onclick = () => { sendMsg(); $("#msg").focus(); };

/* Image attach for chat */
$("#attachBtn")?.addEventListener("click", () => {
  if (chatOnlyAdmins && !isAdmin) return toast("Only admins can send messages right now");
  $("#chatImgIn")?.click();
});
$("#chatImgIn")?.addEventListener("change", async (e) => {
  const f = e.target.files?.[0];
  e.target.value = "";
  if (!f) return;
  // Some Android galleries return empty type for HEIC/JPEG — still try
  const looksImage = !f.type || f.type.startsWith("image/") || /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(f.name || "");
  if (!looksImage) return toast("Please choose an image");
  if (f.size > 12 * 1024 * 1024) return toast("Image too large (max 12 MB)");
  if (chatOnlyAdmins && !isAdmin) return toast("Only admins can send messages right now");
  if (!me?.id) return toast("Not signed in");
  try {
    toast("Uploading photo…");
    let blob;
    try {
      blob = await shrink(f, 1280, 0.82);
    } catch (shrinkErr) {
      console.warn("shrink failed, using original", shrinkErr);
      if (f.size >= 5 * 1024 * 1024) throw new Error("Image too large to upload without compression");
      blob = f;
    }
    if (!blob || blob.size < 10) throw new Error("Empty image data");
    const name = `${Date.now()}.jpg`;
    const r = sref(storage, `chat/${me.id}/${name}`);
    await uploadBytes(r, blob, { contentType: "image/jpeg" });
    const url = await getDownloadURL(r);
    await sendMsg({ imageURL: String(url) });
    toast("Photo sent");
  } catch (err) {
    console.error("chat photo upload", err);
    const code = err?.code || "";
    const msg = err?.message || String(err);
    if (code === "storage/unauthorized" || /permission|unauthorized/i.test(msg)) {
      toast("Upload blocked — deploy storage.rules or check login");
    } else if (code === "storage/canceled") {
      toast("Upload canceled");
    } else if (/network|offline|Failed to fetch/i.test(msg)) {
      toast("Network error — try again");
    } else {
      toast("Photo upload failed: " + (code || msg).slice(0, 80));
    }
  }
});

/* ==================== PERSONAL DMs (request + accept) ==================== */
let dmThreads = [];
let dmUnsub = null;
let activeDmThreadId = null;
let dmMsgUnsub = null;
let chatMode = "group";
let disposeJobPractice;
let practiceRun = 0;

function clearJobPractice() {
  practiceRun++;
  disposeJobPractice?.();
  disposeJobPractice = undefined;
  $("#practicePane").textContent = "Open a hiring job and choose I need practice.";
}

async function openJobPractice(job, candidate, isCurrent, apply) {
  if (!isCurrent()) return;
  goToPage("chat");
  setChatMode("practice");
  clearJobPractice();
  const run = practiceRun;
  const current = () => isCurrent() && run === practiceRun;
  const root = $("#practicePane");
  root.textContent = "Loading interview practice…";
  let set;
  try {
    const opening = await getDoc(doc(db, "jobs", job.id, "practiceContent", "questions"));
    set = validatePracticeSet(opening.data());
  } catch { /* An unavailable opening set can fall back to role practice. */ }
  const kind = set ? "opening" : "role";
  set ||= await loadRoleSet(roleKey(job), practiceContentBaseUrl);
  if (!current()) return;
  if (!set) {
    root.textContent = "Questions are unavailable. Reopen practice when connected.";
    return;
  }

  const progress = collection(db, "jobs", job.id, "practiceProgress", candidate.id, "answers");
  const prefix = `${kind}_${set.id}_${set.revision}_`;
  const answers = new Map();
  let progressUnavailable = false;
  try {
    const snapshots = await getDocs(query(progress, orderBy(documentId()), startAt(prefix), endAt(prefix + "\uf8ff")));
    const savedAnswers = new Map(snapshots.docs.map((item) => [item.id, item.data()]));
    for (const question of set.questions) {
      const saved = savedAnswers.get(prefix + question.id);
      if (saved) answers.set(question.id, saved);
    }
  } catch { progressUnavailable = true; }
  if (!current()) return;
  disposeJobPractice = showInterviewPractice(root, {
    set, kind, job, owner: candidate.id, answers,
    saveAnswer: (questionId, answer) => setDoc(doc(progress, prefix + questionId), {
      ...answer, updatedAt: serverTimestamp()
    }),
    apply
  });
  if (progressUnavailable) $("#practiceSaveStatus").textContent = "Existing answers could not be loaded.";
}

function dmThreadId(a, b) {
  // Avoid "+" in doc ids; keep deterministic sorted key
  return [String(a), String(b)].map((p) => p.replace(/^\+/, "")).sort().join("_");
}
function otherParticipant(t) {
  return (t.participants || []).find((p) => p !== me?.id) || "";
}
function setChatMode(mode) {
  if (chatMode === "practice" && mode !== "practice") clearJobPractice();
  chatMode = mode;
  $$("#chatModeFilters .chip").forEach((c) => c.classList.toggle("on", c.dataset.chatMode === mode));
  const group = $("#groupChatPane");
  const dm = $("#dmPane");
  group?.classList.toggle("hide", mode !== "group");
  dm?.classList.toggle("hide", mode !== "dm");
  $("#practicePane").classList.toggle("hide", mode !== "practice");
  if (mode === "practice" && !$("#practicePane").textContent) clearJobPractice();
  if (mode === "dm") {
    dm.style.display = "flex";
    showDmList();
    renderDmLists();
  }
}
$("#chatModeFilters")?.addEventListener("click", (e) => {
  const c = e.target.closest("[data-chat-mode]");
  if (c) setChatMode(c.dataset.chatMode);
});

function startDMs() {
  if (!me || dmUnsub) return;
  // Load threads where I am a participant
  dmUnsub = onSnapshot(
    query(collection(db, "dmThreads"), where("participants", "array-contains", me.id), orderBy("updatedAt", "desc"), limit(80)),
    (snap) => {
      dmThreads = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderDmLists();
      updateDmBadge();
    },
    (err) => {
      // Fallback without orderBy if index missing
      console.warn("dmThreads index?", err);
      if (dmUnsub) { try { dmUnsub(); } catch {} dmUnsub = null; }
      dmUnsub = onSnapshot(
        query(collection(db, "dmThreads"), where("participants", "array-contains", me.id), limit(80)),
        (snap) => {
          dmThreads = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0));
          renderDmLists();
          updateDmBadge();
        },
        () => {}
      );
      unsubs.push(() => { if (dmUnsub) { dmUnsub(); dmUnsub = null; } });
    }
  );
  unsubs.push(() => { if (dmUnsub) { dmUnsub(); dmUnsub = null; } });
}

function updateDmBadge() {
  const pendingIn = dmThreads.filter((t) => t.status === "pending" && t.requestedBy !== me?.id).length;
  const el = $("#dmBadge");
  if (!el) return;
  if (pendingIn > 0) {
    el.classList.remove("hide");
    el.textContent = String(pendingIn);
  } else {
    el.classList.add("hide");
    el.textContent = "";
  }
}

function renderDmLists() {
  if (!me) return;
  const reqEl = $("#dmRequests");
  const thrEl = $("#dmThreads");
  if (!reqEl || !thrEl) return;

  const incoming = dmThreads.filter((t) => t.status === "pending" && t.requestedBy !== me.id);
  const outgoing = dmThreads.filter((t) => t.status === "pending" && t.requestedBy === me.id);
  const accepted = dmThreads.filter((t) => t.status === "accepted");

  let reqHtml = "";
  if (incoming.length) {
    reqHtml += `<h3 style="margin:12px 0 8px;font-size:14px">Message requests</h3>`;
    reqHtml += incoming.map((t) => {
      const peer = otherParticipant(t);
      const pm = membersMap.get(peer) || {};
      const typeLabel = t.requestType === "mobile" ? "wants your mobile number" : "wants to message you";
      return `<div class="card" style="margin-bottom:8px">
        <div style="font-weight:700">${esc(pm.name || displayPhone(peer))}</div>
        <div class="s" style="color:var(--muted);margin:4px 0">${esc(typeLabel)}</div>
        ${t.requestNote ? `<div style="font-size:13px;margin:6px 0">${esc(t.requestNote)}</div>` : ""}
        <div class="acts" style="margin-top:8px">
          <button class="btn sm" data-dm-accept="${esc(t.id)}">Accept</button>
          <button class="btn sm ghost" data-dm-decline="${esc(t.id)}">Decline</button>
        </div>
      </div>`;
    }).join("");
  }
  if (outgoing.length) {
    reqHtml += `<h3 style="margin:12px 0 8px;font-size:14px">Sent requests</h3>`;
    reqHtml += outgoing.map((t) => {
      const peer = otherParticipant(t);
      const pm = membersMap.get(peer) || {};
      return `<div class="item" style="cursor:default">
        <div class="av" style="${avStyle(pm)}">${pm.photoURL ? "" : esc(initial(pm.name || peer))}</div>
        <div><div class="t">${esc(pm.name || displayPhone(peer))}</div>
        <div class="s">Waiting · ${t.requestType === "mobile" ? "mobile request" : "message request"}</div></div>
      </div>`;
    }).join("");
  }
  if (!incoming.length && !outgoing.length) {
    reqHtml = `<p style="margin:12px 0;font-size:13px;color:var(--muted)">No pending requests. Open a member profile to send a message or mobile request.</p>`;
  }
  reqEl.innerHTML = reqHtml;

  thrEl.innerHTML = accepted.length
    ? `<h3 style="margin:12px 0 8px;font-size:14px">Chats</h3>` + accepted.map((t) => {
      const peer = otherParticipant(t);
      const pm = membersMap.get(peer) || {};
      const preview = t.lastMessage || "Connected — say hello";
      return `<button class="item" data-dm-open="${esc(t.id)}">
        <div class="av" style="${avStyle(pm)}">${pm.photoURL ? "" : esc(initial(pm.name || peer))}</div>
        <div><div class="t">${esc(pm.name || displayPhone(peer))}</div>
        <div class="s">${esc(preview)}</div></div>
      </button>`;
    }).join("")
    : `<div class="empty" style="margin-top:8px">No personal chats yet.<br><small>Request a message from Members — chat unlocks after they accept.</small></div>`;
}

$("#dmRequests")?.addEventListener("click", async (e) => {
  const acc = e.target.closest("[data-dm-accept]");
  const dec = e.target.closest("[data-dm-decline]");
  if (acc) {
    const id = acc.dataset.dmAccept;
    const t = dmThreads.find((x) => x.id === id);
    try {
      await updateDoc(doc(db, "dmThreads", id), {
        status: "accepted",
        shareMobile: t?.requestType === "mobile",
        updatedAt: serverTimestamp()
      });
      toast("Request accepted — you can chat now");
    } catch (err) {
      console.error(err);
      toast("Could not accept");
    }
  }
  if (dec) {
    try {
      await updateDoc(doc(db, "dmThreads", dec.dataset.dmDecline), {
        status: "declined",
        updatedAt: serverTimestamp()
      });
      toast("Request declined");
    } catch {
      toast("Could not decline");
    }
  }
});
$("#dmThreads")?.addEventListener("click", (e) => {
  const b = e.target.closest("[data-dm-open]");
  if (b) openDmThread(b.dataset.dmOpen);
});
$("#dmBack")?.addEventListener("click", showDmList);

function showDmList() {
  activeDmThreadId = null;
  if (dmMsgUnsub) { dmMsgUnsub(); dmMsgUnsub = null; }
  $("#dmListView")?.classList.remove("hide");
  const cv = $("#dmChatView");
  if (cv) { cv.classList.add("hide"); cv.style.display = "none"; }
}
function showDmChat() {
  $("#dmListView")?.classList.add("hide");
  const cv = $("#dmChatView");
  if (cv) { cv.classList.remove("hide"); cv.style.display = "flex"; }
}

function openDmRequestSheet(peerId, type) {
  if (!me || peerId === me.id) return;
  const pm = membersMap.get(peerId) || {};
  const title = type === "mobile" ? "Ask for mobile number" : "Message request";
  sheet(`<h3>${title}</h3>
    <p style="margin:0 0 12px;font-size:13px;color:var(--muted)">To <b>${esc(pm.name || displayPhone(peerId))}</b>. They must accept before you can chat${type === "mobile" ? " or see their number" : ""}.</p>
    <div class="field"><label>Note (optional)</label><textarea id="dmReqNote" rows="3" maxlength="300" placeholder="Introduce yourself or why you want to connect"></textarea></div>
    <div class="acts">
      <button class="btn sm" id="dmReqSend">Send request</button>
      <button class="btn sm ghost" onclick="document.getElementById('scrim').classList.remove('on')">Cancel</button>
    </div>`);
  $("#dmReqSend").onclick = async () => {
    const note = ($("#dmReqNote")?.value || "").trim();
    const tid = dmThreadId(me.id, peerId);
    const local = dmThreads.find((x) => x.id === tid);
    if (local?.status === "accepted") {
      closeSheet();
      setChatMode("dm");
      openDmThread(tid);
      return toast("You are already connected");
    }
    if (local?.status === "pending") {
      closeSheet();
      return toast("A request is already pending");
    }
    try {
      try {
        const existing = await getDoc(doc(db, "dmThreads", tid));
        if (existing.exists()) {
          const d = existing.data();
          if (d.status === "accepted") {
            closeSheet();
            setChatMode("dm");
            openDmThread(tid);
            return toast("You are already connected");
          }
          if (d.status === "pending") {
            closeSheet();
            return toast("A request is already pending");
          }
        }
      } catch (_) { /* missing doc / old rules — continue */ }

      await setDoc(doc(db, "dmThreads", tid), {
        participants: [me.id, peerId].sort(),
        requestedBy: me.id,
        requestType: type === "mobile" ? "mobile" : "message",
        requestNote: note,
        status: "pending",
        shareMobile: false,
        lastMessage: "",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      closeSheet();
      toast("Request sent");
      setChatMode("dm");
    } catch (err) {
      console.error("dm request", err);
      const code = err?.code || "";
      const msg = err?.message || String(err);
      if (code === "permission-denied" || /permission/i.test(msg)) {
        toast("Blocked by security rules — deploy firestore.rules");
      } else {
        toast("Could not send request: " + (code || msg).slice(0, 60));
      }
    }
  };
}

function openDmThread(threadId) {
  const t = dmThreads.find((x) => x.id === threadId);
  if (!t || t.status !== "accepted") return toast("Chat not available until accepted");
  activeDmThreadId = threadId;
  const peer = otherParticipant(t);
  const pm = membersMap.get(peer) || {};
  if ($("#dmPeerName")) $("#dmPeerName").textContent = pm.name || displayPhone(peer);
  let meta = [pm.company, pm.designation].filter(Boolean).join(" · ");
  if (t.shareMobile || isAdmin) meta = (meta ? meta + " · " : "") + (peer || "");
  else meta = (meta ? meta + " · " : "") + displayPhone(peer);
  if ($("#dmPeerMeta")) $("#dmPeerMeta").textContent = meta;
  showDmChat();
  if (dmMsgUnsub) { dmMsgUnsub(); dmMsgUnsub = null; }
  const list = $("#dmMsgList");
  if (list) list.innerHTML = `<div class="empty">Loading…</div>`;
  dmMsgUnsub = onSnapshot(
    query(collection(db, "dmMessages"), where("threadId", "==", threadId), orderBy("createdAt", "asc"), limit(200)),
    (snap) => {
      if (!list) return;
      if (!snap.size) {
        list.innerHTML = `<div class="empty">No messages yet. Say hello.</div>`;
        return;
      }
      list.innerHTML = snap.docs.map((d) => {
        const m = d.data();
        const mine = m.senderPhone === me.id;
        return `<div class="row ${mine ? "mine" : "other"}"><div class="bub">${mine ? "" : `<div class="who" style="color:${colorOf(m.senderPhone)}">${esc(m.senderName || "")}</div>`}<div class="txt">${vacancyMarkup(m) ?? linkify(m.text || "")}</div></div></div>`;
      }).join("");
      list.scrollTop = list.scrollHeight;
    },
    (err) => {
      console.warn("dmMessages", err);
      // Fallback without orderBy
      if (dmMsgUnsub) { try { dmMsgUnsub(); } catch {} }
      dmMsgUnsub = onSnapshot(
        query(collection(db, "dmMessages"), where("threadId", "==", threadId), limit(200)),
        (snap) => {
          if (!list) return;
          const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => (a.createdAt?.toMillis?.() || 0) - (b.createdAt?.toMillis?.() || 0));
          list.innerHTML = docs.length ? docs.map((m) => {
            const mine = m.senderPhone === me.id;
            return `<div class="row ${mine ? "mine" : "other"}"><div class="bub">${mine ? "" : `<div class="who" style="color:${colorOf(m.senderPhone)}">${esc(m.senderName || "")}</div>`}<div class="txt">${vacancyMarkup(m) ?? linkify(m.text || "")}</div></div></div>`;
          }).join("") : `<div class="empty">No messages yet. Say hello.</div>`;
          list.scrollTop = list.scrollHeight;
        },
        () => { if (list) list.innerHTML = `<div class="empty">Could not load messages</div>`; }
      );
    }
  );
}

async function sendDmMsg() {
  if (!activeDmThreadId || !me) return;
  const t = ($("#dmMsg")?.value || "").trim();
  if (!t) return;
  $("#dmMsg").value = "";
  try {
    await writeChatMessage({text:t}, activeDmThreadId);
  } catch (err) {
    console.error(err);
    toast("Message not sent");
    if ($("#dmMsg")) $("#dmMsg").value = t;
  }
}
$("#dmSendBtn")?.addEventListener("click", sendDmMsg);
$("#dmMsg")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && matchMedia("(hover:hover)").matches) {
    e.preventDefault();
    sendDmMsg();
  }
});

/* ==================== MEMBERS ==================== */
let membersMap = new Map(), membersStarted = false, membersReady = null;
let memberDesFilter = "all";
let memberCoFilter = "all";
let memberDeptFilter = "all";
let memberTypeFilter = "all";
let memberQuickFilter = "all"; // all | mycompany

function myCompanyName() {
  return (me && me.company ? String(me.company).trim() : "") || "";
}

function countCompanyMates() {
  const co = myCompanyName();
  if (!co) return 0;
  let n = 0;
  for (const m of membersMap.values()) {
    if (m.active === false) continue;
    if (m.id === me?.id) continue;
    if ((m.company || "").trim() === co) n++;
  }
  return n;
}

function startMembers() {
  if (membersStarted) return membersReady; membersStarted = true;
  membersReady = new Promise((res) => {
    unsubs.push(onSnapshot(collection(db, "members"), (s) => {
      membersMap = new Map(s.docs.map((d) => [d.id, { id: d.id, ...d.data() }]));
      // discover country codes from member phones and refresh login dropdown
      for (const id of membersMap.keys()) registerCCFromPhone(id);
      rebuildCCSelect();
      renderMembers(); renderAdmins(); res();
    }, () => res()));
  });
  return membersReady;
}
/** Safe CSS url() for photo — do NOT use HTML esc() (& would become &amp; and break Firebase tokens). */
function cssUrl(u) {
  return String(u || "")
    .split(String.fromCharCode(92)).join(String.fromCharCode(92, 92))
    .split("'").join(String.fromCharCode(92) + "'");
}
const avStyle = (m) => {
  if (m && m.photoURL) {
    return `background-image:url('${cssUrl(m.photoURL)}');background-size:cover;background-position:center;background-color:${colorOf(m.id)}`;
  }
  return `background:${colorOf(m?.id)}`;
};
/** True if string looks like a phone number (not a real name) */
function looksLikePhone(s) {
  const t = String(s || "").trim();
  if (!t) return false;
  const digits = t.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return false;
  return /^[+\d][\d\s\-()]*$/.test(t);
}
/** Admin, self, or accepted mobile-share DM may see full number */
function canSeeMobile(peerPhone) {
  if (isAdmin) return true;
  if (!me || !peerPhone) return false;
  if (peerPhone === me.id) return true;
  const threads = typeof dmThreads !== "undefined" ? dmThreads : [];
  return threads.some(
    (t) =>
      t.status === "accepted" &&
      t.shareMobile &&
      Array.isArray(t.participants) &&
      t.participants.includes(peerPhone) &&
      t.participants.includes(me.id)
  );
}
/** Full number for allowed viewers; else mask centre (e.g. +91•••••4283) */
function displayPhone(phone, forceFull = false) {
  const p = String(phone || "");
  if (!p) return "";
  if (forceFull || canSeeMobile(p)) return p;
  const digits = p.replace(/\D/g, "");
  if (digits.length < 6) return "••••••";
  const last = digits.slice(-4);
  const ccMatch = p.match(/^\+\d{1,3}/);
  const cc = ccMatch ? ccMatch[0] : (digits.length >= 12 ? "+" + digits.slice(0, digits.length - 10) : "");
  return (cc || "") + "•••••" + last;
}
/** Prefer real name; if name missing or is a phone, show masked/full phone by access */
function displayNameOrPhone(name, phone) {
  const ph = phone || "";
  let real = String(name || "").trim();
  try {
    const mem = typeof membersMap !== "undefined" ? membersMap.get(ph) : null;
    if (mem && mem.name) real = String(mem.name).trim() || real;
  } catch (_) {}
  if (real && !looksLikePhone(real)) return real;
  return displayPhone(ph || real || name);
}
function isOnline(m) {
  if (!m.lastActive?.toMillis) return false;
  return Date.now() - m.lastActive.toMillis() < 3 * 60 * 1000;
}
function lastSeenText(m) {
  if (isOnline(m)) return "Online";
  if (!m.lastActive?.toMillis) return "";
  const ms = m.lastActive.toMillis();
  const mins = Math.floor((Date.now() - ms) / 60000);
  if (mins < 60) return `Last seen ${mins || 1}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `Last seen ${hrs}h ago`;
  return `Last seen ${fmtTime(ms)}`;
}
/** Derive member type for filtering (Employee / Vendor / Supplier / Service Provider) */
function memberTypeOf(m) {
  const des = (m.designation || "").trim().toLowerCase();
  const co = (m.company || "").trim().toLowerCase();
  const dept = (m.department || "").trim().toLowerCase();
  if (des === "service provider" || co === "service provider") return "Service Provider";
  if (des === "supplier" || co === "supplier") return "Supplier";
  if (des === "vendor" || co === "vendor") return "Vendor";
  // Known external vendor companies
  const vendorCos = ["bobst", "bobst india", "aegios", "aegios polyfilms", "copeland", "ysr engineering",
    "vighnesh engineering", "sharp engineering", "shriram enterprises", "kluber", "exxon mobil",
    "hindustan petroleum", "maffs valves", "leybold", "pfeiffer", "buhler"];
  if (vendorCos.some((v) => co === v || co.includes(v))) return "Vendor";
  return "Employee";
}
/** Members matching current Type (and higher-level filters for cascade). */
function membersForFilterOptions(level) {
  // level: "co" | "dept" | "des"
  // Cascade: Type → Company → Department → Designation
  const out = [];
  for (const m of membersMap.values()) {
    if (m.active === false) continue;
    if (memberTypeFilter !== "all" && memberTypeOf(m) !== memberTypeFilter) continue;
    if (level !== "co") {
      if (memberCoFilter !== "all") {
        const c = (m.company || "").trim();
        if (c !== memberCoFilter) continue;
      }
    }
    if (level === "des") {
      if (memberDeptFilter !== "all") {
        const d = (m.department || "").trim();
        if (d !== memberDeptFilter) continue;
      }
    }
    out.push(m);
  }
  return out;
}
function uniqueDesignations() {
  const set = new Set();
  for (const m of membersForFilterOptions("des")) {
    const d = (m.designation || "").trim();
    if (d && !["vendor", "supplier", "service provider"].includes(d.toLowerCase())) set.add(d);
  }
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}
function uniqueCompanies() {
  const set = new Set();
  for (const m of membersForFilterOptions("co")) {
    const c = (m.company || "").trim();
    if (c && !["vendor", "supplier", "service provider"].includes(c.toLowerCase())) set.add(c);
  }
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}
function uniqueDepartments() {
  const set = new Set();
  for (const m of membersForFilterOptions("dept")) {
    const d = (m.department || "").trim();
    if (d && !["vendor", "supplier", "service provider"].includes(d.toLowerCase())) set.add(d);
  }
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}
function fillSelect(sel, allLabel, values, current) {
  if (!sel) return "all";
  let cur = current || "all";
  if (cur !== "all" && !values.includes(cur)) cur = "all";
  const opts = [`<option value="all">${esc(allLabel)}</option>`];
  for (const v of values) {
    opts.push(`<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(v)}</option>`);
  }
  sel.innerHTML = opts.join("");
  sel.value = cur;
  return cur;
}
function renderDesFilters() {
  memberDesFilter = fillSelect($("#mDesSelect"), "All designations", uniqueDesignations(), memberDesFilter);
}
function renderCompanyFilters() {
  memberCoFilter = fillSelect($("#mCoSelect"), "All companies", uniqueCompanies(), memberCoFilter);
}
function renderDeptFilters() {
  memberDeptFilter = fillSelect($("#mDeptSelect"), "All departments", uniqueDepartments(), memberDeptFilter);
}
function typeLabel(t) {
  if (t === "Employee") return "Packaging Members";
  return t;
}
function renderTypeFilters() {
  const el = $("#mTypeFilters");
  if (!el) return;
  el.querySelectorAll(".chip").forEach((c) => {
    c.classList.toggle("on", (c.dataset.type || "all") === memberTypeFilter);
  });
}
function renderActiveFilterTags() {
  const el = $("#mActiveFilters");
  if (!el) return;
  const tags = [];
  if (memberQuickFilter === "mycompany" && myCompanyName()) tags.push(["quick", "My company"]);
  if (memberTypeFilter !== "all") tags.push(["type", typeLabel(memberTypeFilter)]);
  if (memberCoFilter !== "all") tags.push(["co", memberCoFilter]);
  if (memberDeptFilter !== "all") tags.push(["dept", memberDeptFilter]);
  if (memberDesFilter !== "all") tags.push(["des", memberDesFilter]);
  if (!tags.length) {
    el.classList.add("hide");
    el.innerHTML = "";
    return;
  }
  el.classList.remove("hide");
  el.innerHTML = tags.map(([k, v]) =>
    `<span class="m-tag">${esc(v)} <button type="button" data-clear="${k}" aria-label="Clear">×</button></span>`
  ).join("") + `<span class="m-tag" style="background:transparent;border-style:dashed"><button type="button" data-clear="all" style="font-size:12px">Clear all</button></span>`;
}
let memberSelectMode = false;
const selectedMembers = new Set();

function updateMemberAdminBar() {
  const bar = $("#memberAdminBar");
  if (!bar) return;
  bar.classList.toggle("hide", !isAdmin);
  const tog = $("#mSelectToggle");
  const bulk = $("#mBulkDelete");
  const count = $("#mSelectCount");
  if (tog) tog.textContent = memberSelectMode ? "Cancel" : "Select";
  if (bulk) bulk.classList.toggle("hide", !memberSelectMode || selectedMembers.size === 0);
  if (count) {
    count.classList.toggle("hide", !memberSelectMode);
    count.textContent = memberSelectMode ? `${selectedMembers.size} selected` : "";
  }
}

function updateCompanyMatesUI() {
  const co = myCompanyName();
  const mates = countCompanyMates();
  const chip = $("#myCompanyChip");
  const banner = $("#companyMatesBanner");
  const text = $("#companyMatesText");

  // Show/hide My company chip
  if (chip) {
    if (co) {
      chip.classList.remove("hide");
      chip.textContent = mates > 0 ? `My company (${mates})` : "My company";
      chip.classList.toggle("on", memberQuickFilter === "mycompany");
    } else {
      chip.classList.add("hide");
      if (memberQuickFilter === "mycompany") memberQuickFilter = "all";
    }
  }
  // Quick "All" chip state
  const allChip = $("#mQuickFilters")?.querySelector('[data-quick="all"]');
  if (allChip) allChip.classList.toggle("on", memberQuickFilter === "all");

  // Company mates banner (only when not already filtering by my company)
  if (banner && text) {
    if (co && mates > 0 && memberQuickFilter !== "mycompany" && memberCoFilter === "all") {
      text.textContent = mates === 1
        ? `1 person from ${co} is already on PackLink`
        : `${mates} people from ${co} are already on PackLink`;
      banner.classList.remove("hide");
    } else {
      banner.classList.add("hide");
    }
  }
}

function renderMembers() {
  const q = ($("#mSearch")?.value || "").trim().toLowerCase();
  renderDesFilters();
  renderCompanyFilters();
  renderDeptFilters();
  renderTypeFilters();
  renderActiveFilterTags();
  updateMemberAdminBar();
  updateCompanyMatesUI();

  const myCo = myCompanyName();
  const arr = [...membersMap.values()].filter((m) => {
    if (m.active === false) return false;
    if (memberQuickFilter === "mycompany" && myCo) {
      if ((m.company || "").trim() !== myCo) return false;
    }
    if (memberTypeFilter !== "all") {
      if (memberTypeOf(m) !== memberTypeFilter) return false;
    }
    if (memberCoFilter !== "all") {
      const c = (m.company || "").trim();
      if (c !== memberCoFilter) return false;
    }
    if (memberDeptFilter !== "all") {
      const d = (m.department || "").trim();
      if (d !== memberDeptFilter) return false;
    }
    if (memberDesFilter !== "all") {
      const d = (m.designation || "").trim();
      if (d !== memberDesFilter) return false;
    }
    if (q && ![m.name, m.company, m.plant, m.designation, m.department, m.mobile].join(" ").toLowerCase().includes(q)) return false;
    return true;
  }).sort((a, b) => (isOnline(b) - isOnline(a)) || (a.name || "").localeCompare(b.name || ""));
  $("#mList").innerHTML = arr.length ? arr.map((m) => {
    const sel = selectedMembers.has(m.id);
    const check = (isAdmin && memberSelectMode)
      ? `<input type="checkbox" class="m-check" data-check="${esc(m.id)}" ${sel ? "checked" : ""} aria-label="Select">`
      : "";
    const titleName = displayNameOrPhone(m.name, m.id);
    const sub = [m.company, m.plant, m.designation, m.department].filter(Boolean).join(" · ") || displayPhone(m.mobile || m.id);
    const badges = [
      m.verifiedProfile === true ? '<span class="tag">Verified profile</span>' : "",
      m.role === "admin" ? '<span class="tag">Admin</span>' : "",
      m.openToWork ? '<span class="work-badge">Open to work</span>' : "",
      m.isHiring ? '<span class="hire-badge">Hiring</span>' : "",
      m.openToMobility ? '<span class="mobility-badge">Open to transfer</span>' : ""
    ].join("");
    return `<button class="item ${sel ? "selected" : ""}" data-id="${esc(m.id)}">${check}<div class="av" style="${avStyle(m)}">${m.photoURL ? "" : esc(initial(titleName))}</div><div><div class="t"><span class="dot ${isOnline(m) ? "" : "off"}"></span>${esc(titleName)}${badges}</div><div class="s">${esc(sub)}${lastSeenText(m) ? " · " + lastSeenText(m) : ""}</div></div></button>`;
  }).join("") : `<div class="empty">No members found.<br><small>Try clearing filters or search by company / plant / designation.</small><div class="empty-actions"><button type="button" class="btn sm ghost" id="mClearFilters">Clear filters</button></div></div>`;
  $("#mClearFilters")?.addEventListener("click", () => {
    if ($("#mSearch")) $("#mSearch").value = "";
    memberQuickFilter = "all";
    memberTypeFilter = "all";
    memberCoFilter = "all";
    memberDeptFilter = "all";
    memberDesFilter = "all";
    if ($("#mCoSelect")) $("#mCoSelect").value = "all";
    if ($("#mDeptSelect")) $("#mDeptSelect").value = "all";
    if ($("#mDesSelect")) $("#mDesSelect").value = "all";
    renderMembers();
  });
  // profile completeness banner
  const incomplete = me && (!me.photoURL || !me.about || !me.company);
  $("#profileBanner")?.classList.toggle("hide", !incomplete);
}
$("#mSearch").addEventListener("input", renderMembers);

// Quick filters: All / My company
$("#mQuickFilters")?.addEventListener("click", (e) => {
  const c = e.target.closest(".chip");
  if (!c) return;
  const next = c.dataset.quick || "all";
  memberQuickFilter = next;
  if (next === "mycompany") {
    // Clear company dropdown so quick filter owns the filter
    memberCoFilter = "all";
    if ($("#mCoSelect")) $("#mCoSelect").value = "all";
  }
  renderMembers();
});
$("#showMyCompany")?.addEventListener("click", () => {
  memberQuickFilter = "mycompany";
  memberCoFilter = "all";
  if ($("#mCoSelect")) $("#mCoSelect").value = "all";
  renderMembers();
  // Jump to members tab if not already there
  const membersTab = document.querySelector('[data-p="members"]');
  if (membersTab && !membersTab.classList.contains("on")) membersTab.click();
});

$("#mTypeFilters")?.addEventListener("click", (e) => {
  const c = e.target.closest(".chip");
  if (!c) return;
  const next = c.dataset.type || "all";
  if (next !== memberTypeFilter) {
    memberTypeFilter = next;
    // Reset dependent filters when type changes (options cascade)
    memberCoFilter = "all";
    memberDeptFilter = "all";
    memberDesFilter = "all";
  }
  renderMembers();
});
$("#mCoSelect")?.addEventListener("change", (e) => {
  memberCoFilter = e.target.value || "all";
  memberDeptFilter = "all";
  memberDesFilter = "all";
  // If user picks a company from dropdown, clear quick "My company"
  if (memberCoFilter !== "all") memberQuickFilter = "all";
  renderMembers();
});
$("#mDeptSelect")?.addEventListener("change", (e) => {
  memberDeptFilter = e.target.value || "all";
  memberDesFilter = "all";
  renderMembers();
});
$("#mDesSelect")?.addEventListener("change", (e) => {
  memberDesFilter = e.target.value || "all";
  renderMembers();
});
$("#mActiveFilters")?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-clear]");
  if (!btn) return;
  const k = btn.dataset.clear;
  if (k === "all" || k === "type") memberTypeFilter = "all";
  if (k === "all" || k === "co") memberCoFilter = "all";
  if (k === "all" || k === "dept") memberDeptFilter = "all";
  if (k === "all" || k === "des") memberDesFilter = "all";
  if (k === "all" || k === "quick") memberQuickFilter = "all";
  renderMembers();
});
$("#mSelectToggle")?.addEventListener("click", () => {
  if (!isAdmin) return;
  memberSelectMode = !memberSelectMode;
  if (!memberSelectMode) selectedMembers.clear();
  renderMembers();
});
$("#mBulkDelete")?.addEventListener("click", () => {
  if (!isAdmin || !selectedMembers.size) return;
  const ids = [...selectedMembers].filter((id) => id !== SUPER_ADMIN);
  if (!ids.length) return toast("Cannot remove the super admin");
  confirmSheet(
    `Delete ${ids.length} member${ids.length > 1 ? "s" : ""}?`,
    "They will be logged out and can no longer sign in. This cannot be undone.",
    "Delete",
    async () => {
      try {
        // Firestore batch max 500 ops; each member = 2 deletes
        const chunk = 200;
        for (let i = 0; i < ids.length; i += chunk) {
          const slice = ids.slice(i, i + chunk);
          const b = writeBatch(db);
          for (const id of slice) {
            b.delete(doc(db, "members", id));
            b.delete(doc(db, "memberPrivate", id));
          }
          await b.commit();
        }
        selectedMembers.clear();
        memberSelectMode = false;
        toast(`Removed ${ids.length} member${ids.length > 1 ? "s" : ""}`);
        renderMembers();
      } catch (e) {
        console.error(e);
        toast("Bulk delete failed");
      }
    }
  );
});
$("#mList").addEventListener("click", (e) => {
  const check = e.target.closest(".m-check");
  if (check) {
    e.preventDefault();
    e.stopPropagation();
    const id = check.dataset.check;
    if (selectedMembers.has(id)) selectedMembers.delete(id);
    else selectedMembers.add(id);
    renderMembers();
    return;
  }
  const b = e.target.closest(".item");
  if (!b) return;
  const id = b.dataset.id;
  if (memberSelectMode && isAdmin) {
    if (selectedMembers.has(id)) selectedMembers.delete(id);
    else selectedMembers.add(id);
    renderMembers();
    return;
  }
  openMember(id);
});

async function wireGroupMute(id) {
  const button = $("#groupMute");
  if (!button) return;
  try {
    const state = doc(db,"groupMutes",id);
    const [current, gate] = await Promise.all([getDoc(state),getDoc(doc(db,"releaseFlags","chatMute"))]);
    const mute = current.data()?.muted !== true;
    if (!button.isConnected || (mute && gate.data()?.enabled !== true)) return;
    button.hidden = false;
    button.textContent = mute ? "Mute group posting" : "Restore group posting";
    button.onclick = () => {
      sheet(`<h3>${button.textContent}</h3><label>Reason<input id="muteReason" maxlength="300"></label><button class="btn" id="confirmMute">Confirm</button>`);
      $("#confirmMute").onclick = async event => {
        const submit = event.currentTarget, reason = $("#muteReason").value.trim();
        if (!reason) return toast("Enter a reason");
        submit.disabled = true;
        const audit = doc(collection(db,"groupMuteAudit"));
        const batch = writeBatch(db);
        batch.set(state,{muted:mute,event:audit.id});
        batch.set(audit,{actor:me.id,target:id,muted:mute,reason,at:serverTimestamp()});
        try { await batch.commit(); closeSheet(); toast("Group posting updated"); }
        catch { toast("Action unavailable. Reopen the member profile."); submit.disabled = false; }
      };
    };
  } catch { /* The control stays hidden when the policy cannot be read. */ }
}
async function openMember(id) {
  const m = membersMap.get(id); if (!m) return;
  let priv = {};
  if (isAdmin) { try { const p = await getDoc(doc(db, "memberPrivate", id)); if (p.exists()) priv = p.data(); } catch {} }
  const kv = (k, v) => v ? `<div class="kv"><span>${k}</span><span>${esc(v)}</span></div>` : "";
  const isSuperM = id === SUPER_ADMIN;
  const canChangeRole = me.id === SUPER_ADMIN && !isSuperM;
  const canRemove = !isSuperM && (canChangeRole || (m.role ?? "member") === "member");

  const muteControl = (isAdmin || me.role === "chatModerator") && id !== me.id && !isSuperM && (m.role || "member") === "member"
    ? '<button type="button" class="btn sm ghost" id="groupMute" hidden></button>' : "";
  if (isAdmin) {
    // Editable admin form for any field
    sheet(`<div style="display:flex;gap:12px;align-items:center;margin-bottom:12px"><div class="av big" style="${avStyle(m)};width:64px;height:64px;font-size:26px">${m.photoURL ? "" : esc(initial(m.name))}</div><div><h3 style="margin:0">${esc(m.name || id)}</h3><div class="s" style="color:var(--muted);margin-top:2px"><span class="dot ${isOnline(m) ? "" : "off"}"></span>${esc(lastSeenText(m) || "Offline")}</div><div class="s" style="color:var(--muted);font-size:12px;margin-top:2px">${esc(id)}</div></div></div>
      <p style="margin:0 0 10px;font-size:12px;color:var(--muted)">Tap any field to edit. Save when done.</p>
      <div class="field"><label>Name</label><input id="admName" maxlength="60" value="${esc(m.name || "")}"></div>
      <div class="field"><label>About</label><textarea id="admAbout" rows="2" maxlength="200">${esc(m.about || "")}</textarea></div>
      <div class="field"><label>Company</label><input id="admCompany" maxlength="80" value="${esc(m.company || "")}"></div>
      <div class="field"><label>Plant / City</label><input id="admPlant" maxlength="60" value="${esc(m.plant || "")}"></div>
      <div class="field"><label>Designation</label><input id="admDes" maxlength="60" value="${esc(m.designation || "")}"></div>
      <div class="field"><label>Department</label><input id="admDept" maxlength="60" value="${esc(m.department || "")}"></div>
      <div class="field"><label>Email (private)</label><input id="admEmail" type="email" maxlength="120" value="${esc(priv.email || "")}"></div>
      <div class="field"><label>CTC (private)</label><input id="admCtc" maxlength="40" value="${esc(priv.ctc || "")}"></div>
      <div class="field"><label>Start year</label><input id="admStartYear" type="number" min="1970" max="2030" value="${m.startYear ?? ""}"></div>
      <div class="field"><label>Date of birth</label><input id="admDob" type="date" value="${esc(m.dob || "")}"></div>
      <div class="field"><label>Target designation</label><input id="admTargetDes" maxlength="60" value="${esc(m.targetDesignation || "")}"></div>
      <div class="field"><label>Target CTC</label><input id="admTargetCtc" maxlength="40" value="${esc(m.targetCtc || "")}"></div>
      <label class="check-row" style="display:flex;align-items:center;gap:10px;margin:8px 0 14px;cursor:pointer">
        <input type="checkbox" id="admMobility" ${m.openToMobility ? "checked" : ""}>
        <span>Open to transfer / training in other plants</span>
      </label>
      <div class="acts" style="flex-wrap:wrap">
        <button class="btn sm" id="admSave">Save changes</button>
        <a class="btn sm" href="tel:${esc(id)}" style="text-decoration:none">Call</a>
        <a class="btn sm amber" href="https://wa.me/${esc(String(id).replace(/\D/g, ""))}" target="_blank" rel="noopener" style="text-decoration:none">WhatsApp</a>
        <label><input id="admVerified" type="checkbox" ${id === me.id ? "disabled" : ""} ${m.verifiedProfile === true ? "checked" : ""}> Verified profile</label>
        ${muteControl}
        ${canChangeRole ? '<label>Role <select id="mRole"><option value="member">Member</option><option value="admin">App Admin</option><option value="chatModerator">Chat Admin</option></select></label>' : ""}
        ${canRemove ? `<button class="btn sm danger" id="mDel">Remove member</button>` : ""}
        <button class="btn sm ghost" onclick="document.getElementById('scrim').classList.remove('on')">Close</button>
      </div>`);
    $("#admSave").onclick = async () => {
      const name = ($("#admName")?.value || "").trim();
      if (!name) return toast("Name cannot be empty");
      const data = {
        name,
        ...(id !== me.id && $("#admVerified").checked !== (m.verifiedProfile === true) ? { verifiedProfile: $("#admVerified").checked } : {}),
        about: ($("#admAbout")?.value || "").trim(),
        company: ($("#admCompany")?.value || "").trim(),
        plant: ($("#admPlant")?.value || "").trim(),
        designation: ($("#admDes")?.value || "").trim(),
        department: ($("#admDept")?.value || "").trim(),
        startYear: ($("#admStartYear")?.value || "").trim() === "" ? null : Number($("#admStartYear").value),
        dob: ($("#admDob")?.value || "").trim(),
        targetDesignation: ($("#admTargetDes")?.value || "").trim(),
        targetCtc: ($("#admTargetCtc")?.value || "").trim(),
        openToMobility: !!$("#admMobility")?.checked
      };
      const email = ($("#admEmail")?.value || "").trim();
      const ctc = ($("#admCtc")?.value || "").trim();
      try {
        await updateDoc(doc(db, "members", id), data);
        await setDoc(doc(db, "memberPrivate", id), { email, ctc }, { merge: true });
        Object.assign(m, data);
        membersMap.set(id, { ...m, ...data });
        closeSheet();
        renderMembers();
        toast("Member updated");
      } catch (err) {
        console.error(err);
        toast("Could not save member");
      }
    };
    void wireGroupMute(id);
    if (canChangeRole) {
      $("#mRole").value = m.role || "member";
      $("#mRole").onchange = e => updateDoc(doc(db,"members",id),{role:e.target.value}).then(()=>toast("Role updated")).catch(()=>toast("Not allowed"));
    }
    if ($("#mDel")) {
      $("#mDel").onclick = () => confirmSheet("Remove member?", `${m.name || id} will be logged out and can no longer sign in.`, "Remove", async () => {
        try { const b = writeBatch(db); b.delete(doc(db, "members", id)); b.delete(doc(db, "memberPrivate", id)); await b.commit(); toast("Member removed"); } catch { toast("Could not remove"); }
      });
    }
    return;
  }

  // Non-admin: masked mobile; can request personal message or mobile number
  const isSelf = id === me?.id;
  sheet(`<div style="display:flex;gap:12px;align-items:center;margin-bottom:8px"><div class="av big" style="${avStyle(m)};width:64px;height:64px;font-size:26px">${m.photoURL ? "" : esc(initial(m.name))}</div><div><h3 style="margin:0">${esc(m.name || displayPhone(id))}${m.openToMobility ? ' <span class="mobility-badge">Open to transfer</span>' : ""}</h3><div class="s" style="color:var(--muted)">${esc(m.about || "")}</div><div class="s" style="color:var(--muted);margin-top:2px"><span class="dot ${isOnline(m) ? "" : "off"}"></span>${esc(lastSeenText(m) || "Offline")}</div></div></div>
    ${kv("Mobile", displayPhone(m.mobile || id))}${kv("Company", m.company)}${kv("Plant / City", m.plant)}${kv("Designation", m.designation)}${kv("Department", m.department)}
    ${m.startYear ? kv("Experience", (new Date().getFullYear() - Number(m.startYear)) + " years (since " + m.startYear + ")") : ""}
    ${m.dob ? kv("Date of birth", m.dob) : ""}
    ${m.targetDesignation ? kv("Target role", m.targetDesignation) : ""}
    ${m.targetCtc ? kv("Target CTC", m.targetCtc) : ""}
    <p style="margin:10px 0 8px;font-size:12px;color:var(--muted)">Full mobile is private. Send a request — they must accept before you can chat or see their number.</p>
    <div class="acts" style="flex-wrap:wrap">
    ${muteControl}
    ${!isSelf ? `<button class="btn sm" id="reqMsg">Message request</button>
    <button class="btn sm amber" id="reqMobile">Ask for mobile</button>` : ""}
    <button class="btn sm ghost" onclick="document.getElementById('scrim').classList.remove('on')">Close</button></div>`);
  void wireGroupMute(id);
  if (!isSelf) {
    $("#reqMsg")?.addEventListener("click", () => { closeSheet(); openDmRequestSheet(id, "message"); });
    $("#reqMobile")?.addEventListener("click", () => { closeSheet(); openDmRequestSheet(id, "mobile"); });
  }
}
function renderAdmins() {
  const a = [...membersMap.values()].filter((m) => m.role === "admin");
  $("#admList").innerHTML = a.map((m) => `<button class="item" data-id="${esc(m.id)}"><div class="av" style="${avStyle(m)}">${m.photoURL ? "" : esc(initial(m.name))}</div><div><div class="t">${esc(m.name || m.id)}</div><div class="s">${esc(m.mobile || m.id)}</div></div></button>`).join("") || `<div class="empty">No admins yet.</div>`;
}
$("#admList").addEventListener("click", (e) => { const b = e.target.closest(".item"); if (b) openMember(b.dataset.id); });

/* ---------- admin: pending access requests ---------- */
let pendingUnsub = null;
function startPending() {
  if (!isAdmin) return;
  if (pendingUnsub) return;
  pendingUnsub = onSnapshot(
    query(collection(db, "accessRequests"), where("status", "==", "pending")),
    (snap) => {
      const rows = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a,b) => (b.requestedAt?.toMillis?.() || 0) - (a.requestedAt?.toMillis?.() || 0));
      const el = $("#pendingList");
      if (!el) return;
      if (!rows.length) {
        el.innerHTML = `<div class="empty">No pending requests.</div>`;
        return;
      }
      el.innerHTML = rows.map((r) => {
        const mob = r.mobile || r.id;
        const when = r.requestedAt?.toMillis ? fmtTime(r.requestedAt.toMillis()) : "";
        return `<div class="item" style="cursor:default">
          <div class="av" style="background:${colorOf(mob)}">${esc(initial(mob))}</div>
          <div style="flex:1">
            <div class="t">${esc(mob)}</div>
            <div class="s">Requested ${esc(when)} · ${esc([r.relation,r.area,r.scenario].filter(Boolean).join(" / "))}</div>
          </div>
          <button class="btn sm amber" data-approve="${esc(mob)}">Approve</button>
        </div>`;
      }).join("");
    },
    () => {}
  );
  unsubs.push(() => { if (pendingUnsub) { pendingUnsub(); pendingUnsub = null; } });
}

document.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-approve]");
  if (!btn || !isAdmin) return;
  const mob = btn.dataset.approve;
  if (!mob) return;
  btn.disabled = true;
  btn.textContent = "Approving…";
  try {
    await runTransaction(db, async tx => {
      const member = doc(db, "members", mob), request = doc(db, "accessRequests", mob);
      const pending = await tx.get(request), existing = await tx.get(member);
      if (!pending.exists() || pending.data().status !== "pending") return;
      if (existing.exists() && existing.data().active === false) throw Error("Inactive member");
      if (!existing.exists()) tx.set(member, { mobile: mob, name: mob, role: "member", active: true,
        addedBy: me.id, createdAt: serverTimestamp() });
      tx.update(request, { status: "approved", approvedAt: serverTimestamp(), approvedBy: me.id });
    });
    toast("Membership approved");
  } catch (err) {
    toast("Could not approve");
    btn.disabled = false;
    btn.textContent = "Approve";
  }
});

/* ---------- admin: Excel upload ---------- */
function normPhone(v) {
  const raw = String(v ?? "").trim(), d = raw.replace(/\D/g, "");
  let out = null;
  if (raw.startsWith("+") || raw.startsWith("00")) {
    const digits = raw.startsWith("00") ? d.replace(/^00/, "") : d;
    if (digits.length >= 8 && digits.length <= 15) out = "+" + digits;
  } else if (d.length === 10) {
    out = "+91" + d;
  } else if (d.length === 12 && d.startsWith("91")) {
    out = "+" + d;
  } else if (d.length === 11 && d[0] === "0") {
    out = "+91" + d.slice(1);
  }
  if (out) registerCCFromPhone(out);
  return out;
}
let parsed = [];
$("#xlIn").addEventListener("change", async (e) => {
  const f = e.target.files[0]; if (!f) return;
  if (!isAdmin) return;
  if (!window.XLSX) return toast("Excel reader still loading, try again");
  await startMembers();
  const wb = XLSX.read(await f.arrayBuffer(), { type: "array" });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "", raw: false });
  const seen = new Set(); parsed = []; let bad = 0, dup = 0;
  for (const r of rows) {
    const g = {}; Object.keys(r).forEach((k) => (g[k.toLowerCase().replace(/\s+/g, "")] = String(r[k]).trim()));
    const mob = normPhone(g["mobilenumber"] ?? g["mobile"] ?? g["phone"]);
    if (!mob) { bad++; continue; }
    if (seen.has(mob)) { dup++; continue; } seen.add(mob);
    parsed.push({ mob, name: g["name"] || mob, company: g["companyname"] || g["company"] || "", designation: g["designation"] || "", department: g["department"] || "", ctc: g["ctc"] || "", email: g["emailid"] || g["email"] || "", authority: g["authority"] || "", isNew: !membersMap.has(mob) });
  }
  const news = parsed.filter((p) => p.isNew).length;
  $("#xlPrev").innerHTML = `<p><b>${parsed.length}</b> valid numbers (${news} new, ${parsed.length - news} already added). ${bad} skipped (invalid number), ${dup} duplicates in file.</p>
    <div class="pw"><table class="prev"><tr><th>Mobile</th><th>Name</th><th>Company</th><th>Dept</th></tr>${parsed.slice(0, 8).map((p) => `<tr><td>${esc(p.mob)}</td><td>${esc(p.name)}</td><td>${esc(p.company)}</td><td>${esc(p.department)}</td></tr>`).join("")}</table></div>
    ${parsed.length ? `<button class="btn amber" id="xlGo">Add ${parsed.length} members</button>` : ""}`;
  $("#xlGo")?.addEventListener("click", uploadMembers);
});
async function uploadMembers() {
  if (!isAdmin) return;
  const btn = $("#xlGo"); btn.disabled = true;
  try {
    const rows = parsed.filter((p) => p.mob !== SUPER_ADMIN); let done = 0;
    for (let i = 0; i < rows.length; i += 200) {
      const b = writeBatch(db);
      rows.slice(i, i + 200).forEach((p) => {
        const pub = { mobile: p.mob, name: p.name, company: p.company, designation: p.designation, department: p.department, active: true, addedBy: me.id };
        if (p.isNew) { pub.role = "member"; pub.createdAt = serverTimestamp(); }
        b.set(doc(db, "members", p.mob), pub, { merge: true });
        b.set(doc(db, "memberPrivate", p.mob), { ctc: p.ctc, email: p.email, authority: p.authority }, { merge: true });
      });
      await b.commit(); done += Math.min(200, rows.length - i); btn.textContent = `Uploading ${done}/${rows.length}…`;
    }
    rows.forEach((p) => registerCCFromPhone(p.mob));
    rebuildCCSelect();
    toast(`${rows.length} members saved`); $("#xlPrev").innerHTML = ""; $("#xlIn").value = ""; parsed = [];
  } catch (e) { console.error(e); toast("Upload failed"); btn.disabled = false; }
}
$("#aAdd").onclick = async () => {
  const mob = normPhone($("#aMob").value); if (!mob) return toast("Enter a valid mobile number (add + and country code for non-India)");
  await startMembers();
  try {
    const isNew = !membersMap.has(mob);
    const d = { mobile: mob, name: $("#aName").value.trim() || mob, company: $("#aCo").value.trim(), designation: $("#aDes").value.trim(), department: $("#aDep").value.trim(), active: true, addedBy: me.id };
    if (isNew) { d.role = "member"; d.createdAt = serverTimestamp(); }
    await setDoc(doc(db, "members", mob), d, { merge: true });
    registerCCFromPhone(mob); rebuildCCSelect();
    ["#aMob", "#aName", "#aCo", "#aDes", "#aDep"].forEach((s) => ($(s).value = "")); toast("Member added");
  } catch { toast("Could not add member"); }
};

/* ---------- admin: Download members Excel ---------- */
$("#xlDownload")?.addEventListener("click", async () => {
  if (!isAdmin) return;
  if (!window.XLSX) return toast("Excel library still loading, try again");
  await startMembers();
  let privateRows;
  try {
    // An unfiltered private-directory query requires current app-admin access.
    const result = await getDocsFromServer(collection(db, "memberPrivate"));
    privateRows = new Map(result.docs.map(row => [row.id, row.data()]));
  } catch { return toast("Export requires current app administrator access."); }
  const rows = [];
  for (const m of membersMap.values()) {
    if (m.active === false) continue;
    const priv = privateRows.get(m.id) || {};
    rows.push({
      "Mobile Number": m.mobile || m.id,
      "Name": m.name || "",
      "Company Name": m.company || "",
      "Designation": m.designation || "",
      "Department": m.department || "",
      "Type": memberTypeOf(m),
      "CTC": priv.ctc || "",
      "Email ID": priv.email || "",
      "Authority": priv.authority || "",
      "Start Year": m.startYear ?? "",
      "Experience Years": m.startYear ? (new Date().getFullYear() - Number(m.startYear)) : "",
      "Date of Birth": m.dob || "",
      "Target Designation": m.targetDesignation || "",
      "Target CTC": m.targetCtc || "",
      "Open to Mobility": m.openToMobility ? "Yes" : ""
    });
  }
  if (!rows.length) return toast("No members to download");
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Members");
  XLSX.writeFile(wb, `PackLink-Members-${new Date().toISOString().slice(0, 10)}.xlsx`);
  toast(`Downloaded ${rows.length} members`);
});

/* ==================== JOBS ==================== */
let jobsData = [], jobFilter = "all";
let jobApplicationRun = 0;
const savingJobInterests = new Set();
const jobInterestKey = (candidateId, jobId) => JSON.stringify([candidateId, jobId]);
function startJobs() {
  unsubs.push(onSnapshot(query(collection(db, "jobs"), orderBy("createdAt", "desc"), limit(100)), (s) => { jobsData = s.docs.map((d) => ({ ...d.data(), id: d.id })); renderJobs(); }));
}
function countRecentJobs() {
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  return (jobsData || []).filter((j) => j.createdAt?.toMillis && j.createdAt.toMillis() >= weekAgo).length;
}
function countUrgentJobs() {
  return (jobsData || []).filter((j) => j.urgent).length;
}
function updateJobsInsight() {
  const el = $("#jobsInsight");
  const text = $("#jobsInsightText");
  if (!el || !text) return;
  const recent = countRecentJobs();
  const urgent = countUrgentJobs();
  // Hide when user is already on recent/urgent filter
  if (jobFilter === "recent" || jobFilter === "urgent" || (!recent && !urgent)) {
    el.classList.add("hide");
    return;
  }
  if (urgent > 0) {
    text.textContent = urgent === 1 ? "1 urgent hire open right now" : `${urgent} urgent hires open right now`;
    el.dataset.focus = "urgent";
  } else {
    text.textContent = recent === 1 ? "1 new job posted this week" : `${recent} new jobs posted this week`;
    el.dataset.focus = "recent";
  }
  el.classList.remove("hide");
}
function setJobFilter(filter) {
  jobFilter = filter || "all";
  $("#jFilters")?.querySelectorAll(".chip").forEach((x) => {
    x.classList.toggle("on", (x.dataset.filter || "all") === jobFilter);
  });
  renderJobs();
}
function renderJobs() {
  const q = ($("#jSearch")?.value || "").trim().toLowerCase();
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  updateJobsInsight();
  let arr = jobsData.filter((j) => {
    if (jobFilter === "mine" && j.postedBy !== me?.id) return false;
    if (jobFilter === "recent" && !(j.createdAt?.toMillis && j.createdAt.toMillis() >= weekAgo)) return false;
    if (jobFilter === "urgent" && !j.urgent) return false;
    if (jobFilter === "hiring" && (j.jobKind || "hiring") === "seeking") return false;
    if (jobFilter === "seeking" && j.jobKind !== "seeking") return false;
    const skillText = Array.isArray(j.skills) ? j.skills.join(" ") : (j.skills || "");
    if (q && ![j.title, j.company, j.location, j.description, skillText, j.experience, j.salary, j.minQualification].join(" ").toLowerCase().includes(q)) return false;
    return true;
  });
  $("#jList").innerHTML = arr.length ? arr.map((j) => {
    const interest = new Set(Array.isArray(j.interested) ? j.interested : []);
    const interested = interest.has(me?.id);
    const saving = savingJobInterests.has(jobInterestKey(me?.id, j.id));
    const icount = interest.size;
    const skills = jobSkills(j);
    const skillHtml = skills.length
      ? `<div class="job-skills">${skills.map((s) => `<span class="skill-chip">${esc(s)}</span>`).join("")}</div>`
      : "";
    const urgentTag = j.urgent ? `<span class="job-urgent">Urgent</span>` : "";
    const kindTag = j.jobKind === "seeking"
      ? `<span class="job-kind seeking">Seeking</span>`
      : `<span class="job-kind hiring">Hiring</span>`;
    const expQ = [
      j.experience ? `Exp: ${j.experience}` : "",
      j.salary ? `CTC: ${j.salary}` : "",
      j.minQualification ? `Qual: ${j.minQualification}` : ""
    ].filter(Boolean).join(" · ");
    return `<div class="card job"><h3>${esc(j.title)}${kindTag}${urgentTag}</h3><div class="co">${esc([j.company, j.location].filter(Boolean).join(" · "))}</div>
    ${expQ ? `<div class="s" style="margin:6px 0 2px;font-size:13px;color:var(--muted)">${esc(expQ)}</div>` : ""}
    ${skillHtml}${j.description ? `<div class="d">${linkify(j.description)}</div>` : ""}
    <div class="f"><span>Posted by ${esc(j.postedByName || j.postedBy)}${j.createdAt?.toMillis ? " · " + fmtTime(j.createdAt.toMillis()) : ""}${icount ? " · " + icount + " interested" : ""}</span></div>
    <div class="acts" style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">${j.contact ? `<a class="btn sm" style="text-decoration:none" href="tel:${esc(j.contact)}">Call</a><a class="btn sm amber" style="text-decoration:none" target="_blank" rel="noopener" href="https://wa.me/${esc(String(j.contact).replace(/\D/g, ""))}">WhatsApp</a>` : ""}
    <button class="btn sm ${interested ? "amber" : "ghost"}" data-interest="${esc(j.id)}" ${saving ? "disabled" : ""}>${interested ? (j.jobKind === "seeking" ? "✓ Interested" : "✓ Interested · Apply") : "I’m interested"}</button>
    ${openVacancy(j) ? `<button class="btn sm ghost" data-share-vacancy="${esc(j.id)}">${vacancyText("Share in chat","चैट में साझा करें")}</button>` : ""}
    <button class="btn sm ghost" data-poster="${esc(j.id)}">Make poster</button>
    ${(j.postedBy === me?.id || isAdmin) ? `<button class="btn sm ghost" data-del="${esc(j.id)}">Delete</button>` : ""}</div></div>`;
  }).join("") : (jobsData.length
    ? `<div class="empty">No jobs match your filters.<div class="empty-actions"><button type="button" class="btn sm ghost" id="jClearFilters">Clear filters</button></div></div>`
    : `<div class="empty">No jobs posted yet.<br><small>Hiring? Post the first opening for packaging professionals.</small><div class="empty-actions"><button type="button" class="btn sm" id="jEmptyPost">+ Post a job</button></div></div>`);

  // Wire empty-state actions
  $("#jClearFilters")?.addEventListener("click", () => {
    if ($("#jSearch")) $("#jSearch").value = "";
    setJobFilter("all");
  });
  $("#jEmptyPost")?.addEventListener("click", () => $("#postJob")?.click());
}
$("#jSearch")?.addEventListener("input", renderJobs);
$("#jFilters")?.addEventListener("click", (e) => {
  const c = e.target.closest(".chip"); if (!c) return;
  setJobFilter(c.dataset.filter || "all");
});
$("#jobsInsightBtn")?.addEventListener("click", () => {
  const focus = $("#jobsInsight")?.dataset.focus || "recent";
  setJobFilter(focus);
});
function shareVacancy(job) {
  if (!openVacancy(job) || !me) return;
  const groupAllowed = !groupPostingMuted() && (isAdmin || !chatOnlyAdmins);
  const threads = dmThreads.filter(t => t.status === "accepted" && t.participants.includes(me.id));
  const groupOption = groupAllowed ? `<option value="">${vacancyText("Group chat","समूह चैट")}</option>` : "";
  const options = threads.map(t => {
    const peer = otherParticipant(t);
    return `<option value="${esc(t.id)}">${esc(membersMap.get(peer)?.name || displayPhone(peer))}</option>`;
  }).join("");
  if (!groupOption && !options) return toast(vacancyText("No chat available for sharing", "साझा करने के लिए कोई चैट उपलब्ध नहीं है"));
  sheet(`<h3>${esc(job.title)}</h3><label class="field">${vacancyText("Share in chat","चैट में साझा करें")}
    <select id="vacancyDestination">${groupOption}${options}</select></label>
    <div class="acts"><button id="vacancySend" class="btn amber">${vacancyText("Send opening","रिक्ति भेजें")}</button>
    <button id="vacancyCancel" class="btn ghost">${vacancyText("Cancel","रद्द करें")}</button></div>`);
  $("#vacancyCancel").onclick = closeSheet;
  $("#vacancySend").onclick = async event => {
    const button = event.currentTarget, threadId = $("#vacancyDestination").value;
    button.disabled = true;
    try {
      await writeChatMessage({messageType:"vacancy",jobId:job.id,text:"Job opening · Reopen updated PackLink / रिक्ति देखने के लिए PackLink फिर खोलें"},threadId);
      if (!button.isConnected) return;
      closeSheet(); goToPage("chat"); setChatMode(threadId ? "dm" : "group");
      if (threadId) openDmThread(threadId); else scrollDown();
    } catch { toast(vacancyText("Opening unavailable or sharing is restricted", "रिक्ति अनुपलब्ध है या साझा करने की अनुमति नहीं है")); }
    finally { button.disabled = false; }
  };
  $("#vacancyDestination").focus();
}

$("#jList").addEventListener("click", async (e) => {
  const share = e.target.closest("[data-share-vacancy]");
  if (share) return shareVacancy(jobsData.find(j => j.id === share.dataset.shareVacancy));
  const del = e.target.closest("[data-del]");
  if (del) return confirmSheet("Delete job?", "This removes the job for everyone.", "Delete", () => deleteDoc(doc(db, "jobs", del.dataset.del)).catch(() => toast("Not allowed")));
  const poster = e.target.closest("[data-poster]");
  if (poster) {
    const j = jobsData.find((x) => x.id === poster.dataset.poster);
    if (j) openJobPosterStudio(j);
    return;
  }
  const int = e.target.closest("[data-interest]");
  if (!int || !me) return;
  return handleJobInterest(int.dataset.interest, int, false);
});

async function handleJobInterest(id, int, fromChat) {
  if (!me) return;
  const candidate = me, pendingKey = jobInterestKey(candidate.id, id);
  if (savingJobInterests.has(pendingKey)) return;
  const run = ++jobApplicationRun;
  const isCurrent = () => me?.id === candidate.id && run === jobApplicationRun;
  savingJobInterests.add(pendingKey);
  int.disabled = true;
  try {
    const ref = doc(db, "jobs", id);
    const cached = !fromChat && !navigator.onLine && jobsData.find(job => job.id === id && openVacancy(job) && job.interested?.includes(candidate.id));
    const result = cached ? {job:cached} : await runTransaction(db, async transaction => {
      const snapshot = await transaction.get(ref);
      const job = snapshot.exists() && {...snapshot.data(), id};
      const seeking = !fromChat && job?.jobKind === "seeking";
      if (!seeking && !openVacancy(job)) return null;
      const already = Array.isArray(job.interested) && job.interested.includes(candidate.id);
      if (seeking || !already) transaction.update(ref, {
        interested: seeking && already ? arrayRemove(candidate.id) : arrayUnion(candidate.id)
      });
      return {job, seeking, removed:seeking && already};
    });
    if (!isCurrent()) return;
    if (!result) return toast(vacancyText("Opening unavailable","रिक्ति उपलब्ध नहीं है"));
    const {job, seeking, removed} = result;
    if (seeking) { toast(removed ? "Removed interest" : "Marked interested"); return; }
    if (fromChat) goToPage("jobs");
    const application = doc(db, "jobs", job.id, "applications", candidate.id);
    openJobApplication(job, candidate, {
      isCurrent,
      goToPage,
      openPractice: (apply) => openJobPractice(job, candidate, isCurrent, apply),
      openDraft: () => runTransaction(db, async (transaction) => {
        const opening = (await transaction.get(doc(db, "jobs", job.id))).data();
        if (!openVacancy(opening) || !opening.interested?.includes(candidate.id)) {
          throw new Error("Opening is no longer available");
        }
        const snapshot = await transaction.get(application);
        if (!snapshot.exists()) transaction.set(application, { draftOpenedAt: serverTimestamp() });
        return !!snapshot.data()?.sentAt;
      }),
      confirmSent: () => runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(application);
        if (!snapshot.exists()) throw new Error("Application draft is missing");
        if (!snapshot.data().sentAt) transaction.update(application, { sentAt: serverTimestamp() });
      })
    });
  } catch {
    if (isCurrent()) toast("Could not save your interest. Try again.");
  } finally {
    savingJobInterests.delete(pendingKey);
    if (me?.id === candidate.id) {
      const button = $(`#jList [data-interest="${CSS.escape(id)}"]`);
      if (button) button.disabled = false;
      for (const card of document.querySelectorAll(`packlink-vacancy[data-job="${CSS.escape(id)}"]`)) {
        card.querySelector("button").disabled = !card.available;
      }
    }
  }
}
$("#postJob").onclick = () => {
  sheet(`<h3>Post a job</h3>
   <p style="margin:0 0 12px;font-size:13px;color:var(--muted)">Hiring a person or seeking a role — both are allowed.</p>
   <div class="field"><label>Type *</label>
     <select id="jKind">
       <option value="hiring">Hiring (I need people)</option>
       <option value="seeking">Seeking (I want a job)</option>
     </select>
   </div>
   <div class="field"><label>Title *</label><input id="jT" maxlength="150" placeholder="e.g. Metallizer Operator / Shift Incharge"></div>
   <div class="field"><label>Company</label><input id="jC" value="${esc(me.company || "")}" placeholder="Company name"></div>
   <div class="field"><label>Plant / Location</label><input id="jL" placeholder="e.g. Nashik, Indore, Dadra"></div>
   <div class="field"><label>Experience</label><input id="jExp" maxlength="80" placeholder="e.g. 2–5 years / Freshers welcome"></div>
   <div class="field"><label>Salary / CTC (optional)</label><input id="jSal" maxlength="80" placeholder="e.g. 3.5–5 LPA or 25,000–35,000 / month"></div>
   <div class="field"><label>Minimum qualification</label><input id="jQual" maxlength="120" placeholder="e.g. ITI / Diploma / B.Tech"></div>
   <div class="field"><label>Skills / tags</label><input id="jSkills" maxlength="200" placeholder="e.g. boat change, vacuum recovery, wire alignment"></div>
   <p style="margin:-6px 0 10px;font-size:12px;color:var(--muted)">Comma-separated. Helps match trained operators.</p>
   <div class="field"><label>Details</label><textarea id="jD" rows="4" maxlength="2000" placeholder="Shift, machine type, additional benefits…"></textarea></div>
   <div class="field"><label>Contact number</label><input id="jN" type="tel" value="${esc(me.id)}"></div>
   <div id="jApplicationFields">
     <div class="field"><label for="jChannel">Application channel</label><select id="jChannel">
       <option value="">Use contact number</option>
       <option value="whatsapp">WhatsApp</option>
       <option value="email">Email</option>
       <option value="link">External application link</option>
     </select></div>
     <div class="field hide" id="jDestinationField">
       <label for="jDestination" id="jDestinationLabel">Application destination</label>
       <input id="jDestination" maxlength="2048">
     </div>
     <div class="field"><label for="jInstructions">Application instructions</label>
       <textarea id="jInstructions" rows="3" maxlength="2000"></textarea></div>
     <label class="check-row job-resume-required"><input type="checkbox" id="jResumeRequired"> Résumé required</label>
   </div>
   <label class="check-row" style="display:flex;align-items:flex-start;gap:10px;margin:10px 0 14px;cursor:pointer">
     <input type="checkbox" id="jUrgent" style="margin-top:3px">
     <span>Mark as urgent<br><small style="color:var(--muted);font-weight:400">e.g. urgently need trained metallizer operators</small></span>
   </label>
   <div class="acts"><button class="btn sm" id="jGo">Post</button><button class="btn sm ghost" id="jNo">Cancel</button></div>`);
  $("#jNo").onclick = closeSheet;
  $("#jKind").onchange = () => $("#jApplicationFields").classList.toggle("hide", $("#jKind").value === "seeking");
  $("#jChannel").onchange = () => {
    const channel = $("#jChannel").value;
    const input = $("#jDestination");
    $("#jDestinationField").classList.toggle("hide", !channel);
    $("#jDestinationLabel").textContent = { whatsapp: "WhatsApp number with country code", email: "Recruiter email", link: "HTTPS application link" }[channel] || "";
    input.type = { whatsapp: "tel", email: "email", link: "url" }[channel] || "text";
    input.value = "";
  };
  $("#jGo").onclick = async () => {
    const title = $("#jT").value.trim(); if (!title) return toast("Enter a title");
    const jobKind = ($("#jKind")?.value || "hiring") === "seeking" ? "seeking" : "hiring";
    const skillsRaw = ($("#jSkills")?.value || "").trim();
    const skills = skillsRaw ? skillsRaw.split(",").map((s) => s.trim()).filter(Boolean) : [];
    const channel = $("#jChannel").value;
    const destination = applicationDestination(channel, $("#jDestination").value);
    if (jobKind === "hiring" && channel && (!destination || destination.length > 2048)) {
      $("#jDestination").focus();
      return toast("Enter a valid application destination.");
    }
    const job = {
      title, jobKind, skills,
      company: $("#jC").value.trim(),
      location: $("#jL").value.trim(),
      experience: $("#jExp").value.trim(),
      salary: $("#jSal").value.trim(),
      minQualification: $("#jQual").value.trim(),
      description: $("#jD").value.trim(),
      contact: $("#jN").value.trim(),
      urgent: $("#jUrgent").checked
    };
    if (jobKind === "hiring") {
      job.application = {
        channel, destination,
        instructions: $("#jInstructions").value.trim(),
        resumeRequired: $("#jResumeRequired").checked
      };
    }
    const button = $("#jGo");
    button.disabled = true;
    try {
      const ref = await addDoc(collection(db, "jobs"), {
        ...job,
        postedBy: me.id,
        postedByName: me.name || me.id,
        createdAt: serverTimestamp(),
        interested: []
      });
      closeSheet();
      toast(jobKind === "seeking" ? "Seeking post published" : "Job posted");
      setTimeout(() => {
        confirmSheet("Create a job poster?", "Make a high-quality banner with 4 templates. Optional company logo upload.", "Make poster", () => openJobPosterStudio({ ...job, id: ref.id }));
      }, 400);
    } catch { toast("Could not post job"); }
    finally { button.disabled = false; }
  };
};

/* ---------- Job poster studio (4 templates + logo + PackLink branding) ---------- */
const POSTER_TEMPLATES = [
  { id: 1, name: "Classic Green", bg: ["#0b3d2e", "#1a6b4a"], accent: "#f0c14b", text: "#ffffff" },
  { id: 2, name: "Bold Navy", bg: ["#0f172a", "#1e3a5f"], accent: "#38bdf8", text: "#f8fafc" },
  { id: 3, name: "Warm Amber", bg: ["#7c2d12", "#c2410c"], accent: "#fde68a", text: "#fff7ed" },
  { id: 4, name: "Clean Slate", bg: ["#f8fafc", "#e2e8f0"], accent: "#0f766e", text: "#0f172a" }
];

function openJobPosterStudio(job) {
  let selected = 1;
  let logoImg = null;
  sheet(`<h3>Job poster</h3>
    <p style="margin:0 0 12px;font-size:13px;color:var(--muted)">Choose a template, optionally upload company logo, then download a high-quality banner.</p>
    <div class="poster-templates" id="posterTpls">
      ${POSTER_TEMPLATES.map((t) => `
        <button type="button" class="poster-tpl ${t.id === 1 ? "on" : ""}" data-tpl="${t.id}" style="background:linear-gradient(135deg,${t.bg[0]},${t.bg[1]});color:${t.text}">
          <span class="poster-tpl-name">${esc(t.name)}</span>
          <span class="poster-tpl-sample" style="border-color:${t.accent}">WE ARE HIRING</span>
        </button>`).join("")}
    </div>
    <div class="field" style="margin-top:12px">
      <label>Company logo (optional)</label>
      <input type="file" id="posterLogoIn" accept="image/*">
      <p style="margin:6px 0 0;font-size:12px;color:var(--muted)">Upload after selecting template. PNG or JPG works best.</p>
    </div>
    <div id="posterPreviewWrap" style="margin:12px 0;text-align:center">
      <canvas id="posterCanvas" style="max-width:100%;border-radius:10px;box-shadow:0 4px 20px #0003"></canvas>
    </div>
    <div class="acts" style="flex-wrap:wrap">
      <button class="btn sm" id="posterDl">Download poster</button>
      <button class="btn sm amber" id="posterShare">Share</button>
      <button class="btn sm ghost" onclick="document.getElementById('scrim').classList.remove('on')">Close</button>
    </div>`);

  const canvas = $("#posterCanvas");
  const brandLogo = new Image();
  brandLogo.crossOrigin = "anonymous";
  brandLogo.src = "/Assets/logo.png";

  async function redraw() {
    const tpl = POSTER_TEMPLATES.find((t) => t.id === selected) || POSTER_TEMPLATES[0];
    await drawJobPoster(canvas, job, tpl, logoImg, brandLogo);
  }

  $("#posterTpls")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-tpl]");
    if (!b) return;
    selected = Number(b.dataset.tpl);
    $$("#posterTpls .poster-tpl").forEach((x) => x.classList.toggle("on", Number(x.dataset.tpl) === selected));
    redraw();
  });

  $("#posterLogoIn")?.addEventListener("change", async (ev) => {
    const f = ev.target.files?.[0];
    if (!f) return;
    try {
      const url = URL.createObjectURL(f);
      const img = new Image();
      img.onload = () => { logoImg = img; redraw(); };
      img.onerror = () => toast("Could not load logo");
      img.src = url;
      // Optional: also store on Storage for reuse
      try {
        const blob = await shrink(f, 512, 0.9);
        const r = sref(storage, `job-logos/${me.id}/${Date.now()}.jpg`);
        await uploadBytes(r, blob, { contentType: "image/jpeg" });
      } catch (_) {}
    } catch {
      toast("Logo upload failed");
    }
  });

  $("#posterDl")?.addEventListener("click", () => {
    try {
      const a = document.createElement("a");
      a.download = `PackLink-Job-${(job.title || "poster").replace(/[^\w\-]+/g, "_").slice(0, 40)}.png`;
      a.href = canvas.toDataURL("image/png");
      a.click();
      toast("Poster downloaded");
    } catch {
      toast("Download failed");
    }
  });

  $("#posterShare")?.addEventListener("click", async () => {
    try {
      const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
      if (!blob) return toast("Could not create image");
      const file = new File([blob], "packlink-job-poster.png", { type: "image/png" });
      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: job.title || "Job opening", text: `${job.title} at ${job.company || ""}` });
      } else {
        const a = document.createElement("a");
        a.download = "packlink-job-poster.png";
        a.href = URL.createObjectURL(blob);
        a.click();
        toast("Saved image — share from gallery");
      }
    } catch (err) {
      if (err?.name !== "AbortError") toast("Share not available — use Download");
    }
  });

  // Initial draw after logo attempt
  if (brandLogo.complete) redraw();
  else brandLogo.onload = () => redraw();
  setTimeout(redraw, 80);
}

/** Draw wrapped text; returns y just below the last line (baseline + spacing) */
function wrapText(ctx, text, x, y, maxWidth, lineHeight, maxLines = 6) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  if (!words.length) return y;
  let line = "";
  let lines = 0;
  for (let n = 0; n < words.length; n++) {
    const test = line ? line + " " + words[n] : words[n];
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, y);
      line = words[n];
      y += lineHeight;
      lines++;
      if (lines >= maxLines - 1) {
        let rest = words.slice(n).join(" ");
        while (ctx.measureText(rest + "…").width > maxWidth && rest.length > 3) rest = rest.slice(0, -1);
        ctx.fillText(rest + (n < words.length - 1 ? "…" : ""), x, y);
        return y + lineHeight;
      }
    } else line = test;
  }
  if (line) {
    ctx.fillText(line, x, y);
    y += lineHeight;
  }
  return y;
}

/** Measure wrapped text height without drawing */
function measureWrap(ctx, text, maxWidth, lineHeight, maxLines = 6) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  if (!words.length) return 0;
  let line = "", lines = 1;
  for (let n = 0; n < words.length; n++) {
    const test = line ? line + " " + words[n] : words[n];
    if (ctx.measureText(test).width > maxWidth && line) {
      line = words[n];
      lines++;
      if (lines >= maxLines) break;
    } else line = test;
  }
  return lines * lineHeight;
}

/* Canvas icons for job posters — emoji + soft badge (aligned, attractive) */
const POSTER_EMOJI = {
  briefcase: "💼",
  pin: "📍",
  clock: "⏱️",
  grad: "🎓",
  building: "🏢",
  spark: "✨",
  phone: "📞",
  doc: "📋"
};

function drawEmojiBadge(ctx, emoji, x, y, size, bg) {
  // Soft rounded square badge with centered emoji
  const r = size * 0.55;
  ctx.save();
  ctx.fillStyle = bg;
  roundRect(ctx, x - r, y - r, r * 2, r * 2, size * 0.28);
  ctx.fill();
  ctx.font = `${Math.round(size * 0.95)}px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(emoji, x, y + size * 0.04);
  ctx.restore();
}

async function drawJobPoster(canvas, job, tpl, logoImg, brandLogo) {
  const W = 1080;
  const outerPad = 36;
  const footH = 60;
  const cardPad = 32;
  const contentW = W - outerPad * 2 - cardPad * 2;
  const isLight = tpl.id === 4;
  const skillList = Array.isArray(job.skills)
    ? job.skills
    : (job.skills ? String(job.skills).split(",").map((s) => s.trim()).filter(Boolean) : []);
  const title = job.title || "Job Opening";
  const badge = job.urgent ? "URGENT HIRING" : "WE ARE HIRING";

  const m = document.createElement("canvas").getContext("2d");
  const rowH = 76;
  let bodyH = 0;

  let logoH = 0, logoW = 0;
  if (logoImg && (logoImg.naturalWidth || logoImg.width)) {
    const maxLogo = 72;
    const iw = logoImg.naturalWidth || logoImg.width;
    const ih = logoImg.naturalHeight || logoImg.height;
    const scale = Math.min(maxLogo / iw, maxLogo / ih, 1);
    logoW = iw * scale;
    logoH = ih * scale;
    bodyH += logoH + 14;
  }

  const badgeH = 38;
  bodyH += badgeH + 16;
  m.font = "bold 42px system-ui,sans-serif";
  bodyH += measureWrap(m, title, contentW, 48, 2) + 6;
  if (job.company) bodyH += 30;
  bodyH += 18;

  const infoItems = [];
  if (job.location) infoItems.push({ icon: "pin", label: "Location", value: job.location });
  if (job.experience) infoItems.push({ icon: "clock", label: "Experience", value: job.experience });
  if (job.minQualification) infoItems.push({ icon: "grad", label: "Qualification", value: job.minQualification });
  if (job.company) infoItems.push({ icon: "building", label: "Company", value: job.company });

  const infoRows = Math.ceil(infoItems.length / 2) || 0;
  bodyH += infoRows * (rowH + 14);

  if (skillList.length) bodyH += 36 + 42;
  if (job.description) {
    m.font = "400 22px system-ui,sans-serif";
    bodyH += 30 + measureWrap(m, job.description, contentW, 28, 3) + 10;
  }
  if (job.contact) bodyH += 58;

  const cardInnerTop = 28;
  const cardInnerBottom = 26;
  const cardH = cardInnerTop + bodyH + cardInnerBottom;
  const H = Math.min(1300, Math.max(560, outerPad + cardH + 12 + footH + 10));

  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  const cx = W / 2;
  const badgeBg = isLight ? "rgba(15,118,110,0.14)" : "rgba(255,255,255,0.14)";
  const muted = isLight ? "rgba(15,23,42,0.55)" : "rgba(255,255,255,0.55)";
  const cardFill = isLight ? "rgba(255,255,255,0.96)" : "rgba(0,0,0,0.22)";
  const chipBg = isLight ? "rgba(15,118,110,0.12)" : "rgba(255,255,255,0.12)";
  const cellBg = isLight ? "rgba(15,23,42,0.05)" : "rgba(255,255,255,0.07)";
  const onAccent = tpl.id === 3 ? "#7c2d12" : "#0b1410";

  // Background
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, tpl.bg[0]);
  g.addColorStop(1, tpl.bg[1]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  ctx.globalAlpha = isLight ? 0.2 : 0.1;
  ctx.fillStyle = tpl.accent;
  ctx.beginPath();
  ctx.arc(W * 0.92, 10, 130, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(30, H - 30, 150, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;

  const cardX = outerPad, cardY = outerPad, cardW = W - outerPad * 2;
  ctx.fillStyle = cardFill;
  roundRect(ctx, cardX, cardY, cardW, cardH, 22);
  ctx.fill();

  let y = cardY + cardInnerTop;
  const left = cardX + cardPad;

  if (logoH > 0) {
    ctx.drawImage(logoImg, cx - logoW / 2, y, logoW, logoH);
    y += logoH + 14;
  }

  // Hiring badge
  ctx.font = "bold 20px system-ui,sans-serif";
  const bw = ctx.measureText(badge).width + 64;
  ctx.fillStyle = tpl.accent;
  roundRect(ctx, cx - bw / 2, y, bw, badgeH, 19);
  ctx.fill();
  ctx.font = `20px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(POSTER_EMOJI.briefcase, cx - bw / 2 + 26, y + badgeH / 2 + 1);
  ctx.font = "bold 20px system-ui,sans-serif";
  ctx.fillStyle = onAccent;
  ctx.fillText(badge, cx + 12, y + badgeH / 2);
  ctx.textBaseline = "alphabetic";
  y = y + badgeH + 16 + 34;

  // Title
  ctx.fillStyle = tpl.text;
  ctx.font = "bold 42px system-ui,sans-serif";
  ctx.textAlign = "center";
  y = wrapText(ctx, title, cx, y, contentW, 48, 2) + 2;

  if (job.company) {
    ctx.font = "600 24px system-ui,sans-serif";
    ctx.fillStyle = tpl.accent;
    ctx.fillText(job.company, cx, y);
    y += 28;
  }
  y += 10;

  // Info grid — emoji badge + vertically centered text
  const gap = 14;
  const colW = (contentW - gap) / 2;
  infoItems.forEach((item, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const ix = left + col * (colW + gap);
    const iy = y + row * (rowH + gap);
    ctx.fillStyle = cellBg;
    roundRect(ctx, ix, iy, colW, rowH, 16);
    ctx.fill();

    const badgeCx = ix + 38;
    const badgeCy = iy + rowH / 2;
    drawEmojiBadge(ctx, POSTER_EMOJI[item.icon] || "•", badgeCx, badgeCy, 36, badgeBg);

    const textX = ix + 72;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = "600 15px system-ui,sans-serif";
    ctx.fillStyle = muted;
    ctx.fillText(item.label, textX, iy + rowH / 2 - 12);
    ctx.font = "700 22px system-ui,sans-serif";
    ctx.fillStyle = tpl.text;
    let val = String(item.value);
    while (ctx.measureText(val).width > colW - 88 && val.length > 4) val = val.slice(0, -1);
    if (val !== String(item.value)) val = val.slice(0, -1) + "…";
    ctx.fillText(val, textX, iy + rowH / 2 + 12);
    ctx.textBaseline = "alphabetic";
  });
  if (infoItems.length) y += infoRows * (rowH + gap) + 6;

  // Skills row — emoji + label on one line, chips below
  if (skillList.length) {
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = `22px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif`;
    ctx.fillText(POSTER_EMOJI.spark, left + 12, y + 14);
    ctx.font = "700 20px system-ui,sans-serif";
    ctx.fillStyle = tpl.text;
    ctx.fillText("Skills", left + 40, y + 14);
    ctx.textBaseline = "alphabetic";
    y += 34;

    let cxChip = left;
    const chipY = y;
    const chipH = 36;
    ctx.font = "600 18px system-ui,sans-serif";
    for (const sk of skillList.slice(0, 8)) {
      const tw = ctx.measureText(sk).width + 28;
      if (cxChip + tw > left + contentW) break;
      ctx.fillStyle = chipBg;
      roundRect(ctx, cxChip, chipY, tw, chipH, 18);
      ctx.fill();
      // subtle accent border
      ctx.strokeStyle = isLight ? "rgba(15,118,110,0.2)" : "rgba(255,255,255,0.15)";
      ctx.lineWidth = 1.5;
      roundRect(ctx, cxChip, chipY, tw, chipH, 18);
      ctx.stroke();
      ctx.fillStyle = tpl.text;
      ctx.textBaseline = "middle";
      ctx.fillText(sk, cxChip + 14, chipY + chipH / 2);
      ctx.textBaseline = "alphabetic";
      cxChip += tw + 10;
    }
    y += chipH + 18;
  }

  if (job.description) {
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = `20px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif`;
    ctx.fillText(POSTER_EMOJI.doc, left + 12, y + 12);
    ctx.font = "700 18px system-ui,sans-serif";
    ctx.fillStyle = tpl.text;
    ctx.fillText("About the role", left + 40, y + 12);
    ctx.textBaseline = "alphabetic";
    y += 34;
    ctx.font = "400 22px system-ui,sans-serif";
    ctx.fillStyle = tpl.text;
    y = wrapText(ctx, job.description, left, y, contentW, 28, 3) + 10;
  }

  // Contact CTA
  if (job.contact) {
    const ctaH = 52;
    const ctaW = Math.min(contentW, 440);
    const ctaX = cx - ctaW / 2;
    ctx.fillStyle = tpl.accent;
    roundRect(ctx, ctaX, y, ctaW, ctaH, 26);
    ctx.fill();
    ctx.font = `24px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(POSTER_EMOJI.phone, ctaX + 40, y + ctaH / 2 + 1);
    ctx.font = "bold 22px system-ui,sans-serif";
    ctx.fillStyle = onAccent;
    ctx.fillText(String(job.contact), cx + 14, y + ctaH / 2);
    ctx.textBaseline = "alphabetic";
  }

  // Footer
  const footY = H - footH;
  ctx.fillStyle = isLight ? "rgba(15,23,42,0.07)" : "rgba(0,0,0,0.28)";
  ctx.fillRect(0, footY, W, footH);
  ctx.font = "500 17px system-ui,sans-serif";
  ctx.fillStyle = isLight ? "#334155" : "rgba(255,255,255,0.9)";
  ctx.textBaseline = "middle";
  if (brandLogo && brandLogo.complete && brandLogo.naturalWidth) {
    const bh = 24;
    const blw = (brandLogo.naturalWidth / brandLogo.naturalHeight) * bh;
    const label = "Made by PackLink by VKS Tech";
    const tw = ctx.measureText(label).width;
    const block = blw + 8 + tw;
    const sx = cx - block / 2;
    ctx.drawImage(brandLogo, sx, footY + (footH - bh) / 2, blw, bh);
    ctx.textAlign = "left";
    ctx.fillText(label, sx + blw + 8, footY + footH / 2);
  } else {
    ctx.textAlign = "center";
    ctx.fillText("Made by PackLink by VKS Tech", cx, footY + footH / 2);
  }
  ctx.textBaseline = "alphabetic";
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/* ==================== PROFILE ==================== */
async function renderProfile() {
  if (!me) return;
  $("#who").textContent = me.name || "";
  const av = $("#pAv");
  if (av) {
    av.style.cssText = avStyle(me);
    av.textContent = me.photoURL ? "" : initial(me.name || me.id);
  }
  $("#pName").textContent = me.name || me.id;
  $("#pMeta").textContent = [me.company, me.designation, me.department].filter(Boolean).join(" · ");
  $("#pMobile").textContent = me.id + (isAdmin ? " · Admin" : "");

  // Current role (read-only display)
  if ($("#pCurDes")) $("#pCurDes").textContent = me.designation || "—";
  if ($("#pCurCo")) $("#pCurCo").textContent = me.company || "—";
  if ($("#pCurPlant")) $("#pCurPlant").textContent = me.plant || "—";
  const profileId = me.id;
  let privCtc = "";
  try {
    const p = await getDoc(doc(db, "memberPrivate", me.id));
    if (p.exists() && p.data().ctc) privCtc = p.data().ctc;
  } catch {}
  if (me?.id !== profileId) return;
  if ($("#pCurCtc")) $("#pCurCtc").textContent = privCtc || "—";

  // Editable fields
  if (document.activeElement !== $("#eName")) $("#eName").value = me.name || "";
  if (document.activeElement !== $("#eAbout")) $("#eAbout").value = me.about || "";
  if ($("#eCompany") && document.activeElement !== $("#eCompany")) $("#eCompany").value = me.company || "";
  if ($("#ePlant") && document.activeElement !== $("#ePlant")) $("#ePlant").value = me.plant || "";
  if ($("#eDes") && document.activeElement !== $("#eDes")) $("#eDes").value = me.designation || "";
  if ($("#eDept") && document.activeElement !== $("#eDept")) $("#eDept").value = me.department || "";
  if ($("#eStartYear") && document.activeElement !== $("#eStartYear")) $("#eStartYear").value = me.startYear ?? "";
  if ($("#eDob") && document.activeElement !== $("#eDob")) $("#eDob").value = me.dob || "";
  if ($("#eTargetDes") && document.activeElement !== $("#eTargetDes")) $("#eTargetDes").value = me.targetDesignation || "";
  if ($("#eTargetCtc") && document.activeElement !== $("#eTargetCtc")) $("#eTargetCtc").value = me.targetCtc || "";
  if ($("#eCurCtc") && document.activeElement !== $("#eCurCtc")) $("#eCurCtc").value = privCtc || "";
  if ($("#eOpenToWork")) $("#eOpenToWork").checked = !!me.openToWork;
  if ($("#eIsHiring")) $("#eIsHiring").checked = !!me.isHiring;
  if ($("#eOpenToMobility")) $("#eOpenToMobility").checked = !!me.openToMobility;

  // Show plant in header meta when available
  $("#pMeta").textContent = [me.company, me.plant, me.designation, me.department].filter(Boolean).join(" · ");

  const missing = [];
  if (!me.photoURL) missing.push("photo");
  if (!me.about) missing.push("about");
  if (!me.company) missing.push("company");
  if (me.company && !me.plant) missing.push("plant / city");
  const incomplete = missing.length > 0 && (!me.photoURL || !me.about || !me.company);
  const softNudge = !incomplete && me.company && !me.plant;
  const banner = $("#completeBanner");
  if (banner) {
    if (incomplete) {
      banner.textContent = "Add " + missing.filter((x) => x !== "plant / city").slice(0, 2).join(" & ") + " so members can find you easily.";
      banner.classList.remove("hide");
    } else if (softNudge) {
      banner.textContent = "Add your plant / city so colleagues in the same location can find you.";
      banner.classList.remove("hide");
    } else {
      banner.classList.add("hide");
    }
  }
  $("#profileBanner")?.classList.toggle("hide", !incomplete);
  refreshNotifBtn();
}
$("#saveProfile").onclick = async () => {
  const name = $("#eName").value.trim(); if (!name) return toast("Name cannot be empty");
  const data = {
    name,
    about: $("#eAbout").value.trim(),
    company: ($("#eCompany")?.value || "").trim(),
    plant: ($("#ePlant")?.value || "").trim(),
    designation: ($("#eDes")?.value || "").trim(),
    department: ($("#eDept")?.value || "").trim(),
    startYear: ($("#eStartYear")?.value || "").trim() === "" ? null : Number($("#eStartYear").value),
    dob: ($("#eDob")?.value || "").trim(),
    targetDesignation: ($("#eTargetDes")?.value || "").trim(),
    targetCtc: ($("#eTargetCtc")?.value || "").trim(),
    openToWork: !!$("#eOpenToWork")?.checked,
    isHiring: !!$("#eIsHiring")?.checked,
    openToMobility: !!$("#eOpenToMobility")?.checked
  };
  const curCtc = ($("#eCurCtc")?.value || "").trim();
  try {
    await updateDoc(doc(db, "members", me.id), data);
    // Save current CTC privately (owner can write only this field)
    if (curCtc) {
      await setDoc(doc(db, "memberPrivate", me.id), { ctc: curCtc }, { merge: true });
    } else {
      // clear if emptied
      try {
        const p = await getDoc(doc(db, "memberPrivate", me.id));
        if (p.exists() && p.data().ctc) {
          await setDoc(doc(db, "memberPrivate", me.id), { ctc: "" }, { merge: true });
        }
      } catch {}
    }
    Object.assign(me, data);
    renderProfile();
    toast("Profile saved");
  } catch (e) {
    console.error(e);
    toast("Could not save");
  }
};
$("#avIn").addEventListener("change", async (e) => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  if (!me) return toast("Not signed in");
  const av = $("#pAv");
  // Instant local preview
  let localUrl = "";
  try {
    localUrl = URL.createObjectURL(f);
    if (av) {
      av.style.cssText = `background-image:url('${cssUrl(localUrl)}');background-size:cover;background-position:center;background-color:${colorOf(me.id)}`;
      av.textContent = "";
    }
  } catch (_) {}
  try {
    toast("Uploading photo…");
    let blob;
    try {
      blob = await shrink(f, 512, 0.85);
    } catch (shrinkErr) {
      console.warn("shrink failed, using original", shrinkErr);
      blob = f;
    }
    const r = sref(storage, `profiles/${me.id}/avatar.jpg`);
    await uploadBytes(r, blob, { contentType: "image/jpeg" });
    const url = await getDownloadURL(r);
    await updateDoc(doc(db, "members", me.id), { photoURL: url });
    me.photoURL = url;
    if (localUrl) try { URL.revokeObjectURL(localUrl); } catch (_) {}
    renderProfile();
    toast("Photo updated");
  } catch (err) {
    console.error("profile photo upload", err);
    if (localUrl) try { URL.revokeObjectURL(localUrl); } catch (_) {}
    renderProfile(); // restore previous
    const msg = String(err?.message || err || "");
    const code = err?.code || "";
    if (code === "storage/unauthorized" || /permission|unauthorized/i.test(msg)) {
      toast("Upload blocked — check Storage rules for profiles/");
    } else if (/decode|compress|image/i.test(msg)) {
      toast("Could not read that image — try a JPG or PNG");
    } else {
      toast("Photo upload failed");
    }
  }
});
