import { loadSample } from "./practice-content.js";
import { showInterviewPractice } from "./interview-practice.js";

const root = document.querySelector("#practiceDemo");
const set = await loadSample();
if (set?.questions.length === 3) {
  const dispose = showInterviewPractice(root, { set, kind: "demo" });
  window.addEventListener("pagehide", dispose, { once: true });
  window.addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });
} else {
  root.textContent = "Practice questions are unavailable. Reopen the demo when connected.";
}
navigator.serviceWorker?.register("/sw.js?v=5").catch(() => {});
