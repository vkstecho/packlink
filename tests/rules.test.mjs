import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import {
  writeBatch, arrayUnion, collection, deleteDoc, doc, getDoc, getDocFromServer, getDocs, query,
  serverTimestamp, setDoc, updateDoc, where
} from "firebase/firestore";

const alice = "+15550001001";
const bob = "+15550001002";
const carol = "+15550001003";
const inactive = "+15550001004";
const projectId = "demo-packlink";
const sourceRoot = process.env.PACKLINK_SOURCE_ROOT || fileURLToPath(new URL("../", import.meta.url));
const firestorePort = Number(process.env.PACKLINK_TEST_FIRESTORE_PORT || 8080);
let env, candidate, recruiter, outsider, suspended, anonymous;

before(async () => {
  env = await initializeTestEnvironment({
    projectId,
    storage: {host:"127.0.0.1",port:9199,rules:await readFile(resolve(sourceRoot,"storage.rules"),"utf8")},
    firestore: { host: "127.0.0.1", port: firestorePort, rules: (await readFile(resolve(sourceRoot, "firestore.rules"), "utf8")).replace(/'\+\d{10,15}'/g,"'+15550001999'") }
  });
  await env.clearFirestore();
  const member = (phone) => env.authenticatedContext(phone, { phone_number: phone }).firestore();
  [candidate, recruiter, outsider, suspended] = [alice, bob, carol, inactive].map(member);
  anonymous = env.unauthenticatedContext().firestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await Promise.all([
      ...[alice, bob, carol, inactive].map((phone) => setDoc(doc(db, "members", phone), { active: phone !== inactive })),
      setDoc(doc(db, "jobs", "legacy"), { title: "Legacy operator", postedBy: bob, interested: [bob], contact: "+15550001002" }),
      setDoc(doc(db, "jobs", "seeking"), { title: "Seeking operator", postedBy: bob, jobKind: "seeking", interested: [alice] }),
      setDoc(doc(db, "dmThreads", "private"), { participants: [alice, bob], status: "accepted" }),
      setDoc(doc(db, "dmThreads", "other"), { participants: [bob, carol], status: "accepted" }),
      setDoc(doc(db, "dmMessages", "private"), { threadId: "private", senderPhone: alice, text: "fixture", createdAt: serverTimestamp() })
    ]);
  });
});
after(async () => env?.cleanup());

test("legacy interest toggles preserve other candidates and block duplicates", async () => {
  const legacy = doc(candidate, "jobs", "legacy");
  await Promise.all([
    assertSucceeds(updateDoc(legacy, { interested: arrayUnion(alice) })),
    assertSucceeds(updateDoc(doc(outsider, "jobs", "legacy"), { interested: arrayUnion(carol) })),
    assertSucceeds(updateDoc(legacy, { interested: arrayUnion(alice) }))
  ]);
  const original = (await getDocFromServer(legacy)).data().interested;
  assert.deepEqual(new Set(original), new Set([bob, alice, carol]));
  assert.equal(original.length, 3);

  // v3.8 writes the complete list when removing or adding its own interest.
  const peers = original.filter((phone) => phone !== alice);
  await assertSucceeds(updateDoc(legacy, { interested: peers }));
  assert.deepEqual((await getDocFromServer(legacy)).data().interested, peers);
  await assertFails(updateDoc(legacy, { interested: [...peers, alice, alice] }));
  const restored = [...peers, alice];
  await assertSucceeds(updateDoc(legacy, { interested: restored }));
  for (const interested of [[alice], [...restored, alice], [alice, ...peers.slice(1)], [...restored, inactive]]) {
    await assertFails(updateDoc(legacy, { interested }));
  }
  assert.deepEqual((await getDocFromServer(legacy)).data().interested, restored);
  await assertFails(updateDoc(legacy, { title: "edited by non-poster" }));
  await assertFails(updateDoc(doc(suspended, "jobs", "legacy"), { interested: arrayUnion(inactive) }));
  await assertFails(getDoc(doc(anonymous, "jobs", "legacy")));
  await assertSucceeds(updateDoc(doc(candidate, "jobs", "seeking"), { interested: [] }));
});

test("recruiter application channels are validated and legacy posts remain writable", async () => {
  const basic = { title: "Position", createdAt: serverTimestamp(), postedBy: bob };
  const application = { instructions: "Attach PDF", resumeRequired: true };
  for (const [channel, destination] of [["whatsapp", "+15550001002"], ["email", "jobs@example.com"], ["link", "https://example.com/apply"]]) {
    await assertSucceeds(setDoc(doc(recruiter, "jobs", channel), { ...basic, application: { ...application, channel, destination } }));
  }
  await assertSucceeds(updateDoc(doc(recruiter, "jobs", "legacy"), { title: "Updated legacy operator" }));
  await assertFails(setDoc(doc(recruiter, "jobs", "invalid"), {
    ...basic, application: { ...application, channel: "link", destination: "javascript:alert(1)" }
  }));
  await assertFails(setDoc(doc(recruiter, "jobs", "forged"), { ...basic, interested: [alice] }));
});

test("draft and sent timestamps are private, incremental, and candidate-only", async () => {
  const application = doc(candidate, "jobs", "legacy", "applications", alice);
  const data = { draftOpenedAt: serverTimestamp() };
  await assertFails(setDoc(doc(recruiter, "jobs", "legacy", "applications", alice), data));
  await assertFails(setDoc(doc(candidate, "jobs", "email", "applications", alice), data));
  await assertFails(setDoc(doc(candidate, "jobs", "seeking", "applications", alice), data));
  await assertFails(setDoc(application, { ...data, sentAt: serverTimestamp() }));
  await assertSucceeds(setDoc(application, data));
  assert.equal((await getDoc(application)).data().sentAt, undefined);
  await assertFails(getDoc(doc(recruiter, "jobs", "legacy", "applications", alice)));
  await assertFails(getDocs(collection(candidate, "jobs", "legacy", "applications")));
  await assertSucceeds(updateDoc(application, { sentAt: serverTimestamp() }));
  assert.ok((await getDoc(application)).data().sentAt);
  await assertFails(updateDoc(application, { sentAt: serverTimestamp() }));
  await assertFails(updateDoc(application, { draftOpenedAt: serverTimestamp() }));
});

test("DM reads and queries are confined to thread participants", async () => {
  await assertSucceeds(getDoc(doc(candidate, "dmThreads", "private")));
  await assertSucceeds(getDoc(doc(candidate, "dmMessages", "private")));
  await assertSucceeds(getDocs(query(collection(candidate, "dmThreads"), where("participants", "array-contains", alice))));
  await assertSucceeds(getDocs(query(collection(candidate, "dmMessages"), where("threadId", "==", "private"))));
  await assertSucceeds(getDoc(doc(candidate, "dmThreads", "missing")));
  await assertFails(getDoc(doc(outsider, "dmThreads", "private")));
  await assertFails(getDoc(doc(outsider, "dmMessages", "private")));
  await assertFails(getDocs(query(collection(outsider, "dmMessages"), where("threadId", "==", "private"))));
  await assertFails(getDocs(collection(candidate, "dmThreads")));
  await assertFails(getDocs(collection(candidate, "dmMessages")));
  await assertFails(getDoc(doc(suspended, "dmMessages", "private")));
  await assertFails(getDoc(doc(anonymous, "dmMessages", "private")));
  await assertFails(updateDoc(doc(candidate, "dmThreads", "private"), { participants: [alice, carol] }));
  await assertFails(updateDoc(doc(candidate, "dmMessages", "private"), { threadId: "other" }));
});

test("private practice and the original draft survive removing and re-adding interest", async () => {
  const opening = (db) => doc(db, "jobs", "practice-private", "practiceContent", "questions");
  const progress = (db, uid = alice) => collection(db, "jobs", "practice-private", "practiceProgress", uid, "answers");
  const answer = (db, uid = alice) => doc(progress(db, uid), "opening_fixture_1_first");
  const job = doc(candidate, "jobs", "practice-private");
  const draft = doc(candidate, "jobs", "practice-private", "applications", alice);
  const set = { schemaVersion: 1, revision: 1, id: "fixture", title: { en: "Practice", hi: "अभ्यास" }, questions: [{ id: "first" }] };
  const reply = { text: "Private reply", checks: [0], updatedAt: serverTimestamp() };
  await assertSucceeds(setDoc(doc(recruiter, "jobs", "practice-private"), { title: "Practice", postedBy: bob, createdAt: serverTimestamp() }));
  await assertFails(getDoc(opening(anonymous)));
  await assertFails(getDoc(opening(candidate)));
  await assertFails(setDoc(opening(candidate), set));
  await assertFails(setDoc(opening(recruiter), { ...set, schemaVersion: 2 }));
  await assertSucceeds(setDoc(opening(recruiter), set));
  await assertFails(setDoc(answer(candidate), reply));
  await assertSucceeds(updateDoc(job, { interested: arrayUnion(alice) }));
  await assertSucceeds(getDoc(opening(candidate)));
  await assertFails(getDoc(opening(outsider)));
  await assertFails(setDoc(opening(candidate), set));
  await assertFails(setDoc(answer(candidate, carol), reply));
  await assertFails(setDoc(answer(candidate), { ...reply, audio: "upload" }));
  await assertFails(setDoc(answer(candidate), { ...reply, checks: [99] }));
  await assertSucceeds(setDoc(answer(candidate), reply));
  assert.equal((await assertSucceeds(getDoc(answer(candidate)))).data().text, reply.text);
  await assertSucceeds(getDocs(progress(candidate)));

  await assertSucceeds(setDoc(draft, { draftOpenedAt: serverTimestamp() }));
  const originalDraft = (await getDocFromServer(draft)).data();
  const originalAnswer = (await getDocFromServer(answer(candidate))).data();
  await assertSucceeds(updateDoc(job, { interested: [] }));
  await assertFails(getDocFromServer(answer(candidate)));
  await assertSucceeds(updateDoc(job, { interested: [alice] }));
  assert.deepEqual((await getDocFromServer(draft)).data(), originalDraft);
  assert.deepEqual((await getDocFromServer(answer(candidate))).data(), originalAnswer);
  await assertFails(getDoc(answer(recruiter)));
  await assertFails(getDocs(progress(outsider)));
  await assertFails(getDoc(answer(anonymous)));
  await assertFails(getDocs(collection(anonymous, "members")));
  await assertFails(getDocs(collection(anonymous, "dmThreads")));
});

test("structured vacancies require an open hiring record and existing chat permission", async () => {
  const fallback = "Job opening · Reopen updated PackLink / रिक्ति देखने के लिए PackLink फिर खोलें";
  const group = {text:fallback, messageType:"vacancy", jobId:"legacy", senderPhone:alice, createdAt:serverTimestamp(), deleted:false, reactions:{}};
  const dm = {messageType:"vacancy", jobId:"legacy", senderPhone:alice, createdAt:serverTimestamp(), threadId:"private", text:fallback};
  await assertSucceeds(setDoc(doc(candidate,"messages","share"),group));
  await assertSucceeds(setDoc(doc(candidate,"dmMessages","share"),dm));
  await assertSucceeds(getDoc(doc(recruiter,"dmMessages","share")));
  await assertFails(getDoc(doc(outsider,"dmMessages","share")));
  await assertFails(setDoc(doc(candidate,"dmMessages","other-share"),{...dm,threadId:"other"}));
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(),"dmThreads","pending"),{participants:[alice,bob],status:"pending"}));
  await assertFails(setDoc(doc(candidate,"dmMessages","pending-share"),{...dm,threadId:"pending"}));
  for (const jobId of ["absent","seeking","bad/id"]) {
    await assertFails(setDoc(doc(candidate,"messages","bad-share"),{...group,jobId}));
  }
  await assertFails(setDoc(doc(candidate,"messages","extra"),{...group, contact:bob}));
  await assertFails(setDoc(doc(suspended,"messages","inactive-share"),{...group,senderPhone:inactive}));
  await assertFails(setDoc(doc(anonymous,"messages","anonymous-share"),group));
  await assertFails(updateDoc(doc(candidate,"messages","share"),{jobId:"seeking"}));
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(),"settings","chat"),{onlyAdminsCanSend:true}));
  await assertFails(setDoc(doc(candidate,"messages","restricted-share"),group));
});

test("only the configured owner delegates Firestore roles while app admins manage standard members", async () => {
  const owner = env.authenticatedContext("fixture-owner",{phone_number:"+15550001999"}).firestore();
  await assertSucceeds(updateDoc(doc(owner,"members",bob),{role:"admin"}));
  await assertSucceeds(updateDoc(doc(recruiter,"members",alice),{role:"member",name:"Updated profile"}));
  await assertSucceeds(setDoc(doc(recruiter,"members","+15550001710"),{role:"member",active:true}));
  await assertFails(updateDoc(doc(recruiter,"members",alice),{role:"admin"}));
  await assertFails(setDoc(doc(recruiter,"members","+15550001711"),{role:"admin",active:true}));
  await assertFails(updateDoc(doc(candidate,"members",alice),{role:"admin"}));
  await assertSucceeds(updateDoc(doc(owner,"members",carol),{role:"admin"}));
  await assertFails(updateDoc(doc(recruiter,"members",carol),{active:false}));
  await assertFails(deleteDoc(doc(recruiter,"members",carol)));
  await assertSucceeds(updateDoc(doc(owner,"members",carol),{role:"member"}));
});

test("group mute and immutable audit are atomic, scoped and reversible",async()=>{
  const modId="+15550001720", mod=env.authenticatedContext(modId,{phone_number:modId}).firestore();
  const target="+15550001721", member=env.authenticatedContext(target,{phone_number:target}).firestore();
  await env.withSecurityRulesDisabled(async ctx=>{
    const d=ctx.firestore();
    await setDoc(doc(d,"members",modId),{active:true,role:"chatModerator"});
    await setDoc(doc(d,"members",target),{active:true,role:"member"});
    await setDoc(doc(d,"settings","chat"),{onlyAdminsCanSend:false});
    await setDoc(doc(d,"dmThreads","mute-dm"),{participants:[target,alice],status:"accepted"});
  });
  const change=(d,actor,id,muted)=>{
    const event=doc(collection(d,"groupMuteAudit")),batch=writeBatch(d);
    batch.set(doc(d,"groupMutes",id),{muted,event:event.id});
    batch.set(event,{actor,target:id,muted,at:serverTimestamp(),reason:"Fixture"});
    return batch.commit();
  };
  await assertFails(change(mod,modId,target,true));
  await env.withSecurityRulesDisabled(ctx=>setDoc(doc(ctx.firestore(),"releaseFlags","chatMute"),{enabled:true}));
  await assertFails(change(member,target,alice,true));
  await assertFails(change(mod,modId,bob,true));
  await assertFails(change(mod,modId,"+15550001999",true));
  await assertFails(setDoc(doc(mod,"groupMutes",target),{muted:true,event:"abcdefghijklmnopqrst"}));
  await assertSucceeds(change(mod,modId,target,true));
  await assertFails(change(mod,modId,target,true));
  const message={senderPhone:target,deleted:false,reactions:{},text:"fixture",createdAt:serverTimestamp()};
  await assertFails(setDoc(doc(member,"messages","muted-post"),message));
  await assertSucceeds(getDocs(collection(member,"messages")));
  await assertSucceeds(setDoc(doc(member,"dmMessages","mute-dm-post"),{senderPhone:target,threadId:"mute-dm",text:"private fixture",createdAt:serverTimestamp()}));
  await assertFails(deleteDoc(doc(mod,"members",target)));
  await assertFails(getDocs(collection(mod,"memberPrivate")));
  await assertFails(updateDoc(doc(mod,"members",target),{role:"admin"}));
  await env.withSecurityRulesDisabled(ctx=>setDoc(doc(ctx.firestore(),"releaseFlags","chatMute"),{enabled:false}));
  await assertSucceeds(change(mod,modId,target,false));
  await assertSucceeds(setDoc(doc(member,"messages","restored-post"),message));
  const logs=await getDocs(collection(recruiter,"groupMuteAudit"));
  assert.equal(logs.size,2);
  await assertFails(deleteDoc(logs.docs[0].ref));
});

test("DM request needs recipient acceptance before a candidate can message", async () => {
  const thread = (db) => doc(db, "dmThreads", "request-test");
  const message = doc(candidate, "dmMessages", "first-reply");
  const body = {threadId: "request-test", senderPhone: alice, text: "Hello", createdAt: serverTimestamp()};
  await assertSucceeds(setDoc(thread(candidate), {participants: [alice,bob], requestedBy:alice,
    status:"pending", requestType:"message", shareMobile:false}));
  await assertFails(updateDoc(thread(candidate), {status:"accepted"}));
  await assertFails(setDoc(message,body));
  await assertSucceeds(updateDoc(thread(recruiter), {status:"accepted", shareMobile:false, updatedAt:serverTimestamp()}));
  await assertSucceeds(setDoc(message, body));
  await assertSucceeds(updateDoc(thread(candidate), {lastMessage:"Hello",updatedAt:serverTimestamp()}));
});

test("ordinary member retains the existing self-service account removal batch", async () => {
  const {writeBatch}=await import("firebase/firestore");
  const id="+15550128300", client=env.authenticatedContext(id,{phone_number:id}).firestore();
  await env.withSecurityRulesDisabled(async context=>{
    await setDoc(doc(context.firestore(),"members",id),{active:true,role:"member"});
  });
  const batch=writeBatch(client);
  for (const path of ["members","memberPrivate","accessRequests"]) batch.delete(doc(client,path,id));
  await assertSucceeds(batch.commit());
});
