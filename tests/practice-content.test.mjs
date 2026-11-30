import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fetchPracticeSet, loadRoleSet, roleKey, validatePracticeSet } from "../js/practice-content.js";

const sample = JSON.parse(await readFile(new URL("../practice/metallizer-operator.json", import.meta.url), "utf8"));

test("versioned sets enforce bilingual prompts, stable unique IDs and safe optional audio", () => {
  assert.equal(validatePracticeSet(sample).questions.length, 3);
  for (const mutate of [
    (set) => { set.schemaVersion = 2; },
    (set) => { set.revision = 0; },
    (set) => { set.questions[0].prompt.hi = ""; },
    (set) => { set.questions[1].id = set.questions[0].id; },
    (set) => { set.questions[0].audio = { en: "javascript:alert(1)" }; },
    (set) => { set.questions[0].audio = { hi: "https://someone:secret@example.invalid/question.mp3" }; }
  ]) {
    const invalid = structuredClone(sample);
    mutate(invalid);
    assert.equal(validatePracticeSet(invalid), null);
  }
  assert.equal(roleKey({ title: "Senior Metalliser Operator" }), "metallizer-operator");
  assert.equal(roleKey({ practiceRole: "../unsafe" }), "packaging-operator");
  assert.equal(roleKey({ practiceRole: "plant-supervisor" }), "plant-supervisor");
});

test("configured role endpoint fetches text only and falls back to validated cached JSON", async (t) => {
  const url = "https://roles.example.invalid/content/roles/metallizer-operator.json";
  const originalCache = Object.getOwnPropertyDescriptor(globalThis, "caches");
  const responses = new Map();
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { open: async () => ({
    match: async (key) => responses.get(key)?.clone(),
    put: async (key, value) => responses.set(key, value),
    delete: async (key) => responses.delete(key)
  }) } });
  t.after(() => {
    if (originalCache) Object.defineProperty(globalThis, "caches", originalCache);
    else delete globalThis.caches;
  });

  let offline = false;
  const content = structuredClone(sample);
  content.questions[0].audio = { en: "https://audio.example.invalid/lazy.mp3" };
  const request = t.mock.method(globalThis, "fetch", async (destination, options) => {
    assert.equal(destination, url);
    assert.equal(options.credentials, "omit");
    if (offline) throw new TypeError("offline");
    return new Response(JSON.stringify(content));
  });
  assert.deepEqual(await loadRoleSet("metallizer-operator", "https://roles.example.invalid/content"), content);
  assert.equal(request.mock.callCount(), 1);
  offline = true;
  assert.deepEqual(await fetchPracticeSet(url), content);
  assert.equal(request.mock.callCount(), 2);
});
