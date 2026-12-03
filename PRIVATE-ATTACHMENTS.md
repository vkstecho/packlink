# Group chat photos

## Inventory and delivery

The original group photo flow in js/app.js uploaded the image to chat/{senderPhone}/{filename}, called getDownloadURL, and persisted the result in messages/{messageId}.imageURL. The message renderer assigned the value to an inline image and the full-screen viewer reused it. The service worker handles same-origin resources only. DMs have text messages and no private attachment uploader. Profile avatars use members.photoURL; job poster logos, résumé exports and practice recordings have separate paths. This change covers only group chat photos.

A new photo is normalized to JPEG by the existing canvas encoder. One Firestore batch creates the message and up to three immutable photoParts documents, each at most 768 KiB. New normalized images use at most 2.25 MiB per atomic post. The encoder retries at a smaller size when needed. The reader supports migrated originals under the previous 5 MiB ceiling (up to seven parts). The message stores its byte count. Its ID plus document index identifies the bytes. This keeps private bytes out of chat-list snapshots and avoids issuing a Storage bearer URL. Opening a photo costs one server read for the parent and one per part. Compare staging latency and Firestore storage, bandwidth and operation costs at representative sizes before release.

**View photo** fetches the parent and individual parts from the server on every open. Each read requires active membership, current access to PackLink’s shared group, and a live parent message. A mute preserves reading. Group removal, suspension and soft deletion prevent fresh retrieval. Part creation time must match the parent, so reusing a deleted parent ID cannot expose old parts. The image viewer uses a browser-local blob URL and releases it after decoding. Previously delivered bytes, screenshots and offline copies are outside access revocation.

The client displays a migration placeholder for legacy imageURL records. The rule changes close direct client Storage access to the old chat prefix and reject new group messages carrying imageURL. Existing out-of-band bearer URLs may still work. The new rules do not invalidate them.

## Reversible migration rehearsal

The test in tests/join-rules.test.mjs uses an inert fixture URL, synthetic bytes and a loopback demo database. It checks the original bytes, keeps the message ID and caption, restores the prior message fields with a version precondition, and verifies the retained parts are inaccessible after rollback. The browser suite uses an actual canvas-generated JPEG. Only the 4.0 browser compatibility check follows an intercepted loopback fixture path. The candidate fetches authenticated parts.

The current procedure keeps the original imageURL in place during the dual-reader window. See [Phased rollout on the existing project](PHOTO-ROLLOUT.md) for the authoritative order, fixture isolation, write pause, rollback boundaries and separate irreversible retirement decision.

## Local evidence

The final serial emulator run passed 32 automated tests, with zero failures and one skipped interactive preview. Chromium uploaded a synthetic JPEG through the group composer and decoded it through View photo. Rules tests covered two-part retrieval, muted and removed readers, suspended and restored accounts, outsiders, deleted messages, immutable parts, legacy Storage denial and preserved source bytes. A 2.25 MiB upload committed all three parts, and removal before commit left no message or partial upload. The original onboarding, role, moderation, Jobs, Readiness, Practice and application suites also passed. Hosted billing, latency, cache behavior, installed clients and retirement of a previously issued cloud link remain unverified.
