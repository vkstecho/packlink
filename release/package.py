"""Build the Windows distribution from tracked bytes at a single revision."""
import hashlib
import json
import pathlib
import subprocess
import sys
import zipfile

revision, destination = sys.argv[1:]
def git(*args):
    return subprocess.check_output(["git", *args])

commit = git("rev-parse", "--verify", revision + "^{commit}").decode().strip()
files = {}
web = {"index.html", "delete-account.html", "privacy.html", "practice-demo.html",
       "sw.js", "manifest.json", "vercel.json", "CNAME"}
for path in git("ls-tree", "-r", "--name-only", commit).decode().splitlines():
    if path in web or path.startswith((".well-known/", "Assets/", "css/", "js/")) or (
            path.startswith("practice/") and path.endswith(".json")):
        target = "Frontend/" + path
    elif path in {"firestore.rules", "storage.rules", "firestore.indexes.json",
                  "functions/index.js", "functions/moderation.js",
                  "functions/package.json", "functions/package-lock.json"}:
        target = "Backend/" + path
    elif path == "release/README.md":
        target = "Backend/README.md"
    else:
        continue
    files[target] = git("show", commit + ":" + path)
config = json.loads(git("show", commit + ":firebase.json"))
files["Backend/firebase.json"] = (json.dumps({k: config[k] for k in
    ("firestore", "storage", "functions")}, indent=2) + "\n").encode()
files["Backend/SOURCE-COMMIT.txt"] = (commit + "\n").encode()
manifest = "".join(f"{hashlib.sha256(data).hexdigest()}  {path}\n"
                   for path, data in sorted(files.items()))
files["Backend/MANIFEST.sha256"] = manifest.encode()
with zipfile.ZipFile(destination, "w") as archive:
    for path, data in sorted(files.items()):
        info = zipfile.ZipInfo(path)
        info.compress_type = zipfile.ZIP_DEFLATED
        archive.writestr(info, data)
with zipfile.ZipFile(destination) as archive:
    assert archive.testzip() is None
    assert {path.split("/")[0] for path in archive.namelist()} == {"Frontend", "Backend"}
    assert all(archive.read(path) == data for path, data in files.items())
output = pathlib.Path(destination)
print(commit, len(files), output.stat().st_size, hashlib.sha256(output.read_bytes()).hexdigest())
