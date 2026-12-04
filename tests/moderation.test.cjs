const { test } = require("node:test");
const assert = require("node:assert/strict");
const { moderate } = require("../functions/moderation");
const owner = "+15550100000",
  admin = "+15550100001",
  mod = "+15550100002";
const ids = Array.from({ length: 7 }, (_, i) => "+1555010001" + i);
const day = 86400000;
function fixture() {
  let time = 100 * day,
    next = 0;
  const state = new Map([["releaseFlags/moderation",{enabled:true,privateMediaVerified:true}]]);
  for (const [phone, role] of [
    [admin, "admin"],
    [mod, "chatModerator"],
    ...ids.map((id) => [id, "member"]),
  ])
    state.set("members/" + phone, { role, active: true });
  const stamp = (ms) => ({ toMillis: () => ms });
  const db = {
    collection: (name) => ({
      doc: (id = (++next).toString().padStart(20, "0")) => ({
        id,
        path: name + "/" + id,
      }),
    }),
    runTransaction: async (fn) => {
      const read = (ref) => ({
        ref,
        id: ref.id,
        exists: state.has(ref.path),
        data: () => state.get(ref.path),
        readTime: stamp(time),
      });
      const writes = [];
      const tx = {
        get: read,
        getAll: (...refs) => refs.map(read),
        set: (ref, val) => writes.push(() => state.set(ref.path, val)),
        update: (ref, val) =>
          writes.push(() =>
            state.set(ref.path, { ...state.get(ref.path), ...val }),
          ),
        create: (ref, val) => writes.push(() => state.set(ref.path, val)),
        delete: (ref) => writes.push(() => state.delete(ref.path)),
      };
      const result = await fn(tx);
      writes.forEach((write) => write());
      return result;
    },
  };
  class Failure extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }
  return {
    state,
    advance: (ms) => {
      time += ms;
    },
    run: (actor, targets, action = "suspend", extra = {}) =>
      moderate(
        db,
        owner,
        actor,
        { action, targets, hours: 1, reason: "Review fixture", ...extra },
        { now: () => stamp(time), fromMillis: stamp },
        Failure,
      ),
  };
}
test("duplicates and restore retain rolling quota until expiry", async () => {
  const f = fixture();
  await f.run(mod, [ids[0], ids[0]]);
  await f.run(mod, ids.slice(0, 5));
  await f.run(mod, [ids[0]], "restoreAccount");
  assert.equal(f.state.get("members/" + ids[0]).suspendedUntil, null);
  await assert.rejects(f.run(mod, [ids[5]]), { code: "resource-exhausted" });
  f.advance(day);
  await f.run(mod, [ids[5]]);
});
test("ordinary users, elevated targets, invalid duration, destruction and oversize selection denied", async () => {
  const f = fixture();
  for (const target of [owner, admin, mod])
    await assert.rejects(f.run(mod, [target]));
  await assert.rejects(f.run(ids[1], [ids[0]]));
  for (const hours of [0, -1, 169, null])
    await assert.rejects(f.run(mod, [ids[0]], "suspend", { hours }));
  await assert.rejects(f.run(mod, [ids[0]], "delete"));
  await assert.rejects(f.run(mod, Array(26).fill(ids[0])));
  assert.equal(
    [...f.state.keys()].filter((k) => k.startsWith("moderationAudit")).length,
    0,
  );
});
test("group mute, remove and restore are scoped to group and audited", async () => {
  const f = fixture();
  for (const action of ["removeFromChat"]) {
    await f.run(mod, [ids[1]], action);
    assert.equal(f.state.get("groupChatRestrictions/" + ids[1]).action, action);
  }
  await f.run(mod, [ids[1]], "restoreChat");
  assert.equal(f.state.has("groupChatRestrictions/" + ids[1]), false);
  assert.deepEqual(f.state.get("members/" + ids[1]), {
    role: "member",
    active: true,
  });
  assert.equal(
    [...f.state.keys()].filter((k) => k.startsWith("moderationAudit")).length,
    2,
  );
});
test("bounded larger action needs app administrator review and cannot be replayed", async () => {
  const f = fixture(),
    targets = ids.slice(0, 6);
  await assert.rejects(f.run(mod, targets));
  const { reviewId } = await f.run(mod, targets, "suspend", {
    submitForReview: true,
  });
  await assert.rejects(f.run(mod, targets, "suspend", { reviewId }));
  await assert.rejects(
    f.run(admin, targets.slice(0, 4), "suspend", { reviewId }),
  );
  await f.run(admin, targets, "suspend", { reviewId });
  await assert.rejects(f.run(admin, targets, "suspend", { reviewId }));
});

test("restoring other accounts uses the same rolling limit as suspension", async () => {
  const f = fixture();
  await f.run(mod, ids.slice(0, 5), "restoreAccount");
  await assert.rejects(f.run(mod, [ids[5]], "suspend"), {
    code: "resource-exhausted",
  });
  await f.run(admin, [ids[5]], "restoreAccount");
});

test("closing the gate denies new restrictions and permits audited restore", async () => {
  const f = fixture();
  await f.run(mod,[ids[0]],"removeFromChat");
  f.state.delete("releaseFlags/moderation");
  await assert.rejects(f.run(mod,[ids[1]],"removeFromChat"),{code:"failed-precondition"});
  await f.run(mod,[ids[0]],"restoreChat");
  assert.equal(f.state.has("groupChatRestrictions/"+ids[0]),false);
});

test("mute-only rollout keeps read restrictions closed pending private media evidence", async () => {
  const f = fixture();
  f.state.set("releaseFlags/moderation",{enabled:true});
  await assert.rejects(f.run(mod,[ids[0]],"mute"),{code:"invalid-argument"});
  for (const action of ["suspend","removeFromChat"]) {
    await assert.rejects(f.run(mod,[ids[0]],action),{code:"failed-precondition"});
  }
});
