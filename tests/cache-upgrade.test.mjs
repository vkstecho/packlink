import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../",import.meta.url));
const sdk = dirname(createRequire(import.meta.url).resolve("firebase/package.json"));
const shipped = "57c6a93ba6319445a714acf430485f7936c2c110";
test("a populated PackLink 4.1 worker upgrades its shell to the gated review candidate on ordinary reopen", async () => {
  let updated = false;
  const server = createServer(async (req,res) => {
    const path = new URL(req.url,"http://localhost").pathname.slice(1) || "index.html";
    try {
      const bytes = updated ? await readFile(join(root,path)) : execFileSync("git",["show",shipped+":"+path],{cwd:root,stdio:["ignore","pipe","ignore"]});
      const type = {js:"text/javascript",html:"text/html",css:"text/css",json:"application/json",png:"image/png"};
      res.writeHead(200,{"Content-Type":type[path.split(".").pop()] || "application/octet-stream",
        "Cache-Control":path.endsWith(".html") || path==="sw.js" ? "no-cache" : "public, max-age=86400"});
      res.end(bytes);
    } catch { res.writeHead(404).end(); }
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const origin = "http://127.0.0.1:"+server.address().port;
  const browser = await chromium.launch({executablePath:"/usr/bin/chromium",args:["--no-sandbox","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"]});
  try {
    const context = await browser.newContext();
    await context.route("**/*",async route => {
      const url = new URL(route.request().url());
      if (url.origin===origin) return route.continue();
      if (url.origin==="https://www.gstatic.com" && url.pathname.startsWith("/firebasejs/10.12.2/"))
        return route.fulfill({path:join(sdk,url.pathname.split("/").pop()),contentType:"text/javascript",headers:{"access-control-allow-origin":"*"}});
      return route.abort();
    });
    let page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    assert.ok(await page.evaluate(async () => !!await (await caches.open("packlink-v43")).match("/js/app.js?v=4.1-chat-mute")));
    await page.evaluate(() => localStorage.setItem("upgrade-fixture","retained"));
    updated = true;
    await page.close();
    page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith("/sw.js?v=4.1-join-review"));
    await page.reload();
    assert.equal(await page.evaluate(async () => (await caches.keys()).includes("packlink-v43")),false);
    assert.match(await page.title(),/PackLink 4\.1/);
    assert.equal(await page.evaluate(() => localStorage.getItem("upgrade-fixture")),"retained");
    await page.waitForFunction(() => !!customElements.get("packlink-vacancy"));
    const assets = await page.evaluate(async () => {
      const cache = await caches.open("packlink-v44");
      return Promise.all(["/js/app.js?v=4.1-join-review","/css/app.css?v=4.1-join-review"].map(async path => (await cache.match(path)).text()));
    });
    assert.equal(assets[0],await readFile(join(root,"js/app.js"),"utf8"));
    assert.equal(assets[1],await readFile(join(root,"css/app.css"),"utf8"));
  } finally { await browser.close(); server.close(); }
});
