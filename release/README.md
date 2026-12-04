# PackLink 4.1 staged Join and Chat Admin update

Extract the entire ZIP on Windows. Frontend contains the static Vercel site. Backend contains this guide, the deployable Firebase source, the exact source revision in SOURCE-COMMIT.txt and the archive file hashes in MANIFEST.sha256. Codex handles the frontend separately after backend verification. The owner runs the backend steps only in an approved release window.

## Before publishing

Use a Firebase-authorized account on the intended Windows machine. Confirm project packlink-vkstech, default Firestore database and app's existing default Storage bucket in Console. Save both active rules texts and release IDs, existing Functions revisions/settings and the prior Vercel production deployment. Compare the live policies against the 4.1 base 57c6a93ba6319445a714acf430485f7936c2c110. Stop on drift or an unverified backup. Confirm current active members have membership records accepted by the new Storage policy. Check existing Storage-to-Firestore rules lookup access, Functions region asia-south1, Gen 2 billing/API availability and deploy permissions. Stop on any request to grant IAM, change billing or enable services. The ZIP supplies no credentials.

Leave releaseFlags/selfJoin and releaseFlags/moderation absent or keep enabled and privateMediaVerified false on both. Preserve releaseFlags/chatMute and its existing records exactly. Confirm published cross-service rules with a separately approved disposable fixture before web rollout. Emulator evidence cannot attest to live lookup permissions.

## PowerShell

From the extracted root, run the preflight first. npm ci uses the Functions lockfile. Authenticate using the CLI's own sign-in if needed.

```powershell
Set-Location .\Backend
if ((node -p "process.versions.node.split('.')[0]") -ne '22') { throw 'Install Node.js 22 first' }
npm ci --prefix .\functions
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed' }
function Invoke-PackLinkFirebase {
  & npx --yes firebase-tools@13.35.1 @args
  if ($LASTEXITCODE -ne 0) { throw 'Firebase command failed; stop here' }
}
Invoke-PackLinkFirebase projects:list
```

Run each approved command separately. After each rules command compare the active release source to the packaged file. A successful CLI exit alone cannot confirm active policy.

```powershell
Invoke-PackLinkFirebase deploy --project packlink-vkstech --config .\firebase.json --only "firestore:rules"
Invoke-PackLinkFirebase deploy --project packlink-vkstech --config .\firebase.json --only "storage"
Invoke-PackLinkFirebase deploy --project packlink-vkstech --config .\firebase.json --only "functions:setManagerRole,functions:moderateMembers"
Invoke-PackLinkFirebase functions:list --project packlink-vkstech
```

Check both named callables show Node.js 22 in asia-south1. The config includes only Firestore, Storage and Functions. These selections leave Hosting, indexes, unrelated email functions and Storage objects alone. Verify the existing client retains active-member chat/photo and Jobs access and that signed-out and pending identities cannot fetch private objects through the SDK. Check the existing group mute/restore path using disposable fixtures with separate authorization. Keep the earlier web deployment until those checks pass, then release only the reviewed source commit through GitHub/Vercel and verify the worker and assets on ordinary reopen. No Play Store release is involved.

## Privacy and rollback

Existing and future 4.1 photo download tokens can bypass SDK membership checks. This package preserves the existing photo format and contains no token rotation, media migration, record writes or flag activation commands. Activating Join or broader moderation requires independent verification of the bearer-link boundary as well as the hosted member-access checks. A completed quiz grants no membership or employment verification.

On failure stop the rollout. Keep both new features closed and preserve the live mute setting. Restore the saved Vercel deployment if the web has moved. Before any new restricted identities or actions exist, verify the previous backend still matches extant user states before restoring the saved backend policies and Functions revisions. If restricted identities already exist, retain enforcement and the authorized restore callable while reconciling restrictions. Never reset audit, quotas, membership, messages, objects or URLs to roll back. Recheck active rules and ordinary active and pending access with disposable fixtures.
