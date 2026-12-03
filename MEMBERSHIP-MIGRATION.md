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

## Staged migration and rollback

Follow [the phased photo rollout](PHOTO-ROLLOUT.md) for the current release gates and cutover order on the existing project.

1. Keep releaseFlags/selfJoin absent or disabled. Inventory legacy active flags, elevated roles, fixed owner configuration, authorization rules, and private attachment delivery in an approved staging copy. Preserve the branch’s private feed and audit documents. No membership or role backfill is required for ordinary members.
2. Exercise both rule sets and the moderation callable together in staging. Verify Storage-to-Firestore authorization with staging IAM and the supported Functions runtime. The legacy app stores Firebase download URLs for attachments and avatars. Previously issued bearer URLs can outlive a membership change. Inventory them and validate an authenticated media delivery and token retirement plan before representing revocation as complete. Preserve the underlying files.
3. Validate both a previously installed client and a clean browser, admin workbook round-trips, real-device OTP, viewers, all elevated roles, and a suspension during an open chat. Account for old persistent browser caches and already-downloaded media. Check that the owner and active admins see the same deduplicated join feed. Phone push requires separately approved delivery infrastructure. This milestone uses the in-app feed.
4. Any production rollout requires a separate owner decision. Stage restrictive Storage and Firestore rules and the callable before the client, with self-join still closed. Validate approved hosted behavior, then let the owner explicitly enable self-join.
5. To halt joins, disable the flag first. If moderation needs rollback, disable its entry point and callable while retaining enforcement of existing restrictions. Use an authorized admin restore or allow timed restrictions to expire. Keep pending viewers outside members, and retain join requests, audit records and quota history. A client rollback must retain the restrictive rules. Restoring the old phone-only Storage rules would reopen private files.

## Review evidence

The final serial run completed 28 automated tests with zero failures. The optional interactive preview was skipped. Chromium exercised landing, bilingual demo, emulator OTP, self-join, viewer cards, private admin feed, approval, Excel upload and download, chat send, group removal and restoration, and account suspension and restoration through the moderation callable running under Node 20. The Jobs suite covered Readiness, Practice, application drafts, contact channels and résumé export. Firestore and Storage emulator cases used synthetic identities. With four distinct targets already counted, two concurrent requests for different targets yielded one success and one quota rejection.

These checks used local SDK assets and the test copy of SheetJS 0.20.3. Production IAM, previously distributed token URLs, CDN delivery, real SMS, installed mobile clients and OS-level push were outside this run.

The follow-up group photo remediation, reversible migration rehearsal and synthetic staging checklist are documented in [Private attachments](PRIVATE-ATTACHMENTS.md).
