import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, Timestamp, updateDoc, where } from "firebase/firestore";

const projectId = "demo-packlink";
const sourceRoot = process.env.PACKLINK_SOURCE_ROOT || fileURLToPath(new URL("../", import.meta.url));
const firestorePort = Number(process.env.PACKLINK_TEST_FIRESTORE_PORT || 8080);
const manualPreview = process.env.PACKLINK_MANUAL_PREVIEW === "1";
const phone = "+15550001011";
const recruiter = "+15550001012";
const testOrigin = process.env.PACKLINK_TEST_ORIGIN || "http://127.0.0.1:5000";
const authOrigin = process.env.PACKLINK_TEST_AUTH_ORIGIN || "http://127.0.0.1:9099";
let env, browser, page, db;
let legacyReader = false, legacyRevision = "aa5a9e6f2984f6941cd3d8df46ae6519a2eaf576";
const legacySource = file => execFileSync("git", ["show",legacyRevision+":"+file], {cwd:sourceRoot, encoding:"utf8"});
const errors = [];
const legacyContactRequests = [];

before(async () => {
  const backendRef = process.env.PACKLINK_BACKEND_REF;
  const policy = file => backendRef ? {
    rules: execFileSync("git", ["show", backendRef + ":" + file], {cwd: sourceRoot, encoding: "utf8"})
      .replace(/'\+\d{10,15}'/g, "'+15550001999'")
  } : {};
  env = await initializeTestEnvironment({projectId,
    firestore: {host: "127.0.0.1", port: firestorePort, ...policy("firestore.rules")},
    storage: {host: "127.0.0.1", port: 9199, ...policy("storage.rules")}
  });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const admin = context.firestore();
    const base = { postedBy: recruiter, company: "Example Film", createdAt: Timestamp.now() };
    await Promise.all([
      setDoc(doc(admin,"messages","legacy-photo"),{senderPhone:phone,createdAt:Timestamp.now(),deleted:false,reactions:{},text:"Fixture photo",imageURL:testOrigin+"/Assets/icon-96.png"}),
      setDoc(doc(admin, "members", phone), { active: true, role: "member", name: "Test Candidate", designation: "Operator", company: "Example Film" }),
      setDoc(doc(admin, "jobs", "flow-legacy"), { ...base, title: "Legacy Metallizer Operator", minQualification: "ITI", experience: "3 years", skills: "Vacuum recovery, roll change", contact: recruiter, interested: [recruiter] }),
      setDoc(doc(admin, "jobs", "flow-no-contact"), { ...base, title: "No contact fixture", jobKind: "hiring" }),
      setDoc(doc(admin, "jobs", "flow-wa"), { ...base, title: "WhatsApp fixture", jobKind: "hiring", application: { channel: "whatsapp", destination: recruiter, instructions: "Mention the shift", resumeRequired: false } }),
      setDoc(doc(admin, "jobs", "flow-opening"), { ...base, title: "Opening practice fixture", jobKind: "hiring", interested: [recruiter, phone] }),
      setDoc(doc(admin, "jobs", "flow-opening", "practiceContent", "questions"), {
        schemaVersion: 1, revision: 2, id: "opening-fixture",
        title: { en: "Opening set fixture", hi: "विशिष्ट नौकरी के सवाल" },
        questions: [{
          id: "opening-question", skill: { en: "Shift handover", hi: "शिफ्ट हैंडओवर" },
          prompt: { en: "How would you brief this shift team?", hi: "इस शिफ्ट टीम को कैसे जानकारी देंगे?" },
          training: { en: "Practise a short handover.", hi: "संक्षिप्त हैंडओवर का अभ्यास करें।" },
          audio: { en: "https://audio.example.invalid/opening.mp3" },
          checklist: [{ en: "Name the next action.", hi: "अगली कार्रवाई बताइए।" }]
        }]
      }),
      setDoc(doc(admin, "jobs", "flow-seeking"), { ...base, title: "Seeking fixture", jobKind: "seeking" }),
    ]);
  });
  db = env.authenticatedContext(phone, { phone_number: phone }).firestore();
  browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: !manualPreview, args: ["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
  const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: true });
  const localOrigins = new Set([testOrigin, authOrigin, "http://127.0.0.1:9199", `http://127.0.0.1:${firestorePort}`]);
  await context.route("**/*", (route) => localOrigins.has(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
  await context.route("https://www.gstatic.com/firebasejs/10.12.2/*", async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop();
    await route.fulfill({ path: resolve(createRequire(import.meta.url).resolve("firebase/package.json"),"..",name), contentType: "application/javascript",
      headers: { "access-control-allow-origin": "*" } });
  });
  await context.route(/\/js\/config\.js$/, async route => route.fulfill({
    body:(await readFile(resolve(sourceRoot,"js/config.js"),"utf8")).replace(/(export const SUPER_ADMIN = )"[^"]+"/,'$1"+15550001999"'), contentType:"text/javascript"
  }));
  await context.route("https://cdn.sheetjs.com/**", (route) => route.abort());
  await context.route(/\/js\/app\.js\?v=/, async (route) => {
    const app = (legacyReader ? legacySource("js/app.js") : await readFile(resolve(sourceRoot, "js/app.js"), "utf8"))
      .replace("getAuth, onAuthStateChanged", "getAuth, connectAuthEmulator, onAuthStateChanged")
      .replace("import { initializeFirestore,", "import { connectFirestoreEmulator, initializeFirestore,")
      .replace("initializeApp(firebaseConfig)", 'initializeApp({ ...firebaseConfig, projectId: "demo-packlink", storageBucket:"demo-packlink.appspot.com" })')
      .replace('auth.languageCode = "en";', `auth.languageCode = "en"; connectAuthEmulator(auth, "${authOrigin}", { disableWarnings: true }); auth.settings.appVerificationDisabledForTesting = true; window.testAuth = auth;`)
      .replace("import { getStorage,", "import { connectStorageEmulator, getStorage,")
      .replace("const storage = getStorage(app);", `connectFirestoreEmulator(db, "127.0.0.1", ${firestorePort}); const storage = getStorage(app); connectStorageEmulator(storage,"127.0.0.1",9199);`);
    await route.fulfill({ body: app, contentType: "application/javascript" });
  });
  await context.addInitScript((candidate) => {
    localStorage.setItem(`packlink_details_ok_${candidate}`, "1");
    sessionStorage.setItem("pl_landed_members", "1");
  }, phone);
  page = await context.newPage();
  page.setDefaultTimeout(7000);
  page.on("pageerror", (error) => errors.push(error));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (decodeURIComponent(url.pathname).toLowerCase().endsWith("/contacts.json")) {
      legacyContactRequests.push(url.pathname);
    }
  });
  await page.goto(testOrigin);
  await page.waitForFunction(() => window.testAuth != null);
  await page.locator("#ldLoginHero").click();
  await page.locator("#phone").fill("123");
  await page.locator("#sendOtp").click();
  assert.match(await page.locator("#loginErr").innerText(), /10-digit/);
  await page.locator("#cc").selectOption("+1");
  await page.locator("#phone").fill(phone.slice(2));
  await page.locator("#sendOtp").click();
  await page.locator("#stepOtp").waitFor();
  const otpResponse = await fetch(`${authOrigin}/emulator/v1/projects/${projectId}/verificationCodes`);
  assert.ok(otpResponse.ok, "Auth emulator verification codes are available");
  const { verificationCodes } = await otpResponse.json();
  const code = verificationCodes.filter((entry) => entry.phoneNumber === phone).at(-1)?.code;
  assert.equal(code?.length, 6, "Auth emulator issued a six-digit code");
  await page.locator("#otp").fill(code === "000000" ? "999999" : "000000");
  await page.getByText("Wrong OTP. Check and try again.").waitFor();
  await page.locator("#otp").fill(code);
  await page.locator("#app").waitFor();
  assert.equal(await page.evaluate(() => window.testAuth.currentUser?.phoneNumber), phone);
  console.log("OTP login UI passed invalid number, Send OTP, wrong code, valid code and signed-in shell.");
  if (await page.locator("#wvSkip").isVisible()) await page.locator("#wvSkip").click();
  await page.locator("#tabs button[data-p=jobs]").click();
}, { timeout: 25_000 });
after(async () => {
  await browser?.close();
  await env?.cleanup();
  assert.deepEqual(errors, []);
  assert.deepEqual(legacyContactRequests, []);
});

const click = (id) => page.locator(`#${id}`).click();
const job = (title) => page.locator("#jList .job").filter({ hasText: title });
const choose = async (title) => {
  await job(title).locator("[data-interest]").click();
  await page.locator(".job-application-role").filter({ hasText: title }).waitFor();
};
const assertStatus = async (text) => page.locator("#jaStatus").filter({ hasText: text }).waitFor();

test("legacy card contacts, readiness, sample, repeated taps and explicit sent confirmation", async () => {
  const title = "Legacy Metallizer Operator";
  const card = job(title);
  assert.equal(await card.getByRole("link", { name: "Call" }).getAttribute("href"), `tel:${recruiter}`);
  assert.equal(await card.getByRole("link", { name: "WhatsApp" }).getAttribute("href"), `https://wa.me/${recruiter.slice(1)}`);
  const interest = card.locator("[data-interest]");
  await interest.evaluate((button) => { button.click(); button.click(); });
  const readiness = page.locator(".job-requirements");
  await readiness.waitFor();
  const details = await readiness.innerText();
  for (const text of ["ITI", "3 years", "Vacuum recovery", "No résumé ready"]) assert.ok(details.includes(text));
  await click("jaPractice");
  await page.getByText("Metallizer Operator sample", { exact: true }).waitFor();
  await click("practiceApply");
  await assertStatus("Draft opened");
  const ref = doc(db, "jobs", "flow-legacy", "applications", phone);
  const first = (await getDoc(ref)).data();
  assert.ok(first.draftOpenedAt);
  assert.equal(first.sentAt, undefined);
  await page.locator("#jaMessage").fill("Edited applicant message & details");
  const wa = new URL(await page.locator("#jaChannel").getAttribute("href"));
  assert.equal(wa.pathname, `/${recruiter.slice(1)}`);
  assert.equal(wa.searchParams.get("text"), "Edited applicant message & details");
  await click("jaClose");
  await choose(title);
  await click("jaReady");
  await assertStatus("Draft opened");
  assert.equal((await getDoc(ref)).data().draftOpenedAt.toMillis(), first.draftOpenedAt.toMillis());
  assert.deepEqual((await getDoc(doc(db, "jobs", "flow-legacy"))).data().interested, [recruiter, phone]);
  await click("jaSent");
  await click("cNo");
  await assertStatus("Draft opened");
  await click("jaSent");
  await click("cOk");
  await assertStatus("Application sent");
  assert.ok((await getDoc(ref)).data().sentAt);
  await click("jaClose");
  await choose(title);
  await click("jaReady");
  await assertStatus("Application sent");
  await click("jaClose");
});

test("missing application contact and seeking posts remain usable", async () => {
  await choose("No contact fixture");
  await click("jaReady");
  await assertStatus("Draft opened");
  await page.getByText("No application contact is available", { exact: false }).waitFor();
  assert.equal(await page.locator("#jaChannel").count(), 0);
  assert.equal(await page.locator("#jaChoosePdf").count(), 1);
  await click("jaClose");
  const seeking = job("Seeking fixture").locator("[data-interest]");
  await seeking.click();
  await seeking.filter({ hasText: "✓ Interested" }).waitFor();
  assert.equal(await page.locator("#scrim.on").count(), 0);
  await seeking.click();
  await seeking.filter({ hasText: "I’m interested" }).waitFor();
});

test("recruiter form, email draft, existing résumé export, PDF choice and download fallback", async () => {
  await click("postJob");
  await page.locator("#jT").fill("Email form fixture");
  await page.locator("#jChannel").selectOption("email");
  await page.locator("#jDestination").fill("jobs+pack@example.com");
  await page.locator("#jInstructions").fill("Include the shift");
  await page.locator("#jResumeRequired").check();
  await click("jGo");
  await page.getByText("Create a job poster?", { exact: true }).waitFor();
  await click("cNo");
  await choose("Email form fixture");
  await click("jaReady");
  await assertStatus("Draft opened");
  await page.getByText("Include the shift", { exact: false }).waitFor();
  assert.match(await page.locator(".job-application").innerText(), /required by recruiter/);
  await page.locator("#jaSubject").fill("Operator & trainee");
  await page.locator("#jaMessage").fill("Hello recruiter\nSee attachment.");
  const mail = await page.locator("#jaChannel").getAttribute("href");
  assert.match(mail, /^mailto:jobs%2Bpack@example\.com\?/);
  const fields = new URL(mail).searchParams;
  assert.equal(fields.get("subject"), "Operator & trainee");
  assert.equal(fields.get("body"), "Hello recruiter\nSee attachment.");
  await click("jaEditResume");
  await click("resNext");
  await page.locator("#rEmail").fill("candidate@example.com");
  if (await page.locator("#rHeadlineOther").isVisible()) await page.locator("#rHeadlineOther").fill("Metallizer Operator");
  await click("resNext");
  await page.locator('input[data-ex=company]').first().fill("Example Film");
  for (let i = 0; i < 3; i++) await click("resNext");
  await page.locator("#resumePrintArea").waitFor();
  await click("resumeApplicationBack");
  const popupPromise = page.waitForEvent("popup");
  await click("jaBuilderPreview");
  const popup = await popupPromise;
  await popup.getByText("Print / Save as PDF").waitFor();
  assert.match(await popup.locator(".rv-name").innerText(), /Test Candidate/);
  const pdf = await popup.pdf();
  await popup.close();
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  const fileInput = page.locator("#jaPdf");
  await fileInput.setInputFiles({ name: "spoof.pdf", mimeType: "application/pdf", buffer: Buffer.from("<html>fake</html>") });
  await page.getByText("Choose a valid PDF file.").waitFor();
  await fileInput.setInputFiles({ name: "Candidate.pdf", mimeType: "application/pdf", buffer: pdf });
  await page.getByText("Candidate.pdf", { exact: true }).waitFor();
  for (const id of ["jaSharePdf", "jaDownloadPdf"]) {
    const downloadPromise = page.waitForEvent("download");
    await click(id);
    const download = await downloadPromise;
    assert.equal(download.suggestedFilename(), "Candidate.pdf");
    assert.deepEqual(await readFile(await download.path()), pdf);
  }
  await page.locator("#jaPdf").setInputFiles({ name: "Updated.pdf", mimeType: "application/pdf", buffer: pdf });
  await page.getByText("Updated.pdf", { exact: true }).waitFor();
  await click("jaClose");
  const saved = await getDocs(query(collection(db, "jobs"), where("title", "==", "Email form fixture")));
  assert.equal(saved.docs[0].data().application.resumeRequired, true);
});

test("configured WhatsApp and external links keep the draft open for manual send", async () => {
  await choose("WhatsApp fixture");
  await click("jaReady");
  const wa = await page.locator("#jaChannel").getAttribute("href");
  assert.ok(wa.startsWith(`https://wa.me/${recruiter.slice(1)}?text=`));
  await click("jaClose");
  await click("postJob");
  await page.locator("#jT").fill("External form fixture");
  await page.locator("#jChannel").selectOption("link");
  await page.locator("#jDestination").fill("javascript:alert(1)");
  await click("jGo");
  await page.getByText("Enter a valid application destination.").waitFor();
  await page.locator("#jDestination").fill("https://example.com/apply?q=operator");
  await click("jGo");
  await page.getByText("Create a job poster?", { exact: true }).waitFor();
  await click("cNo");
  await choose("External form fixture");
  await click("jaReady");
  await assertStatus("Draft opened");
  assert.equal(await page.locator("#jaChannel").getAttribute("href"), "https://example.com/apply?q=operator");
  assert.equal(await page.locator("#jaChannel").getAttribute("target"), "_blank");
  await click("jaClose");
  assert.equal(page.url(), `${testOrigin}/`);
});

test("opening-specific answers and the same job draft reopen after a legacy interest toggle", async () => {
  await choose("Opening practice fixture");
  await click("jaPractice");
  await page.getByText("Opening-specific practice · Private").waitFor();
  assert.match(await page.locator("#practiceQuestion").innerText(), /इस शिफ्ट टीम/);
  assert.match(await page.locator("#practiceQuestion").innerText(), /this shift team/);
  await page.getByText("Skill training", { exact: false }).click();
  await page.getByText("Practise a short handover.").waitFor();

  let audioRequests = 0;
  await page.route("https://audio.example.invalid/opening.mp3", (route) => {
    audioRequests++;
    return route.abort();
  });
  assert.equal(audioRequests, 0);
  await page.locator('[data-listen="en"]').click();
  await page.waitForFunction(() => document.querySelector("#practicePromptAudio").src.endsWith("opening.mp3"));
  await page.getByText("English voice unavailable.", { exact: false }).waitFor();
  assert.equal(audioRequests, 1);
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => Promise.reject(new DOMException("Test denial", "NotAllowedError"))
    });
    Object.defineProperty(window.speechSynthesis, "getVoices", { configurable: true, value: () => [] });
  });
  await click("practiceRecord");
  await page.getByText("Microphone unavailable or denied.", { exact: false }).waitFor();
  await page.locator('[data-listen="hi"]').click();
  await page.getByText("Hindi voice unavailable.", { exact: false }).waitFor();
  await page.evaluate(() => {
    delete navigator.mediaDevices.getUserMedia;
    delete window.speechSynthesis.getVoices;
  });
  await page.locator("#practiceReply").fill("Private shift handover");
  await page.locator("[data-check]").first().check();
  await click("practiceSave");
  await page.getByText("Saved privately").waitFor();
  await page.locator('#tabs button[data-p=jobs]').click();
  await choose("Opening practice fixture");
  await click("jaPractice");
  await page.getByText("Opening-specific practice · Private").waitFor();
  assert.equal(await page.locator("#practiceReply").inputValue(), "Private shift handover");
  assert.equal(await page.locator("[data-check]").first().isChecked(), true);
  await click("practiceRecord");
  await page.getByText("Recording…", { exact: true }).waitFor();
  // The fake audio stream needs a short capture window before emitting a chunk.
  await page.waitForTimeout(500);
  await click("practiceRecord");
  await page.getByText("Recording saved on this device.").waitFor();
  await page.locator("#practiceReplay").waitFor();
  await page.locator('#tabs button[data-p=jobs]').click();
  await choose("Opening practice fixture");
  await click("jaPractice");
  await page.locator("#practiceReplay").waitFor();
  assert.match(await page.locator("#practiceReplay").getAttribute("src"), /^blob:/);
  await click("practiceApply");
  await assertStatus("Draft opened");
  assert.match(await page.locator(".job-application-role").innerText(), /Opening practice fixture/);
  const draft = doc(db, "jobs", "flow-opening", "applications", phone);
  const firstOpenedAt = (await getDoc(draft)).data().draftOpenedAt;
  assert.ok(firstOpenedAt);
  await click("jaClose");

  // The old app sends the entire list when removing the current candidate.
  const opening = doc(db, "jobs", "flow-opening");
  await updateDoc(opening, { interested: [recruiter] });
  const card = job("Opening practice fixture");
  await card.locator("[data-interest]").filter({ hasText: "I’m interested" }).waitFor();
  await choose("Opening practice fixture");
  await click("jaPractice");
  await page.getByText("Opening-specific practice · Private").waitFor();
  assert.equal(await page.locator("#practiceReply").inputValue(), "Private shift handover");
  assert.equal(await page.locator("[data-check]").first().isChecked(), true);
  await click("practiceApply");
  await assertStatus("Draft opened");
  assert.match(await page.locator(".job-application-role").innerText(), /Opening practice fixture/);
  assert.ok((await getDoc(draft)).data().draftOpenedAt.isEqual(firstOpenedAt));
  assert.deepEqual((await getDoc(opening)).data().interested, [recruiter, phone]);
  await click("jaClose");
});

test("bundled role questions reopen from validated cache with the browser offline", async () => {
  await choose("Legacy Metallizer Operator");
  await click("jaPractice");
  await page.getByText("Role practice · Private").waitFor();
  await page.locator('#tabs button[data-p=jobs]').click();
  const context = page.context();
  await context.setOffline(true);
  try {
    await choose("Legacy Metallizer Operator");
    await click("jaPractice");
    await page.getByText("Metallizer Operator sample", { exact: true }).waitFor();
    await click("practiceNext");
    await page.getByText("Question 2 of 3", { exact: false }).waitFor();
  } finally {
    await context.setOffline(false);
    await page.locator('#tabs button[data-p=jobs]').click();
  }
});

test("signed-out demo has three questions and makes no Firebase or private-data requests", async () => {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const demo = await context.newPage();
  const requests = [];
  demo.on("request", (request) => requests.push(request.url()));
  try {
    await demo.goto(testOrigin + "/practice-demo.html");
    await demo.getByText("Free demo · 3 questions").waitFor();
    for (let number = 1; number <= 3; number++) {
      await demo.getByText(`Question ${number} of 3`, { exact: false }).waitFor();
      assert.equal(await demo.locator('#practiceQuestion [lang="hi"]').count(), 1);
      if (number < 3) await demo.locator("#practiceNext").click();
    }
    assert.equal(await demo.locator("#practiceNext").isDisabled(), true);
    for (const selector of ["#practiceApply", "#page-members", "#dmPane", "#jList"]) {
      assert.equal(await demo.locator(selector).count(), 0);
    }
    assert.ok(requests.every((url) => url.startsWith(testOrigin)));
    assert.ok(requests.every((url) => !/firebase|app\.js|\/jobs\//.test(url)));
  } finally {
    await context.close();
  }
});

test("interactive emulator preview", { skip: !manualPreview, timeout: 0 }, async () => {
  await choose("Opening practice fixture");
  await click("jaPractice");
  await page.getByText("Opening-specific practice · Private").waitFor();
  console.log("Local demo account is signed in. Close the Chromium window to finish.");
  await new Promise((resolve) => page.once("close", resolve));
});

test("share an actual opening in group and private chat and reopen its private draft", async () => {
  const id = "card-opening", title = "Synthetic press technician";
  const threadId = [phone,recruiter].sort().join("_");
  await env.withSecurityRulesDisabled(async ctx => {
    const d = ctx.firestore();
    await setDoc(doc(d,"jobs",id),{title,contact:recruiter,postedBy:recruiter,createdAt:Timestamp.now(),jobKind:"hiring"});
    await setDoc(doc(d,"dmThreads",threadId),{participants:[phone,recruiter],status:"accepted",updatedAt:Timestamp.now()});
  });
  const tab = name => page.locator('#tabs button[data-p="'+name+'"]').click();
  for (const destination of ["",threadId]) {
    await tab("jobs");
    await page.locator('[data-share-vacancy="'+id+'"]').click();
    await page.locator("#vacancyDestination").selectOption(destination);
    await click("vacancySend");
    const card = page.locator('packlink-vacancy[data-job="'+id+'"]:visible button');
    if (!destination) {
      const text = "Hiring: Synthetic press technician";
      await page.locator("#msg").fill(text);
      await click("sendBtn");
      const plain = page.locator("#chatList .row").filter({has:page.getByText(text,{exact:true})});
      await plain.waitFor();
      assert.equal(await plain.locator("packlink-vacancy").count(),0);
    }
    await card.click();
    const chat = destination ? "dmMessages" : "messages";
    await env.withSecurityRulesDisabled(async ctx => {
      const messages = await getDocs(query(collection(ctx.firestore(),chat),where("jobId","==",id)));
      assert.equal(messages.size,1);
      const body = messages.docs[0].data();
      assert.deepEqual(Object.keys(body).sort(),["jobId","messageType","text","createdAt","senderName","senderPhone",...(destination ? ["threadId"] : ["deleted","reactions"])].sort());
      assert.equal(body.text,"Job opening · Reopen updated PackLink / रिक्ति देखने के लिए PackLink फिर खोलें");
    });
    await page.locator(".job-application-role").filter({hasText:title}).waitFor();
    if (!destination) { await click("jaPractice"); await click("practiceApply"); }
    else await click("jaReady");
    await assertStatus("Draft opened");
    await click("jaClose");
  }
  assert.deepEqual((await getDoc(doc(db,"jobs",id))).data().interested,[phone]);
  assert.equal((await getDoc(doc(db,"jobs",id,"applications",phone))).data().sentAt,undefined);
  await tab("chat");
  const live = page.locator('packlink-vacancy[data-job="'+id+'"]:visible');
  await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(),"jobs",id),{status:"closed"}));
  await live.getByText("Opening unavailable").waitFor();
  assert.ok(await live.locator("button").isDisabled());
  await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(),"jobs",id),{status:"open"}));
  await live.getByText(title,{exact:true}).waitFor();
  await env.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(),"jobs",id)));
  await live.getByText("Opening unavailable").waitFor();
  assert.ok(await live.locator("button").isDisabled());
});

test("app admin edits a standard member through the directory without an elevation control", async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const fixtureDb = ctx.firestore();
    await updateDoc(doc(fixtureDb,"members",phone),{role:"admin"});
    await setDoc(doc(fixtureDb,"members",recruiter),{name:"Synthetic colleague",role:"member",active:true});
  });
  await page.locator("#tabAdmin").waitFor();
  await page.locator('#tabs button[data-p="members"]').click();
  await page.locator('#mList [data-id="'+recruiter+'"]').click();
  await page.locator("#admName").fill("Reviewed colleague");
  assert.equal(await page.locator("#mRole").count(),0);
  await click("admSave");
  await page.getByText("Member updated",{exact:true}).waitFor();
  assert.equal((await getDoc(doc(db,"members",recruiter))).data().name,"Reviewed colleague");
});

test("owner assigns Chat Admin and moderator mutes and restores a member from the directory",async () => {
  const owner = "+15550001999", mod = "+15550001980";
  await env.withSecurityRulesDisabled(async ctx=>{
    const fixture=ctx.firestore();
    for (const [id,role] of [[owner,"admin"],[mod,"member"]]) {
      await setDoc(doc(fixture,"members",id),{role,active:true,name:"Fixture "+role,company:"Example",designation:"Operator"});
    }
    await setDoc(doc(fixture,"releaseFlags","chatMute"),{enabled:true});
  });
  async function login(id) {
    await page.evaluate(()=>window.testAuth.signOut());
    await page.locator("#ldLoginHero").click();
    await page.locator("#cc").selectOption("+1");
    await page.locator("#phone").fill(id.slice(2));
    await click("sendOtp"); await page.locator("#stepOtp").waitFor();
    const rows=(await (await fetch(authOrigin+"/emulator/v1/projects/"+projectId+"/verificationCodes")).json()).verificationCodes;
    await page.locator("#otp").fill(rows.filter(row=>row.phoneNumber===id).at(-1).code);
    await page.locator("#app:visible,#welcomeVerify:visible").first().waitFor();
    if (await page.locator("#wvSkip").isVisible()) await click("wvSkip");
  }
  async function profile(id) {
    await page.locator('#tabs button[data-p="members"]').click();
    await page.locator('#mList [data-id="'+id+'"]').click();
  }
  await login(owner); await profile(mod);
  await page.locator("#mRole").selectOption("chatModerator");
  await page.getByText("Role updated",{exact:true}).waitFor();
  await page.locator("#sheet").getByRole("button",{name:"Close",exact:true}).click();
  await login(mod);
  assert.equal(await page.locator("#tabAdmin").isVisible(),false);
  for (const label of ["Mute group posting","Restore group posting"]) {
    await profile(recruiter);
    assert.equal(await page.locator("#mRole").count(),0);
    await page.getByRole("button",{name:label,exact:true}).click();
    await page.locator("#muteReason").fill("Synthetic group policy check");
    await click("confirmMute"); await page.locator("#confirmMute").waitFor({state:"hidden"});
    if (label==="Mute group posting") {
      await login(recruiter);
      await page.locator('#tabs button[data-p="chat"]').click();
      await page.locator("#msg:disabled").waitFor();
      await login(mod);
    }
  }
  await env.withSecurityRulesDisabled(async ctx=>{
    const fixture=ctx.firestore();
    const events=await getDocs(query(collection(fixture,"groupMuteAudit"),where("target","==",recruiter)));
    assert.deepEqual(events.docs.map(e=>e.data().muted).sort(),[false,true]);
    assert.ok(events.docs.every(e=>e.data().actor===mod));
  });
  await login(phone);
});

async function openShippedClient() {
  legacyReader = true;
  const filename = "fixture-shell-"+process.pid+"-"+legacyRevision+".html";
  const shell = resolve(sourceRoot,filename);
  await writeFile(shell,legacySource("index.html"),{flag:"wx"});
  try { await page.goto(testOrigin+"/"+filename); } finally { await unlink(shell); }
  await page.locator("#app:visible,#welcomeVerify:visible").first().waitFor();
  if (await page.locator("#wvSkip").isVisible()) await click("wvSkip");
}

test("PackLink 4.0 reads the shared vacancy caption, sends text and displays an existing group photo", async () => {
  legacyReader = true;
  await openShippedClient();
  await page.locator('#tabs button[data-p="chat"]').click();
  await page.locator("#chatList").getByText("Job opening · Reopen updated PackLink / रिक्ति देखने के लिए PackLink फिर खोलें",{exact:true}).waitFor();
  await page.locator('.row[data-id="legacy-photo"] img.pic').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('.row[data-id="legacy-photo"] img.pic')?.naturalWidth > 0);
  await page.locator("#msg").fill("Legacy client chat fixture");
  await click("sendBtn");
  await page.locator("#chatList").getByText("Legacy client chat fixture",{exact:true}).waitFor();
  assert.equal(await page.locator("packlink-vacancy").count(),0);
});

test("shipped 4.1 client posts and opens a synthetic group photo under the candidate rules", async () => {
  legacyRevision = "9a03831589c4078dcffe8c1c221ee7934934af5a";
  await openShippedClient();
  await page.locator('#tabs button[data-p="chat"]').click();
  const file = page.waitForEvent("filechooser");
  await click("attachBtn");
  await (await file).setFiles(resolve(sourceRoot,"Assets/icon-96.png"));
  await page.waitForFunction(() => {
    const photo = document.querySelector('#chatList img.pic[src^="http://127.0.0.1:9199/"]');
    photo?.scrollIntoView();
    return photo?.naturalWidth > 0;
  });
});

test("mixed-version new phone enters the pending screen without membership", {skip:!process.env.PACKLINK_BACKEND_REF}, async () => {
  const newPhone="+15550001777";
  legacyReader=false;
  await page.evaluate(()=>window.testAuth.signOut());
  await page.goto(testOrigin);
  await page.locator("#ldLoginHero").click();
  await page.locator("#cc").selectOption("+1");
  await page.locator("#phone").fill(newPhone.slice(2));
  await click("sendOtp"); await page.locator("#stepOtp").waitFor();
  const rows=(await (await fetch(authOrigin+"/emulator/v1/projects/"+projectId+"/verificationCodes")).json()).verificationCodes;
  await page.locator("#otp").fill(rows.filter(row=>row.phoneNumber===newPhone).at(-1).code);
  await page.locator("#pending").waitFor();
  const candidateClient = process.env.PACKLINK_BACKEND_REF === "57c6a93ba6319445a714acf430485f7936c2c110";
  if (candidateClient) await page.locator("#joinStatus").filter({hasText:/unavailable/i}).waitFor();
  await env.withSecurityRulesDisabled(async ctx=>{
    const d=ctx.firestore();
    assert.equal((await getDoc(doc(d,"members",newPhone))).exists(),false);
    assert.equal((await getDoc(doc(d,"accessRequests",newPhone))).exists(),!candidateClient);
  });
});
