// All decisions, quota reservations and audit writes share the same transaction.
const DAY = 86400000;
const phonePattern = /^\+[1-9]\d{7,14}$/;
const groupActions = ["mute", "removeFromChat", "restoreChat"];
const actions = [...groupActions, "suspend", "restoreAccount"];
exports.moderate = async function moderate(
  db,
  owner,
  actor,
  input,
  Timestamp,
  ErrorType,
) {
  function reject(code, message) {
    throw new ErrorType(code, message);
  }
  const { action, targets, reason, hours } = input || {};
  if (!phonePattern.test(actor))
    reject("unauthenticated", "Phone sign-in required.");
  if (
    !actions.includes(action) ||
    !Array.isArray(targets) ||
    !targets.length ||
    targets.length > 25 ||
    targets.some((t) => typeof t !== "string" || !phonePattern.test(t)) ||
    typeof reason !== "string" ||
    !reason.trim() ||
    reason.length > 300
  )
    reject(
      "invalid-argument",
      "Choose members and enter a reason (up to 300 characters).",
    );
  if (
    action === "suspend" &&
    (!Number.isInteger(hours) || hours < 1 || hours > 168)
  )
    reject("invalid-argument", "Choose between 1 and 168 hours.");
  const ids = [...new Set(targets)];
  const review = input.reviewId
    ? db.collection("moderationReviews").doc(validateReviewId(input.reviewId))
    : null;
  function validateReviewId(id) {
    if (typeof id !== "string" || !/^[a-zA-Z0-9]{20}$/.test(id))
      reject("invalid-argument", "Invalid review.");
    return id;
  }
  const audit = db.collection("moderationAudit").doc();
  return db.runTransaction(async (tx) => {
    const profiles = db.collection("members");
    const quota = db.collection("moderationQuota").doc(actor);
    const [caller, history, ...members] = await tx.getAll(
      profiles.doc(actor),
      quota,
      ...ids.map((id) => profiles.doc(id)),
    );
    const flags = (await tx.get(db.collection("releaseFlags").doc("moderation"))).data();
    if (flags?.enabled !== true && !["restoreChat","restoreAccount"].includes(action))
      reject("failed-precondition", "New moderation actions are closed.");
    if (["suspend","removeFromChat"].includes(action) && flags?.privateMediaVerified !== true)
      reject("failed-precondition","Private media access must be verified before restricting reads.");
    const now = caller.readTime;
    const profile = caller.data() || {};
    const admin = actor === owner || profile.role === "admin";
    if (
      actor !== owner &&
      (!caller.exists ||
        profile.active !== true ||
        profile.suspendedUntil?.toMillis() > now.toMillis() ||
        (!admin && profile.role !== "chatModerator"))
    )
      reject("permission-denied", "Moderator access required.");
    if (
      ids.includes(actor) ||
      ids.includes(owner) ||
      members.some(
        (m) => !m.exists || !["member", undefined].includes(m.data().role),
      )
    )
      reject("permission-denied", "Choose ordinary members only.");
    if (flags?.enabled !== true) {
      if (input.submitForReview || review)
        reject("failed-precondition", "New moderation decisions are closed.");
      const restricted = action === "restoreChat"
        ? (await tx.getAll(...ids.map(id => db.collection("groupChatRestrictions").doc(id)))).every(s => s.exists)
        : members.every(m => m.data().suspendedUntil?.toMillis() > now.toMillis());
      if (!restricted) reject("failed-precondition","Choose currently restricted members.");
    }
    if (review) {
      if (!admin)
        reject("permission-denied", "App administrator review required.");
      const proposal = (await tx.get(review)).data();
      if (
        proposal?.status !== "pending" ||
        proposal.action !== action ||
        JSON.stringify(proposal.targets) !== JSON.stringify(ids) ||
        proposal.hours !== (hours ?? null)
      )
        reject("failed-precondition", "Review no longer matches this action.");
      tx.update(review, {
        status: "approved",
        reviewedBy: actor,
        reviewedAt: now,
      });
    }
    if (input.submitForReview === true) {
      if (review || admin)
        reject("invalid-argument", "Choose an action to review.");
      const proposal = db.collection("moderationReviews").doc();
      tx.create(proposal, {
        actor,
        targets: ids,
        action,
        hours: hours ?? null,
        at: now,
        reason: reason.trim(),
        status: "pending",
      });
      return { reviewId: proposal.id };
    }
    if (!admin && ids.length > 5)
      reject(
        "resource-exhausted",
        "Send larger actions to an app administrator for review.",
      );
    if (!admin && (action === "suspend" || action === "restoreAccount")) {
      const recent = Object.entries(history.data()?.targets || {}).filter(
        ([, time]) => time > now.toMillis() - DAY,
      );
      const times = new Map(recent);
      ids.forEach((id) => times.set(id, now.toMillis()));
      if (times.size > 5)
        reject(
          "resource-exhausted",
          "Rolling 24-hour limit reached. Ask an app administrator to review.",
        );
      tx.set(quota, { targets: Object.fromEntries(times) });
    }
    const until =
      action === "suspend"
        ? Timestamp.fromMillis(now.toMillis() + hours * 3600000)
        : null;
    for (const member of members) {
      if (groupActions.includes(action)) {
        const ref = db.collection("groupChatRestrictions").doc(member.id);
        if (action === "restoreChat") tx.delete(ref);
        else tx.set(ref, { action, actor, reason: reason.trim(), at: now });
      } else tx.update(member.ref, { suspendedUntil: until });
    }
    tx.create(audit, {
      actor,
      targets: ids,
      action,
      reason: reason.trim(),
      at: now,
      until,
    });
    return { auditId: audit.id };
  });
};
