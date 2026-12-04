# Reviewed self-join and chat moderation

## Review build

Start with an isolated demo project and synthetic phone numbers. Install the root and Functions dependencies. The browser tests expect Chromium at /usr/bin/chromium and a local static server at 127.0.0.1:5000. Run the following in separate terminals from the repository root.

```sh
python -m http.server 5000 --bind 127.0.0.1
npx firebase emulators:start --project demo-packlink --only auth,firestore,storage,functions
npm test
```

The suites share emulator state and run serially. They seed and clear demo documents. The extra interactive preview is opt-in. The tests use a synthetic owner in an in-memory copy of both rule sets. The deployed owner configuration stays authoritative.

## Data and permissions

- A phone OTP identifies the caller. A completed join creates one pending accessRequests document keyed by that phone. The transaction also serves retries. The private admin feed subscribes to these documents. Approval atomically creates standard membership and closes the pending request. The learner, fresher, vendor and professional answers carry no verification authority.
- A viewer has no members record. Public practice works signed out. Eight optional publicJobSummaries slots accept only a published flag, a role code and a schedule code. Members and pending viewers can fetch individual validated cards. Nothing copies a private job or its contact details to a card.
- Existing active members retain ordinary access. Only the configured owner assigns elevated Firestore roles. Existing admin means app admin. The new chatModerator role is assigned explicitly. Legacy manager claims and unrecognized role strings convey no app-admin or moderator authority in this milestone. No migration should infer authority from a title, spreadsheet column or display badge.
- Membership approval does not set verifiedProfile. An authorized admin can set that badge separately. A DM request requires acceptance by its recipient. The existing app-admin Excel importer uses authorized batched writes. Export requires a fresh server-authorized query of the private directory.
- PackLink has one shared group chat. Mute blocks group writes. Remove blocks group reads and writes. Restore group access clears the restriction. The moderator interface does not expose other members’ DM conversations. A restored member whose listener previously stopped can reopen the app.
- The callable accepts 1–168 hours for suspension, a reason up to 300 characters, and a maximum of 25 submitted IDs. A moderator can act on up to five selected members at once. All account-level actions share a five-distinct-target rolling 24-hour limit per moderator, including restores. A transaction checks current actor and target roles, reads the quota, writes restrictions, and appends an audit record. Expiry uses trusted time. Profile and message documents survive moderation.
- Use **Moderate group → Send for app admin review** for larger selections or an exhausted quota. The admin sees the targets, reason and requester and can approve or decline. Approval checks the proposal again inside the action transaction. Restore app access clears the deadline. App admins can read moderationAudit, including actor, targets, action, time, reason and suspension deadline. The owner and elevated roles are protected from targeting.
- Directory members can still see information available under their ordinary membership. The moderator role confers no bulk contact capability. A guarantee against copying information already delivered by the legacy directory would require a separate change to its phone-number document IDs and ordinary member access.

## Release gates and rollback

Both new entry points default closed. Only the configured owner can write the release documents. Missing fields are false. The old 4.1 pending-access request remains compatible and grants no membership.

1. Review the deployed Firestore and Storage rules, save their release IDs, and verify the owner identity, existing roles, Functions runtime, and Storage’s cross-service permission to read membership in the default Firestore database. Check the installed PWA on a supported device with an approved disposable fixture. A moderator must receive an explicit owner role assignment. There is no automatic promotion or member backfill.
2. Before the web client, stage the reviewed Firestore and Storage rules and the two asia-south1 callables setManagerRole and moderateMembers. Leave releaseFlags/moderation.enabled, releaseFlags/moderation.privateMediaVerified, releaseFlags/selfJoin.enabled and releaseFlags/selfJoin.privateMediaVerified false. The web shell, JS, demo stylesheet reference and worker share a new cache revision. Neither the Play Store package nor photo records need updating.
3. Storage SDK authorization checks the caller’s current membership and suspension, plus group restrictions for chat objects. Active readers and senders keep the 4.1 chat path and photo format. Previously distributed bearer URLs, future bearer URLs minted by the 4.1 writer, cached responses and saved copies are separate. Firestore membership cannot revoke them. The media flag is an owner attestation, not a verification service. Leave it false while this gap remains. No token retirement or migration is part of the draft.
4. Live group mute and its audited restore keep their existing Firestore batch and chatMute gate. The new callable cannot create or lift a live mute. Preserve the existing chatMute configuration. New group removals and app suspensions also require moderation.privateMediaVerified. New self-join requires both selfJoin fields. The no-login demo remains available with both features closed. Full activation requires an independently verified solution for bearer-link delivery, or an isolated pre-approval identity flow with a proven media boundary.
5. To roll back, close new actions and joins first. Existing restrictions remain enforced and authorized actors can restore actual restricted targets through the callable. Keep trusted membership rules, audit history, quotas, pending requests and a restore-capable backend/UI until restrictions are reconciled. Re-enable neither phone-only Storage reads nor unrestricted elevated-role writes as a rollback. Keep the previous 4.1 shell available for web rollback.

## Verification boundary

Local tests use synthetic identities, the Auth/Firestore/Functions/Storage emulators and Chromium. They do not establish live IAM, real SMS delivery, physical-device installation, production CDN refresh or revocation of previously shared links.
