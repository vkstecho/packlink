import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { chromium } from "playwright-core";
const require = createRequire(import.meta.url);
const root = new URL("../", import.meta.url);
const origin = "http://127.0.0.1:5000",
  authOrigin = "http://127.0.0.1:9099";
const sdkRoot = new URL(
  "./",
  "file://" + require.resolve("firebase/package.json"),
);
test("landing, no-login demo, phone OTP, contextual questions and limited viewer", async () => {
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  const server = initializeApp({ projectId: "demo-packlink" }, "join-browser");
  const db = getFirestore(server);
  const viewer = "+15550190012",
    admin = "+15550190013",
    mod = "+15550190014";
  await db.doc("members/" + viewer).delete();
  await db.doc("accessRequests/" + viewer).delete();
  for (const [id, role] of [
    [admin, "admin"],
    [mod, "chatModerator"],
  ])
    await db
      .doc("members/" + id)
      .set({ active: true, role, name: "Test " + role, company: "Example" });
  await db
    .doc("releaseFlags/privatePhotos")
    .set({ writersReady: true, legacyRetired: true, moderationEnabled: true });
  await db.doc("releaseFlags/selfJoin").set({ enabled: true });
  await db
    .doc("publicJobSummaries/slot-1")
    .set({ published: true, role: "trainee", schedule: "apprenticeship" });
  const browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.route("**/*", (route) =>
      [
        origin,
        authOrigin,
        "http://127.0.0.1:8080",
        "http://127.0.0.1:5001",
      ].includes(new URL(route.request().url()).origin)
        ? route.continue()
        : route.abort(),
    );
    await context.route(
      "https://www.gstatic.com/firebasejs/10.12.2/*",
      (route) =>
        route.fulfill({
          path: new URL(
            new URL(route.request().url()).pathname.split("/").pop(),
            sdkRoot,
          ).pathname,
          contentType: "application/javascript",
          headers: { "access-control-allow-origin": "*" },
        }),
    );
    await context.route("https://cdn.sheetjs.com/**", (route) =>
      route.fulfill({
        path: require.resolve("@e965/xlsx/dist/xlsx.full.min.js"),
        contentType: "application/javascript",
      }),
    );
    let installedRelease = false;
    const releaseSource = (file) =>
      execFileSync(
        "git",
        ["show", "aa5a9e6f2984f6941cd3d8df46ae6519a2eaf576:" + file],
        { cwd: root, encoding: "utf8" },
      );
    await context.route(/\/js\/app\.js\?v=/, async (route) => {
      const app = (
        installedRelease
          ? releaseSource("js/app.js")
          : await readFile(new URL("js/app.js", root), "utf8")
      )
        .replace(
          "getAuth, onAuthStateChanged",
          "getAuth, connectAuthEmulator, onAuthStateChanged",
        )
        .replace(
          "initializeApp(firebaseConfig)",
          'initializeApp({...firebaseConfig,projectId:"demo-packlink",apiKey:"fake"})',
        )
        .replace(
          'auth.languageCode = "en";',
          `auth.languageCode="en"; connectAuthEmulator(auth,"${authOrigin}",{disableWarnings:true}); auth.settings.appVerificationDisabledForTesting=true; window.testAuth=auth;`,
        )
        .replace(
          "import { initializeFirestore,",
          "import { connectFirestoreEmulator, initializeFirestore,",
        )
        .replace(
          "const storage = getStorage(app);",
          'connectFirestoreEmulator(db,"127.0.0.1",8080); const storage=getStorage(app);',
        )
        .replace(
          "const {getFunctions, httpsCallable}",
          "const {connectFunctionsEmulator,getFunctions, httpsCallable}",
        )
        .replace(
          'await httpsCallable(getFunctions(app, "asia-south1"),',
          'const funcs=getFunctions(app,"asia-south1"); connectFunctionsEmulator(funcs,"127.0.0.1",5001); await httpsCallable(funcs,',
        );
      await route.fulfill({ body: app, contentType: "application/javascript" });
    });
    const page = await context.newPage();
    const demoUrls = [];
    await page.goto(origin);
    page.on("request", (r) => demoUrls.push(r.url()));
    await page.locator('a[href="/practice-demo.html"]').first().click();
    for (let n = 1; n <= 3; n++) {
      await page.getByText(`Question ${n} of 3`, { exact: false }).waitFor();
      if (n < 3) await page.locator("#practiceNext").click();
    }
    assert.ok(
      demoUrls.every(
        (url) => url.startsWith(origin) && !url.includes("firebase"),
      ),
    );
    async function login(phone) {
      await page.goto(origin);
      await page.waitForFunction(() => !!window.testAuth);
      await page.locator("#ldLoginHero").click();
      await page.locator("#cc").selectOption("+1");
      await page.locator("#phone").fill(phone.slice(2));
      await page.locator("#sendOtp").click();
      await page.locator("#stepOtp").waitFor();
      const { verificationCodes } = await (
        await fetch(
          authOrigin + "/emulator/v1/projects/demo-packlink/verificationCodes",
        )
      ).json();
      const code = verificationCodes
        .filter((c) => c.phoneNumber === phone)
        .at(-1).code;
      await page.locator("#otp").fill(code);
    }
    async function switchUser(phone) {
      await page.evaluate(() => window.testAuth.signOut());
      await page.locator("#landing").waitFor();
      await login(phone);
      await page.locator("#wvSkip").click();
      await page.locator("#app").waitFor();
    }
    await login(viewer);
    const form = page.locator("#joinForm");
    await form.waitFor();
    await form.locator("[name=relation]").selectOption("fresher");
    for (const [area, prompt] of [
      ["production", "roll"],
      ["quality", "seal"],
      ["supply", "delivery"],
    ]) {
      await form.locator("[name=area]").selectOption(area);
      assert.match(
        await page.locator("#scenarioPrompt").innerText(),
        new RegExp(prompt, "i"),
      );
    }
    await form.locator("[name=scenario]").selectOption("document");
    await form.locator("button").click();
    await page.getByText(/Viewer access/).waitFor();
    await page
      .locator("#viewerJobs")
      .getByText(/Trainee/)
      .waitFor();
    assert.equal(await page.locator("#app").isVisible(), false);
    const record = (await db.doc("accessRequests/+15550190012").get()).data();
    assert.deepEqual(
      [record.mobile, record.relation, record.area],
      ["+15550190012", "fresher", "supply"],
    );
    await page.reload();
    await page.getByText(/Viewer access/).waitFor();
    assert.equal(await form.isVisible(), false);
    await switchUser(admin);
    await page.locator("#tabAdmin").click();
    await page.locator('[data-approve="' + viewer + '"]').click();
    await page.getByText("Membership approved", { exact: true }).waitFor();
    assert.equal(
      (await db.doc("members/" + viewer).get()).data().verifiedProfile,
      undefined,
    );
    const workbook = require("@e965/xlsx");
    const sheet = workbook.utils.book_new(),
      mobile = "+15550190015";
    workbook.utils.book_append_sheet(
      sheet,
      workbook.utils.json_to_sheet([
        {
          "Mobile Number": mobile,
          Name: "Workbook fixture",
          "Email ID": "import@example.invalid",
        },
      ]),
      "Members",
    );
    await page.locator("#xlIn").setInputFiles({
      name: "members.xlsx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: workbook.write(sheet, { type: "buffer", bookType: "xlsx" }),
    });
    await page.locator("#xlGo").click();
    await page.getByText("1 members saved", { exact: true }).waitFor();
    const downloadPromise = page.waitForEvent("download");
    await page.locator("#xlDownload").click();
    const download = await downloadPromise;
    const saved = workbook.read(await readFile(await download.path()), {
      type: "buffer",
    });
    assert.ok(
      workbook.utils
        .sheet_to_json(saved.Sheets.Members)
        .some(
          (row) =>
            row["Mobile Number"] === mobile &&
            row["Email ID"] === "import@example.invalid",
        ),
    );
    await switchUser(mod);
    assert.equal(await page.locator("#tabAdmin").isVisible(), false);
    await page.locator('#tabs [data-p="chat"]').click();
    await page.locator("#msg").fill("Synthetic group chat");
    await page.locator("#sendBtn").click();
    await page
      .locator("#chatList")
      .getByText("Synthetic group chat", { exact: true })
      .first()
      .waitFor();
    const jpeg = await page.evaluate(
      () =>
        document.createElement("canvas").toDataURL("image/jpeg").split(",")[1],
    );
    await page.locator("#chatImgIn").setInputFiles({
      name: "fixture.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.from(jpeg, "base64"),
    });
    await page.getByText("Photo sent", { exact: true }).waitFor();
    await page.locator(".view-photo").first().click();
    await page.waitForFunction(
      () => document.querySelector("#groupPhotoView")?.naturalWidth > 0,
    );
    assert.match(
      await page.locator("#groupPhotoView").getAttribute("src"),
      /^blob:/,
    );
    await page.locator("#closePhoto").click();
    for (const action of [
      "removeFromChat",
      "restoreChat",
      "suspend",
      "restoreAccount",
    ]) {
      await page.locator("#moderateBtn").click();
      await page.locator("#modTargets").selectOption(viewer);
      await page.locator("#modAction").selectOption(action);
      await page.locator("#modReason").fill("Browser fixture");
      await page.locator("#modApply").click();
      await page
        .locator("#modApply")
        .waitFor({ state: "hidden", timeout: 15000 });
    }
    assert.equal(
      (await db.doc("members/" + viewer).get()).data().suspendedUntil,
      null,
    );
    assert.equal(
      (await db.doc("groupChatRestrictions/" + viewer).get()).exists,
      false,
    );

    // Both real renderers consume the same synthetic message during the compatibility window.
    const legacyPath = "/synthetic-photo-fixture.jpg",
      bytes = Buffer.from(jpeg, "base64");
    let legacyRequests = 0;
    await context.route(origin + legacyPath, (route) => {
      legacyRequests++;
      return route.fulfill({ body: bytes, contentType: "image/jpeg" });
    });
    const fixture = db.collection("messages").doc(),
      createdAt = new Date();
    const oldFields = {
      senderPhone: mod,
      createdAt,
      deleted: false,
      text: "Original fixture caption",
      imageURL: origin + legacyPath,
      reactions: {},
    };
    await fixture.set(oldFields);
    const batch = db.batch();
    batch.create(fixture.collection("photoParts").doc("0"), {
      bytes,
      index: 0,
      createdAt,
    });
    batch.update(
      fixture,
      { photoSize: bytes.length },
      { lastUpdateTime: (await fixture.get()).updateTime },
    );
    await batch.commit();
    const closed = {
      writersReady: false,
      legacyRetired: false,
      moderationEnabled: false,
    };
    await db.doc("releaseFlags/privatePhotos").set(closed);
    await page.locator("#moderateBtn").waitFor({ state: "hidden" });
    const credential = await page.evaluate(() =>
      window.testAuth.currentUser.getIdToken(),
    );
    const closedCall = await fetch(
      "http://127.0.0.1:5001/demo-packlink/asia-south1/moderateMembers",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + credential,
        },
        body: JSON.stringify({
          data: {
            action: "suspend",
            targets: [viewer],
            hours: 1,
            reason: "Synthetic closed-gate test",
          },
        }),
      },
    );
    assert.equal((await closedCall.json()).error.status, "FAILED_PRECONDITION");
    assert.equal(
      (await db.doc("members/" + viewer).get()).data().suspendedUntil,
      null,
    );
    await page.locator(`.row[data-id="${fixture.id}"] .view-photo`).click();
    await page.waitForFunction(
      () => document.querySelector("#groupPhotoView")?.naturalWidth > 0,
    );
    assert.equal(legacyRequests, 0);
    await page.locator("#closePhoto").click();
    await page.locator("#attachBtn").click();
    await page.getByText(/Photo posting is paused/).waitFor();
    await db.doc("jobs/legacy-card-fixture").set({
      title:"Synthetic compatibility opening", postedBy:mod, createdAt:new Date()
    });
    await page.locator('#tabs [data-p="jobs"]').click();
    await page.locator('[data-share-vacancy="legacy-card-fixture"]').click();
    await page.locator("#vacancySend").click();
    await page.locator('packlink-vacancy[data-job="legacy-card-fixture"] button:enabled').waitFor();
    installedRelease = true;
    const shellName = "synthetic-installed-" + randomUUID() + ".html";
    const shellFile = new URL(shellName, root);
    await writeFile(shellFile, releaseSource("index.html"), { flag: "wx" });
    try {
      await page.goto(origin + "/" + shellName);
    } finally {
      await unlink(shellFile);
    }
    await page
      .locator("#app:visible, #welcomeVerify:visible")
      .first()
      .waitFor();
    if (await page.locator("#wvSkip").isVisible())
      await page.locator("#wvSkip").click();
    if (!(await page.locator("#app").isVisible()))
      throw Error(
        "Installed release did not open; visible state: " +
          (await page
            .locator("section:visible")
            .evaluateAll((els) => els.map((el) => el.id).join(","))),
      );
    await page.locator('#tabs [data-p="chat"]').click();
    await page.waitForFunction(
      (id) =>
        document.querySelector(`.row[data-id="${id}"] img.pic`)?.naturalWidth >
        0,
      fixture.id,
    );
    assert.ok(legacyRequests > 0);
    await page.getByText("Job opening · Reopen updated PackLink / रिक्ति देखने के लिए PackLink फिर खोलें",{exact:true}).waitFor();
    await page
      .locator("#chatList")
      .getByText("Group photo · Reopen updated PackLink to view", {
        exact: true,
      })
      .first()
      .waitFor();
    await page.locator("#msg").fill("4.0 text during photo cutover");
    await page.locator("#sendBtn").click();
    await page
      .locator("#chatList")
      .getByText("4.0 text during photo cutover", { exact: true })
      .first()
      .waitFor();
    assert.equal((await fixture.get()).data().imageURL, oldFields.imageURL);
    assert.equal((await fixture.get()).data().text, oldFields.text);
  } finally {
    await browser.close();
    await deleteApp(server);
  }
});
