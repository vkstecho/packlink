const idPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const validId = (value) => typeof value === "string" && value.length <= 60 && idPattern.test(value);
const bilingual = (value, limit) => value && ["en", "hi"].every((lang) =>
  typeof value[lang] === "string" && value[lang].trim() && value[lang].length <= limit);

export function httpsUrl(value) {
  if (typeof value !== "string" || !value.startsWith("https://") || value.length > 2048) return "";
  try {
    const url = new URL(value);
    return url.username || url.password ? "" : url.href;
  } catch {
    return "";
  }
}

export function validatePracticeSet(set) {
  if (!set || set.schemaVersion !== 1 || !validId(set.id)
    || !Number.isSafeInteger(set.revision) || set.revision < 1 || set.revision > 999999
    || !bilingual(set.title, 160) || !Array.isArray(set.questions) || !set.questions.length || set.questions.length > 30) {
    return null;
  }
  const ids = new Set();
  for (const question of set.questions) {
    if (!question || !validId(question.id) || ids.has(question.id)
      || !bilingual(question.prompt, 1000) || !bilingual(question.skill, 160)
      || !Array.isArray(question.checklist) || !question.checklist.length || question.checklist.length > 8
      || !question.checklist.every((item) => bilingual(item, 300))
      || (question.training != null && !bilingual(question.training, 1500))
      || (question.audio != null && (!question.audio || typeof question.audio !== "object"
        || !Object.keys(question.audio).length
        || !Object.entries(question.audio).every(([lang, url]) => ["en", "hi"].includes(lang) && httpsUrl(url))))) {
      return null;
    }
    ids.add(question.id);
  }
  return set;
}

export function roleKey(job) {
  if (validId(job.practiceRole)) return job.practiceRole;
  return /metalli[sz]er/i.test(job.title || "") ? "metallizer-operator" : "packaging-operator";
}

export async function fetchPracticeSet(url) {
  const cache = await globalThis.caches?.open("packlink-practice-text-v1").catch(() => null);
  async function parse(response) {
    if (!response?.ok) return null;
    const limit = 128_000;
    if (Number(response.headers.get("content-length")) > limit) return null;
    const reader = response.body?.getReader();
    if (!reader) return null;
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    try { return validatePracticeSet(JSON.parse(text + decoder.decode())); }
    catch { return null; }
  }
  try {
    const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(4500) });
    if (response.status === 404 || response.status === 410) {
      await cache?.delete(url).catch(() => {});
      return null;
    }
    const set = await parse(response);
    if (set) {
      await cache?.put(url, new Response(JSON.stringify(set), {
        headers: { "content-type": "application/json" }
      })).catch(() => {});
      return set;
    }
  } catch { /* The validated text cache can serve a disconnected device. */ }
  return parse(await cache?.match(url).catch(() => null)).catch(() => null);
}

export const loadSample = (role = "metallizer-operator") =>
  fetchPracticeSet(role === "metallizer-operator" ? "/practice/metallizer-operator.json" : "/practice/packaging-operator.json");

export async function loadRoleSet(role, baseUrl) {
  const base = httpsUrl(baseUrl);
  if (base) {
    const url = new URL(base);
    url.search = "";
    url.hash = "";
    url.pathname = url.pathname.replace(/\/?$/, "/") + "roles/" + encodeURIComponent(role) + ".json";
    const remote = await fetchPracticeSet(url.href);
    if (remote?.id === role) return remote;
  }
  return loadSample(role);
}
