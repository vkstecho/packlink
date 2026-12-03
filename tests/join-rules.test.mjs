import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} from "@firebase/rules-unit-testing";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  getDocFromServer,
  writeBatch,
  Bytes,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  runTransaction,
  Timestamp,
} from "firebase/firestore";
import { ref, uploadBytes, getBytes } from "firebase/storage";
import { initializeApp, deleteApp } from "firebase-admin/app";
import {
  getFirestore,
  Timestamp as ServerTimestamp,
} from "firebase-admin/firestore";
import policy from "../functions/moderation.js";
const projectId = "demo-packlink",
  owner = "+15550000100",
  admin = "+15550000101",
  mod = "+15550000102",
  viewer = "+15550000103";
const targets = Array.from({ length: 6 }, (_, i) => "+1555000020" + i);
let env, server, backend;
const ctx = (id) => env.authenticatedContext(id, { phone_number: id });
const db = (id) => ctx(id).firestore();
const load = async (file) =>
  (await readFile(new URL("../" + file, import.meta.url), "utf8")).replaceAll(
    /'\+\d{10,15}'/g,
    "'" + owner + "'",
  );
before(async () => {
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  env = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: "127.0.0.1",
      port: 8080,
      rules: await load("firestore.rules"),
    },
    storage: {
      host: "127.0.0.1",
      port: 9199,
      rules: await load("storage.rules"),
    },
  });
  await env.clearFirestore();
  server = initializeApp({ projectId }, "join-tests");
  backend = getFirestore(server);
  for (const [id, role] of [
    [owner, "admin"],
    [admin, "admin"],
    [mod, "chatModerator"],
    ...targets.map((id) => [id, "member"]),
  ])
    await backend.doc("members/" + id).set({ active: true, role });
});
after(async () => {
  await env?.cleanup();
  if (server) await deleteApp(server);
});
test("closed gate, idempotent viewer join and a single private admin feed entry", async () => {
  const client = db(viewer),
    request = doc(client, "accessRequests", viewer);
  const join = () =>
    runTransaction(client, async (tx) => {
      if (!(await tx.get(request)).exists())
        tx.set(request, {
          mobile: viewer,
          status: "pending",
          requestedAt: serverTimestamp(),
          relation: "learner",
          area: "quality",
          scenario: "document",
        });
    });
  await assertFails(join());
  await assertFails(
    setDoc(doc(client, "releaseFlags", "selfJoin"), { enabled: true }),
  );
  await assertSucceeds(
    setDoc(doc(db(owner), "releaseFlags", "selfJoin"), { enabled: true }),
  );
  await assertFails(join());
  const flags = {
    writersReady: true,
    legacyRetired: true,
    moderationEnabled: true,
  };
  await assertFails(
    setDoc(doc(db(admin), "releaseFlags", "privatePhotos"), flags),
  );
  await assertSucceeds(
    setDoc(doc(db(owner), "releaseFlags", "privatePhotos"), flags),
  );
  await Promise.all([join(), join()]);
  for (const who of [owner, admin])
    assert.equal(
      (await getDocs(collection(db(who), "accessRequests"))).size,
      1,
    );
  for (const who of [viewer, mod, targets[0]])
    await assertFails(getDocs(collection(db(who), "accessRequests")));
  await assertFails(updateDoc(request, { status: "approved" }));
  await assertFails(
    setDoc(doc(client, "members", viewer), { active: true, role: "member" }),
  );
  for (const name of [
    "members",
    "messages",
    "memberPrivate",
    "dmThreads",
    "dmMessages",
    "jobs",
    "moderationAudit",
  ])
    await assertFails(getDocs(collection(client, name)));
  await assertFails(
    getDoc(
      doc(
        client,
        "jobs",
        "vacancy",
        "practiceProgress",
        viewer,
        "answers",
        "answer",
      ),
    ),
  );
  await assertFails(
    setDoc(doc(client, "messages", "viewer"), {
      senderPhone: viewer,
      deleted: false,
      createdAt: serverTimestamp(),
    }),
  );
});
test("owner controls roles, badge requires separate authorization and moderator has no admin writes", async () => {
  const member = targets[0];
  for (const who of [member, mod, admin])
    await assertFails(
      updateDoc(doc(db(who), "members", who), {
        role: "admin",
        verifiedProfile: true,
      }),
    );
  await assertFails(
    updateDoc(doc(db(admin), "members", member), { role: "chatModerator" }),
  );
  await assertFails(deleteDoc(doc(db(mod), "members", member)));
  await assertFails(getDocs(collection(db(mod), "memberPrivate")));
  await assertSucceeds(
    updateDoc(doc(db(admin), "members", member), { verifiedProfile: true }),
  );
  await assertSucceeds(
    updateDoc(doc(db(owner), "members", member), { role: "chatModerator" }),
  );
  await assertSucceeds(
    updateDoc(doc(db(owner), "members", member), { role: "member" }),
  );
});
test("concurrent multi-select requests reserve five distinct targets atomically, restore preserves quota", async () => {
  class Denied extends Error {
    constructor(code, msg) {
      super(msg);
      this.code = code;
    }
  }
  const action = (ids, kind = "suspend") =>
    policy.moderate(
      backend,
      owner,
      mod,
      { action: kind, targets: ids, reason: "Synthetic test", hours: 1 },
      ServerTimestamp,
      Denied,
    );
  await action([targets[0], targets[0], ...targets.slice(1, 4)]);
  const race = await Promise.allSettled(
    targets.slice(4).map((id) => action([id])),
  );
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    race.find((r) => r.status === "rejected").reason.code,
    "resource-exhausted",
  );
  const chosen = targets[0],
    client = db(chosen);
  for (const name of [
    "members",
    "messages",
    "memberPrivate",
    "jobs",
    "dmThreads",
    "dmMessages",
  ])
    await assertFails(getDocs(collection(client, name)));
  await assertFails(
    updateDoc(doc(client, "memberPrivate", chosen), { ctc: "0" }),
  );
  await action([chosen], "restoreAccount");
  await assertSucceeds(getDoc(doc(client, "members", chosen)));
  await action([chosen], "removeFromChat");
  await assertFails(getDocs(collection(client, "messages")));
  await assertSucceeds(getDocs(collection(client, "jobs")));
  await action([chosen], "restoreChat");
  await assertSucceeds(getDocs(collection(client, "messages")));
});
test("protected attachment reads and writes require active membership", async () => {
  const target = targets[0],
    path = "profiles/" + target + "/avatar.jpg";
  await assertSucceeds(
    uploadBytes(ref(ctx(target).storage(), path), new Uint8Array([1]), {
      contentType: "image/jpeg",
    }),
  );
  await assertFails(getBytes(ref(ctx(viewer).storage(), path)));
  await assertFails(
    uploadBytes(
      ref(ctx(viewer).storage(), "chat/" + viewer + "/x.jpg"),
      new Uint8Array([1]),
      { contentType: "image/jpeg" },
    ),
  );
  await backend.doc("members/" + target).update({
    suspendedUntil: Timestamp.fromMillis(Date.now() + 3600000).toDate(),
  });
  await assertFails(getBytes(ref(ctx(target).storage(), path)));
});

test("active app admin bulk operations are distinct from moderator and viewer access", async () => {
  const imported = "+15550999000";
  for (const who of [mod, viewer, targets[2]]) {
    await assertFails(
      setDoc(doc(db(who), "members", imported), {
        role: "member",
        active: true,
      }),
    );
    await assertFails(getDocs(collection(db(who), "memberPrivate")));
  }
  await assertSucceeds(
    setDoc(doc(db(admin), "members", imported), {
      role: "member",
      active: true,
    }),
  );
  await assertSucceeds(
    setDoc(doc(db(admin), "memberPrivate", imported), {
      email: "fixture@example.invalid",
    }),
  );
  await assertSucceeds(getDocs(collection(db(admin), "memberPrivate")));
});

test("only explicit public cards with safe vocabulary are readable by viewers", async () => {
  const member = db(admin),
    limited = db(viewer);
  const safe = { published: true, role: "trainee", schedule: "apprenticeship" };
  await assertSucceeds(
    setDoc(doc(member, "publicJobSummaries", "slot-1"), safe),
  );
  await assertSucceeds(getDoc(doc(limited, "publicJobSummaries", "slot-1")));
  await assertFails(
    setDoc(doc(member, "publicJobSummaries", "slot-2"), {
      ...safe,
      contact: "private",
    }),
  );
  await backend
    .doc("publicJobSummaries/slot-2")
    .set({ ...safe, contact: "private" });
  await assertFails(getDoc(doc(limited, "publicJobSummaries", "slot-2")));
  await assertFails(setDoc(doc(limited, "publicJobSummaries", "slot-3"), safe));
  await assertFails(getDocs(collection(limited, "jobs")));
});

test("group attachment authorization follows membership, removal, suspension, restore and soft deletion", async () => {
  const author = "+15550103330",
    reader = "+15550103331";
  for (const id of [author, reader])
    await backend.doc("members/" + id).set({ active: true, role: "member" });
  const client = db(author),
    parent = doc(client, "messages", "photo-policy");
  const part = (store, i = 0) =>
    doc(store, "messages", "photo-policy", "photoParts", String(i));
  const batch = writeBatch(client),
    first = 768 * 1024;
  batch.set(parent, {
    senderPhone: author,
    createdAt: serverTimestamp(),
    deleted: false,
    photoSize: first + 1,
  });
  for (const [index, length] of [
    [0, first],
    [1, 1],
  ])
    batch.set(part(client, index), {
      index,
      bytes: Bytes.fromUint8Array(new Uint8Array(length)),
      createdAt: serverTimestamp(),
    });
  await assertSucceeds(batch.commit());
  const store = db(reader),
    fetchPart = () => getDocFromServer(part(store));
  assert.equal(
    (await assertSucceeds(fetchPart())).data().bytes.toUint8Array().length,
    first,
  );
  await assertFails(getDocFromServer(part(db(viewer))));
  await assertFails(
    getDocFromServer(part(env.unauthenticatedContext().firestore())),
  );
  await assertFails(getDocFromServer(part(db("+15550109999"))));
  await backend.doc("groupChatRestrictions/" + reader).set({ action: "mute" });
  await assertSucceeds(fetchPart());
  await backend
    .doc("groupChatRestrictions/" + reader)
    .set({ action: "removeFromChat" });
  await assertFails(fetchPart());
  await backend.doc("groupChatRestrictions/" + reader).delete();
  await assertSucceeds(fetchPart());
  await backend
    .doc("members/" + reader)
    .update({ suspendedUntil: new Date(Date.now() + 60000) });
  await assertFails(fetchPart());
  await backend.doc("members/" + reader).update({ suspendedUntil: null });
  await assertSucceeds(fetchPart());
  await assertFails(
    setDoc(doc(client, "messages", "legacy-link"), {
      senderPhone: author,
      deleted: false,
      createdAt: serverTimestamp(),
      imageURL: "https://fixture.invalid/unused",
    }),
  );
  await assertFails(
    uploadBytes(
      ref(ctx(author).storage(), "chat/" + author + "/test.jpg"),
      new Uint8Array([1]),
    ),
  );
  await assertFails(
    updateDoc(part(client), { bytes: Bytes.fromUint8Array(new Uint8Array(1)) }),
  );
  await assertSucceeds(
    updateDoc(parent, { deleted: true, imageURL: "", text: "", reactions: {} }),
  );
  await assertFails(fetchPart());
});

test("synthetic migration preserves source bytes and message identity and rehearses rollback", async () => {
  const id = "legacy-fixture",
    source = Buffer.from([255, 216, 255, 217]),
    message = backend.doc("messages/" + id);
  const legacy = {
    senderPhone: admin,
    createdAt: ServerTimestamp.now(),
    text: "fixture caption",
    deleted: false,
    reactions: {},
    imageURL: "https://fixture.invalid/synthetic-only",
  };
  await message.set(legacy);
  const before = await message.get(),
    part = message.collection("photoParts").doc("0");
  const { FieldValue } = await import("firebase-admin/firestore");
  const batch = backend.batch();
  batch.create(part, { bytes: source, index: 0, createdAt: legacy.createdAt });
  batch.update(
    message,
    { photoSize: source.length },
    { lastUpdateTime: before.updateTime },
  );
  await batch.commit();
  const migrated = await message.get();
  assert.equal(migrated.data().imageURL, legacy.imageURL);
  assert.equal(migrated.data().text, legacy.text);
  assert.deepEqual((await part.get()).data().bytes, source);
  await message.update(
    { photoSize: FieldValue.delete() },
    { lastUpdateTime: migrated.updateTime },
  );
  assert.deepEqual((await message.get()).data(), legacy);
  await assertFails(
    getDocFromServer(doc(db(admin), "messages", id, "photoParts", "0")),
  );
  assert.deepEqual((await part.get()).data().bytes, source);
});

test("stale migration or rollback cannot overwrite a concurrent member edit", async () => {
  const message = backend.doc("messages/conflict-fixture");
  await message.set({
    text: "Original caption",
    imageURL: "synthetic-existing-reference",
    createdAt: ServerTimestamp.now(),
  });
  const original = await message.get();
  await message.update({ text: "Edited caption" });
  await assert.rejects(
    message.update({ photoSize: 4 }, { lastUpdateTime: original.updateTime }),
    { code: 9 },
  );
  const revised = await message.get();
  assert.equal(revised.data().photoSize, undefined);
  await message.update(
    { photoSize: 4 },
    { lastUpdateTime: revised.updateTime },
  );
  const published = await message.get();
  await message.update({ text: "Later edit" });
  const { FieldValue } = await import("firebase-admin/firestore");
  await assert.rejects(
    message.update(
      { photoSize: FieldValue.delete() },
      { lastUpdateTime: published.updateTime },
    ),
    { code: 9 },
  );
  const result = (await message.get()).data();
  assert.equal(result.text, "Later edit");
  assert.equal(result.imageURL, "synthetic-existing-reference");
  assert.equal(result.photoSize, 4);
});
test("maximum-size group upload commits three parts; a stale sender cannot commit a partial upload", async () => {
  const sender = "+15550103340",
    client = db(sender);
  await backend.doc("members/" + sender).set({ active: true, role: "member" });
  const size = 3 * 768 * 1024,
    stride = 768 * 1024;
  function upload(id) {
    const parent = doc(client, "messages", id),
      batch = writeBatch(client);
    batch.set(parent, {
      senderPhone: sender,
      createdAt: serverTimestamp(),
      deleted: false,
      photoSize: size,
    });
    for (let offset = 0; offset < size; offset += stride) {
      const index = offset / stride,
        length = Math.min(size - offset, stride);
      batch.set(doc(parent, "photoParts", String(index)), {
        index,
        createdAt: serverTimestamp(),
        bytes: Bytes.fromUint8Array(new Uint8Array(length)),
      });
    }
    return batch;
  }
  await assertSucceeds(upload("large-fixture").commit());
  assert.equal(
    (await backend.collection("messages/large-fixture/photoParts").get()).size,
    3,
  );
  const stale = upload("stale-fixture");
  await backend
    .doc("groupChatRestrictions/" + sender)
    .set({ action: "removeFromChat" });
  await assertFails(stale.commit());
  assert.equal(
    (await backend.doc("messages/stale-fixture").get()).exists,
    false,
  );
  assert.equal(
    (await backend.collection("messages/stale-fixture/photoParts").get()).size,
    0,
  );
});

test("private legacy Storage objects survive cutover while direct SDK reads are denied", async () => {
  const path = "chat/" + admin + "/synthetic.jpg";
  const original = new Uint8Array([255, 216, 255, 217]);
  await env.withSecurityRulesDisabled(async (context) => {
    await uploadBytes(ref(context.storage(), path), original, {
      contentType: "image/jpeg",
    });
  });
  for (const who of [admin, mod, viewer]) {
    await assertFails(getBytes(ref(ctx(who).storage(), path)));
  }
  await env.withSecurityRulesDisabled(async (context) => {
    assert.deepEqual(
      new Uint8Array(await getBytes(ref(context.storage(), path))),
      original,
    );
  });
});

test("closing photo writers preserves reads and ordinary chat, and blocks old and new photo uploads", async () => {
  const phone = "+15550103990",
    client = db(phone);
  await backend.doc("members/" + phone).set({ active: true, role: "member" });
  const flags = backend.doc("releaseFlags/privatePhotos");
  await flags.set({
    writersReady: false,
    legacyRetired: false,
    moderationEnabled: true,
  });
  const base = {
    senderPhone: phone,
    deleted: false,
    text: "Fixture",
    createdAt: serverTimestamp(),
  };
  await assertSucceeds(setDoc(doc(client, "messages", "cutover-text"), base));
  await assertFails(
    setDoc(doc(client, "messages", "cutover-photo"), {
      ...base,
      photoSize: 20,
    }),
  );
  await assertFails(
    setDoc(doc(client, "messages", "cutover-old"), {
      ...base,
      imageURL: "fixture-only",
    }),
  );
  await assertFails(
    uploadBytes(
      ref(ctx(phone).storage(), "chat/" + phone + "/fixture.jpg"),
      new Uint8Array([1]),
    ),
  );
  await assertSucceeds(getDocs(collection(client, "messages")));
});
