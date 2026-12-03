# Interview Practice content and preview

Practice resolves the Firestore document `jobs/{jobId}/practiceContent/questions` using the actual opening's document ID. The poster or an administrator can write the set. Active candidates who marked interest can read it. If the set is missing or invalid, practice loads a role set. An optional `practiceRole` slug on the job selects that role. Without a slug, Metallizer/Metalliser titles select the Metallizer Operator sample, and other titles select packaging operations.

Set `practiceContentBaseUrl` in `js/config.js` to the HTTPS raw-content base for your own repository or another CORS-enabled host. Publish public role text at `roles/{slug}.json` relative to that base. Keep opening-specific content in Firestore. An empty base activates the bundled samples, including the public three-question Metallizer demo. The demo always uses the bundled set.

## JSON version 1

The bundled JSON files are complete examples. Use:

- `schemaVersion: 1` and a positive integer `revision`. Increment the revision when changing the question set. New revisions start a separate set of answers.
- A stable lowercase hyphenated `id` and a bilingual `title` with `hi` and `en` strings. Remote role IDs must match their filename slug.
- A `questions` array with 1–30 entries. Each needs a unique stable `id`, bilingual `prompt` and `skill`, and 1–8 bilingual `checklist` entries.
- Optional bilingual `training` text appears under that skill. Optional `audio.hi` or `audio.en` values are HTTPS audio URLs. Playback requests audio when Listen is tapped. Without audio, Listen uses an available on-device voice for the selected language.

Content validation runs before rendering or caching. Confirmed text and checklist progress is private to the signed-in candidate and opening in Firestore. Recording blobs live in this browser's IndexedDB and can be deleted from their question. Clearing browser storage removes those recordings.

## Preview in this workspace

The Firebase Hosting, Auth and Firestore emulators use the isolated `demo-packlink` project. Their startup commands are in the cloud environment startup instructions. Hosting listens on loopback port 5000, Auth on 9099 and Firestore on 8080.

1. For the signed-out preview, open `http://127.0.0.1:5000/practice-demo.html` in the browser on the cloud machine.
2. For the signed-in fixture, from `/workspace/packlink` copy the suites to the prepared dependency directory.

   ```bash
   cp tests/{workflow,rules}.test.mjs /workspace/.packlink-dev/smoke/
   cd /workspace/.packlink-dev/smoke
   PACKLINK_MANUAL_PREVIEW=1 node --test --test-name-pattern='interactive emulator preview' workflow.test.mjs
   ```

   Run the command from a graphical desktop terminal. It starts Chromium, signs in with a synthetic emulator account and opens the opening-specific practice panel. Click **Apply to this job** to see the local draft. Use a separate terminal for the automated suites. The fixture starts with fresh local demo data.

3. For automated checks, run these commands sequentially so the suites can reset the local fixture.

   ```bash
   cd /workspace/packlink
   node --test tests/practice-content.test.mjs
   cp tests/{workflow,rules}.test.mjs /workspace/.packlink-dev/smoke/
   cd /workspace/.packlink-dev/smoke
   node --test rules.test.mjs
   node --test --test-skip-pattern='interactive emulator preview' workflow.test.mjs
   ```
