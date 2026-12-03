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
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  runTransaction,
  Timestamp,
} from "firebase/firestore";
import { ref, uploadBytes, getBytes, getDownloadURL } from "firebase/storage";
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
  await backend.doc("releaseFlags/moderation").set({enabled:true,privateMediaVerified:true});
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
  await assertSucceeds(setDoc(doc(db(owner), "releaseFlags","selfJoin"),{enabled:true,privateMediaVerified:true}));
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

test("existing phone client can post a chat JPEG; SDK reads follow current membership and group removal", async () => {
  const sender = targets[3], reader = targets[4], name = "chat/"+sender+"/fixture.jpg";
  const object = id => ref(ctx(id).storage(),name);
  const bytes = Uint8Array.from([255,216,255,217]);
  await backend.doc("members/"+reader).update({suspendedUntil:null});
  await backend.doc("members/"+sender).update({suspendedUntil:null});
  await assertSucceeds(uploadBytes(object(sender),bytes,{contentType:"image/jpeg"}));
  assert.equal(typeof await getDownloadURL(object(sender)),"string");
  const read = async () => assert.deepEqual(new Uint8Array(await getBytes(object(reader))),bytes);
  await read();
  await assertFails(getBytes(object(viewer)));
  await backend.doc("groupChatRestrictions/"+reader).set({action:"removeFromChat"});
  await assertFails(getBytes(object(reader)));
  await backend.doc("groupChatRestrictions/"+reader).delete();
  await read();
});
