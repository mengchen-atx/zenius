// Focus emulation in a task's tabs (content/focus.sys.mjs,
// modules/focus.sys.mjs, observe/grantpages.sys.mjs): spaces.emulateFocus,
// the pages that keep the real answer (G1), the switch's life (G2),
// credentials (G3) and challenge frames (G4). 127.0.0.1 and localhost are
// this file's two sites; every page is its own.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { setup } from "./lib.mjs";

let env;
let server;
/** http://127.0.0.1:<port>, the provider's site in the sign-in cases. */
let base;
/** The same server as http://localhost:<port>: another site, so another process. */
let cross;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, what, ms = 10000) => {
  for (const end = Date.now() + ms; ; ) {
    if (await fn()) return;
    assert.ok(Date.now() < end, `waited for ${what}`);
    await sleep(100);
  }
};

// A gate like issue #4's: the button enables 700 ms after the page has focus
// (hasFocus() at load, or a focus event at the window), and a blur or a
// visibilitychange to hidden starts it over.
const gate = title => `<!doctype html><meta charset=utf-8><title>${title}</title>
<button id=accept disabled>Accept</button> <input id=field>
<script>
const b = document.getElementById("accept");
const log = [];
let t = null;
const start = () => { if (t) return; t = setTimeout(() => { b.disabled = false; log.push("enabled"); }, 700); };
const stop = why => { clearTimeout(t); t = null; b.disabled = true; log.push("reset:" + why); };
if (document.hasFocus()) { log.push("hasFocusAtLoad"); start(); }
addEventListener("focus", e => { if (e.target === window) { log.push("focus:" + e.isTrusted); start(); } }, true);
addEventListener("blur", e => { if (e.target === window) { log.push("blur:" + e.isTrusted); stop("blur"); } }, true);
document.addEventListener("blur", e => { if (e.target === document) log.push("docblur:" + e.isTrusted); });
document.addEventListener("visibilitychange", () => { log.push("vis:" + document.visibilityState); if (document.hidden) stop("hidden"); });
addEventListener("pageshow", e => { if (e.persisted) { log.push("pageshow:persisted"); stop("cache"); } });
window.probe = () => ({ hasFocus: document.hasFocus(), visibility: document.visibilityState, enabled: !b.disabled, log: log.join(",") });
</script>`;

const framed = src => `<!doctype html><meta charset=utf-8><title>framed</title>
<input id=top-field><iframe id=frame src="${src}" width=300 height=100></iframe>`;
const inner = `<!doctype html><meta charset=utf-8><title>inner</title><input id=inner-field>`;

before(async () => {
  env = await setup();
  server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    // no-store keeps a page out of the back-forward cache: the cache's
    // pages, /bf/*, go without it.
    const send = body => {
      const cached = url.pathname.startsWith("/bf/");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...(cached ? {} : { "cache-control": "no-store" }) });
      res.end(body);
    };
    const redirect = to => {
      res.writeHead(302, { location: to, "cache-control": "no-store" });
      res.end();
    };
    switch (url.pathname) {
      // An authorization request: on to the provider's own sign-in page.
      case "/authorize":
        return redirect("/login");
      // The provider sends the user back to the site.
      case "/approve":
        return redirect(`${cross}/back`);
      case "/framed":
        return send(framed("/inner"));
      case "/xframed":
        return send(framed(`${cross}/inner`));
      case "/inner":
        return send(inner);
      default:
        return send(gate(url.pathname.slice(1) || "gate"));
    }
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  cross = `http://localhost:${server.address().port}`;
});

after(async () => {
  server?.close();
  await env?.close();
});

/** The page's own answers (window.probe), from its own world. */
const probe = page => env.call("dev.evalContent", { ...page.P, code: "return probe();" });
/** focus#state of the page's top document, or of its frame `i`, wherever it lives. */
const focusState = (page, frame = -1) =>
  env.chrome(
    `const top = ctx.resolvePage(arg.P).browsingContext;
     const bc = arg.frame < 0 ? top : top.children[arg.frame];
     return service.content(bc, "focus#state", {});`,
    { P: page.P, frame }
  );
const emulate = (page, enabled) => env.call("spaces.emulateFocus", { space: page.space, enabled });
const marks = page =>
  env.chrome(
    `const { grantMarks } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/observe/grantpages.sys.mjs");
     return grantMarks()[ctx.resolvePage(arg).browsingContext.browserId] ?? [];`,
    page.P
  );
const switcher = () =>
  env.chrome(
    `const { focusState } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/focus.sys.mjs");
     return { ...focusState(), shared: [...(Services.ppmm.sharedData.get("zenius:focusEmulationBrowserIds") ?? [])] };`
  );
/** An expression's value in the page's own world. */
const pageValue = (page, expr) => env.call("dev.evalContent", { ...page.P, code: `return ${expr};` });
/** The task's ownership and hold reason. */
const spaceOf = space => env.chrome(`const r = ctx.spaces.get(arg); return { ownership: r.ownership, reason: r.reason ?? null };`, space);
/** A trusted blur at the document and then the window, as Gecko sends one when the tab loses focus. */
const blurAt = page =>
  env.call("dev.evalContent", {
    ...page.P,
    privileged: true,
    code: `const w = actor.contentWindow;
           actor.document.dispatchEvent(new w.FocusEvent("blur", { view: w }));
           w.dispatchEvent(new w.FocusEvent("blur", { view: w }));
           return true;`,
  });
/** The user looks at the task's tab in the Agents Space, then goes back to where they were. */
const glance = page =>
  env.chrome(
    `const home = win.gZenWorkspaces.activeWorkspace;
     const tab = ctx.resolvePage(arg).tab;
     await win.gZenWorkspaces.changeWorkspaceWithID(ctx.spaces.agentsSpace.uuid);
     win.gBrowser.selectedTab = tab;
     await new Promise(r => setTimeout(r, 1000));
     await win.gZenWorkspaces.changeWorkspaceWithID(home);
     return true;`,
    page.P
  );

test("off, a task tab's page has no focus; on, it answers as a focused tab's in its own world and the agent's, and the gate opens", async () => {
  await env.inSpace("focus on", async page => {
    await page.goto(`${base}/gate`, { waitUntil: "load" });
    await sleep(900);
    let seen = await probe(page);
    assert.equal(seen.hasFocus, false, "a task tab is never the focused one");
    assert.equal(seen.enabled, false);
    assert.deepEqual(await emulate(page, true), { space: page.space, enabled: true });
    await sleep(900);
    seen = await probe(page);
    assert.equal(seen.hasFocus, true);
    assert.equal(seen.enabled, true, seen.log);
    assert.match(seen.log, /focus:true/, "one trusted focus at the window");
    assert.equal(await page.evaluate("document.hasFocus()"), true, "the agent's world sees the same");
    // The page sees a native function, shaped as its other natives are.
    const shape = await env.call("dev.evalContent", {
      ...page.P,
      code: `const text = (f, name) => Function.prototype.toString.call(f).replace(name, "N");
             return [text(Document.prototype.hasFocus, "hasFocus"), text(Document.prototype.getElementById, "getElementById")];`,
    });
    assert.equal(shape[0], shape[1]);
    // A new document has its focus at load, and the page's own listener,
    // added as it's parsed, hears one trusted focus once it is.
    await page.goto(`${base}/again`, { waitUntil: "load" });
    await sleep(900);
    seen = await probe(page);
    assert.equal(seen.enabled, true, seen.log);
    assert.match(seen.log, /^hasFocusAtLoad,focus:true,enabled$/);
    // Off again: the real answer, and the blur the page would hear as its
    // tab lost focus, by the time the call returns, so the gate starts over.
    assert.deepEqual(await emulate(page, false), { space: page.space, enabled: false });
    seen = await probe(page);
    assert.equal(seen.hasFocus, false);
    assert.equal(seen.enabled, false, seen.log);
    assert.match(seen.log, /,enabled,docblur:true,blur:true,reset:blur$/);
    // Off is off: no second blur at a call that changes nothing.
    await emulate(page, false);
    assert.equal((await probe(page)).log, seen.log);
  });
});

test("a realm the page makes answers the same: a fresh frame's hasFocus, borrowed", async () => {
  await env.inSpace("focus realms", async page => {
    await page.goto(`${base}/realms`, { waitUntil: "load" });
    await emulate(page, true);
    const borrowed = await env.call("dev.evalContent", {
      ...page.P,
      code: `const f = document.createElement("iframe"); document.body.append(f);
             const own = f.contentWindow.Document.prototype.hasFocus;
             const answer = own.call(document); f.remove(); return answer;`,
    });
    assert.equal(borrowed, true);
  });
});

test("frames: one answers true only while the tab's focus is in it, and a frame in another process keeps the real answer", async () => {
  await env.inSpace("focus frames", async page => {
    await page.goto(`${base}/framed`, { waitUntil: "load" });
    await emulate(page, true);
    assert.equal((await focusState(page)).hasFocus, true);
    assert.equal((await focusState(page, 0)).hasFocus, false, "the tab's focus isn't in the frame");
    await env.call("dev.evalContent", {
      ...page.P,
      privileged: true,
      code: `actor.document.getElementById("frame").contentDocument.getElementById("inner-field").focus(); return actor.document.activeElement.id;`,
    });
    assert.equal((await focusState(page, 0)).hasFocus, true, "focus moved into the frame");
    await page.goto(`${base}/xframed`, { waitUntil: "load" });
    await sleep(300);
    const remote = await focusState(page, 0);
    assert.equal(remote.applies, false);
    assert.equal(remote.hasFocus, false);
  });
});

test("G1: an authorization request's pages keep the real answer until a top document on another origin, and the site after the sign-in has it again", async () => {
  await env.inSpace("focus grants", async page => {
    await emulate(page, true);
    // The site, emulated.
    await page.goto(`${cross}/site`, { waitUntil: "load" });
    await sleep(900);
    assert.equal((await probe(page)).enabled, true);
    // A URL that holds a client_id.
    await page.goto(`${base}/consent?client_id=app&scope=read`, { waitUntil: "load" });
    await sleep(900);
    let seen = await probe(page);
    assert.equal(seen.hasFocus, false);
    assert.equal(seen.enabled, false, seen.log);
    assert.equal((await focusState(page)).grant, "authorization_request");
    // A redirect hop's: its origin is marked, and the sign-in page after it keeps the real answer.
    await page.goto(`${base}/authorize?client_id=app&redirect_uri=${encodeURIComponent(`${cross}/back`)}`, { waitUntil: "load" });
    assert.equal(await page.call("page.url"), `${base}/login`);
    assert.deepEqual(await marks(page), [base]);
    await sleep(900);
    seen = await probe(page);
    assert.equal(seen.hasFocus, false);
    assert.equal(seen.enabled, false, seen.log);
    assert.equal((await focusState(page)).grant, "marked_origin");
    // Another page of the provider: still marked.
    await page.goto(`${base}/password`, { waitUntil: "load" });
    assert.equal((await probe(page)).hasFocus, false);
    // The provider sends the user back to the site: the marks end, and the page has its focus.
    await page.goto(`${base}/approve`, { waitUntil: "load" });
    assert.equal(await page.call("page.url"), `${cross}/back`);
    assert.deepEqual(await marks(page), []);
    await sleep(900);
    seen = await probe(page);
    assert.equal(seen.hasFocus, true);
    assert.equal(seen.enabled, true, seen.log);
    // The provider's origin isn't marked any more.
    await page.goto(`${base}/later`, { waitUntil: "load" });
    assert.equal((await probe(page)).hasFocus, true);
    // A device sign-in page.
    await page.goto(`${base}/device`, { waitUntil: "load" });
    assert.equal((await probe(page)).hasFocus, false);
    assert.equal((await focusState(page)).grant, "device_login");
    // It never had the focus, so turning emulation off sends it no blur.
    await emulate(page, false);
    assert.doesNotMatch((await probe(page)).log, /blur/);
  });
});

test("G1: a page the sign-in rules list keeps the real answer wherever it's loaded from", async () => {
  await env.chrome(`Services.prefs.setStringPref("zenius.signIn.consentPages", arg); return true;`, `${base}/listed`);
  try {
    await env.inSpace("focus listed", async page => {
      await emulate(page, true);
      await page.goto(`${base}/listed`, { waitUntil: "load" });
      await sleep(300);
      assert.equal((await probe(page)).hasFocus, false);
      assert.equal((await focusState(page)).grant, "listed");
    });
  } finally {
    await env.chrome(`Services.prefs.clearUserPref("zenius.signIn.consentPages"); return true;`);
  }
});

test("G2: a hand-off turns it off, the hand back says so once, and only the agent's call turns it on again; the task's end leaves nothing", async () => {
  let space;
  await env.inSpace("focus hold", async page => {
    space = page.space;
    await page.goto(`${base}/gate`, { waitUntil: "load" });
    await emulate(page, true);
    assert.equal((await focusState(page)).applies, true);
    assert.equal((await switcher()).patched, true);
    await env.call("spaces.handOff", { space });
    assert.equal((await focusState(page)).applies, false, "the user's hold has the real answer");
    assert.equal((await probe(page)).hasFocus, false);
    // The hold ends emulation as the agent's call does: the page hears the
    // blur (the headless window never gives the tab the real focus).
    await until(async () => /docblur:true,blur:true,reset:blur$/.test((await probe(page)).log), "the blur at the hold");
    const fail = await env.fail("spaces.emulateFocus", { space, enabled: true });
    assert.equal(fail.code, "ZEN_TASK_SPACE_USER_IN_CONTROL");
    const back = await env.call("spaces.takeOver", { space });
    assert.equal(back.focusEmulationOff, true);
    assert.equal((await focusState(page)).applies, false, "off until the agent turns it on");
    assert.equal((await env.call("spaces.takeOver", { space })).focusEmulationOff, undefined, "said once");
    await emulate(page, true);
    assert.equal((await focusState(page)).applies, true);
  });
  // inSpace finished the task: nothing of the emulation is left (I4).
  assert.deepEqual(await switcher(), { patched: false, tabs: [], shared: [] });
});

test("the user glances at the task's tab and leaves it: the page hears no blur and stays shown", async () => {
  await env.inSpace("focus glance", async page => {
    await page.goto(`${base}/gate`, { waitUntil: "load" });
    // Without emulation, the glance reaches the page: the tab switcher turns
    // the tab's docShell off as the user leaves it. (A headless window isn't
    // the active one, so here the glance moves no focus and sends no blur;
    // the shield's own test sends one.)
    await glance(page);
    await sleep(2500);
    let seen = await probe(page);
    assert.match(seen.log, /vis:hidden/, seen.log);
    await page.goto(`${base}/gate`, { waitUntil: "load" });
    await emulate(page, true);
    await sleep(900);
    assert.equal((await probe(page)).enabled, true);
    await glance(page);
    await sleep(2500);
    seen = await probe(page);
    assert.equal(seen.enabled, true, seen.log);
    assert.doesNotMatch(seen.log, /blur|vis:hidden|reset/, seen.log);
    assert.equal(seen.visibility, "visible");
  });
});

test("a trusted blur at the document or the window stops at the shield while emulation applies, and reaches the page once it's off", async () => {
  await env.inSpace("focus shield", async page => {
    await page.goto(`${base}/gate`, { waitUntil: "load" });
    await emulate(page, true);
    await sleep(900);
    await blurAt(page);
    let seen = await probe(page);
    assert.equal(seen.enabled, true, seen.log);
    assert.doesNotMatch(seen.log, /blur|reset/, seen.log);
    // Off, zenius's own blur comes first (the agent's call ends emulation),
    // then the real one reaches the page too.
    await emulate(page, false);
    const blurs = log => log.match(/(^|,)blur:true/g)?.length ?? 0;
    assert.equal(blurs((await probe(page)).log), 1);
    await blurAt(page);
    seen = await probe(page);
    assert.equal(blurs(seen.log), 2, seen.log);
    assert.match(seen.log, /docblur:true,blur:true,reset:blur$/, seen.log);
  });
});

test("a page that leaves the task while the switch stays on hears the blur too", async () => {
  // Only a page the agent didn't open can be released: a tab of the user's,
  // in a Space of theirs that the agent claims and adopts it from.
  const { space, uuid } = await env.chrome(
    `const W = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/windows.sys.mjs");
     const ws = await win.gZenWorkspaces.createAndSaveWorkspace(arg.name, undefined, true);
     const tab = W.addBackgroundTab(win, ws.uuid);
     tab.linkedBrowser.fixupAndLoadURIString(arg.url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
     for (const end = Date.now() + 10000; Date.now() < end; await new Promise(r => win.setTimeout(r, 25))) {
       if (tab.linkedBrowser.currentURI?.spec === arg.url && !tab.linkedBrowser.webProgress?.isLoadingDocument) break;
     }
     ctx.spaces.refresh();
     return { space: ctx.spaces.peekUuid(ws.uuid).id, uuid: ws.uuid };`,
    { name: `focus release ${Date.now() % 100000}`, url: `${base}/gate` }
  );
  try {
    await Promise.all([env.call("spaces.claim", { space }), env.call("dev.answerClaim", { space })]);
    const [userTab] = await env.call("tabs.list", { space });
    const { label } = await env.call("pages.adopt", { space, tab: userTab.tab, as: "theirs" });
    const theirs = { space, P: { space, page: label } };
    await emulate(theirs, true);
    await sleep(900);
    assert.equal((await probe(theirs)).enabled, true);
    const id = await env.chrome(`return ctx.resolvePage(arg).browsingContext.browserId;`, theirs.P);
    await env.call("pages.release", { space, page: label });
    // The user's tab again, read by its browserId. As a background tab of
    // theirs it also goes hidden, before or after the blur.
    const released = () =>
      env.chrome(`return service.content(BrowsingContext.getCurrentTopByBrowserId(arg), "dev#evalContent", { code: "return probe();" });`, id);
    let seen = null;
    await until(async () => (seen = await released()).log.includes("docblur:true,blur:true,reset:blur"), "the blur at the release").catch(e => {
      throw new Error(`${e.message}: ${seen?.log}`);
    });
    assert.equal(seen.hasFocus, false);
    assert.equal(seen.enabled, false, seen.log);
    assert.equal(await env.chrome(`return !!ctx.spaces.get(arg).focusEmulation;`, space), true, "the task's switch stays on");
  } finally {
    await env.call("spaces.finish", { space, keep: [] }).catch(() => {});
    await env.chrome(`await win.gZenWorkspaces.removeWorkspace(arg); return true;`, uuid).catch(() => {});
  }
});

test("G3: a passkey request still waits for the user: it hands the task over, and the hold has the real answer", async () => {
  await env.inSpace("focus credentials", async page => {
    await page.goto(`${base}/gate`, { waitUntil: "load" });
    await emulate(page, true);
    await env.call("dev.evalContent", {
      ...page.P,
      code: `window.__passkey = "pending";
             navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), timeout: 4000 } })
               .then(() => { window.__passkey = "resolved"; }, e => { window.__passkey = e.name; });
             return true;`,
    });
    // zenius's passkey guard (ui/systemui) hands the task to the user before
    // the engine sees the request, emulation or not.
    await until(async () => (await spaceOf(page.space)).reason === "permission_prompt", "the hold for the passkey");
    assert.equal((await spaceOf(page.space)).ownership, "agentDelegatedToUser");
    assert.equal((await focusState(page)).applies, false, "the user's hold has the real answer");
    // The agent takes the task back before the user saw the tab: the request
    // is refused, never answered, and the hand back says emulation is off.
    const back = await env.call("spaces.takeOver", { space: page.space });
    assert.equal(back.focusEmulationOff, true);
    await until(async () => (await pageValue(page, "window.__passkey")) !== "pending", "the request's end");
    assert.equal(await pageValue(page, "window.__passkey"), "NotAllowedError");
  });
});

test("a page restored from the cache gets its focus again, as at its load", async t => {
  await env.inSpace("focus cache", async page => {
    await emulate(page, true);
    await page.goto(`${base}/bf/gate`, { waitUntil: "load" });
    await sleep(900);
    assert.equal((await probe(page)).enabled, true);
    // Gecko may still load the page afresh at Back: as the agent's goto
    // leaves it, Gecko can count that navigation's own channel as a request
    // still pending in the page and keep the page out of the cache (its
    // bfcache log; about one run of this file in seven). Nothing of zenius's
    // blocks the cache or empties it there. So the round trip goes again, up
    // to three times, only while the page misses the cache: the focus checks
    // below run once, on the page that came back from it.
    let seen = null;
    for (let trip = 1; trip <= 3 && !seen?.log.includes("pageshow:persisted"); trip++) {
      if (seen) {
        t.diagnostic(`round trip ${trip - 1}: Back loaded the page afresh (${seen.log})`);
      }
      await page.goto(`${base}/bf/next`, { waitUntil: "load" });
      // zenius has no page.goBack: the page goes back itself, as a back
      // link's history.back() does.
      await env.call("dev.evalContent", { ...page.P, code: "history.back(); return true;" });
      await until(async () => (await page.call("page.url")) === `${base}/bf/gate`, "the way back");
      await sleep(900);
      seen = await probe(page);
    }
    const log = seen.log.split(",");
    const restored = log.slice(log.lastIndexOf("pageshow:persisted"));
    assert.equal(restored[0], "pageshow:persisted", `restored from the cache within three round trips: ${seen.log}`);
    assert.ok(restored.includes("focus:true") && restored.at(-1) === "enabled", seen.log);
    assert.equal(seen.enabled, true, seen.log);
  });
});

test("G3: the engine's own check still sees a background tab: a native passkey call there fails at once, with no hand-off", async () => {
  // A wrong pass would come back as a credential: the virtual authenticator
  // answers, and holds one for the site for get().
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const cred = {
    id: randomBytes(16).toString("base64url"),
    key: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url"),
    user: randomBytes(16).toString("base64url"),
  };
  await env.inSpace("focus webauthn", async page => {
    // localhost: an IP address is no relying party.
    await page.goto(`${cross}/gate`, { waitUntil: "load" });
    await emulate(page, true);
    assert.equal((await probe(page)).hasFocus, true);
    const out = await env.chrome(
      `const ws = Cc["@mozilla.org/webauthn/service;1"].getService(Ci.nsIWebAuthnService);
       let auth = null;
       try {
         // In the try: the prefs go back even if the authenticator fails, as
         // the suite's Zen is shared.
         Services.prefs.setBoolPref("security.webauth.webauthn_enable_softtoken", true);
         Services.prefs.setBoolPref("security.webauth.webauthn_enable_usbtoken", false);
         auth = ws.addVirtualAuthenticator("ctap2", "internal", true, true, true, true);
         ws.addCredential(auth, arg.cred.id, true, "localhost", arg.cred.key, arg.cred.user, 0);
         const bc = ctx.resolvePage(arg.P).browsingContext;
         // Privileged code's navigator.credentials is the native, through
         // the Xray: the page's passkey guard isn't in the way.
         const call = code => service.content(bc, "dev#evalContent", { privileged: true, arg: arg.cred.id, code: \`
           const bytes = s => Uint8Array.from(window.atob(s.replace(/-/g, "+").replace(/_/g, "/")), ch => ch.charCodeAt(0));
           const t0 = Date.now();
           try {
             await \${code};
             return { outcome: "resolved", ms: Date.now() - t0 };
           } catch (e) {
             return { outcome: e.name, ms: Date.now() - t0 };
           }\` });
         return {
           create: await call(\`window.navigator.credentials.create({ publicKey: { challenge: new Uint8Array(32), rp: { name: "zenius" },
             user: { id: new Uint8Array(16), name: "agent", displayName: "agent" }, pubKeyCredParams: [{ type: "public-key", alg: -7 }], timeout: 4000 } })\`),
           get: await call(\`window.navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), rpId: "localhost",
             allowCredentials: [{ type: "public-key", id: bytes(arg) }], timeout: 4000 } })\`),
           ownership: ctx.spaces.get(arg.P.space).ownership,
         };
       } finally {
         if (auth !== null) ws.removeVirtualAuthenticator(auth);
         Services.prefs.clearUserPref("security.webauth.webauthn_enable_softtoken");
         Services.prefs.clearUserPref("security.webauth.webauthn_enable_usbtoken");
       }`,
      { P: page.P, cred }
    );
    for (const what of ["create", "get"]) {
      assert.equal(out[what].outcome, "NotAllowedError", `${what}: ${JSON.stringify(out[what])}`);
      assert.ok(out[what].ms < 1000, `${what} took ${out[what].ms} ms`);
    }
    assert.equal(out.ownership, "agent", "no hand-off");
    assert.equal((await spaceOf(page.space)).ownership, "agent");
  });
});

test("G3: a page-made frame's own get(), called with the top's container, hands the task over as the top's does", async () => {
  await env.inSpace("focus fresh passkey", async page => {
    await page.goto(`${base}/gate`, { waitUntil: "load" });
    await emulate(page, true);
    await env.call("dev.evalContent", {
      ...page.P,
      code: `window.__passkey = "pending";
             const f = document.createElement("iframe");
             document.body.append(f);
             const get = f.contentWindow.CredentialsContainer.prototype.get;
             get.call(navigator.credentials, { publicKey: { challenge: new Uint8Array(32), timeout: 4000 } })
               .then(() => { window.__passkey = "resolved"; }, e => { window.__passkey = e.name; });
             return true;`,
    });
    await until(async () => (await spaceOf(page.space)).reason === "permission_prompt", "the hold for the passkey");
    assert.equal((await focusState(page)).applies, false, "the user's hold has the real answer");
    await env.call("spaces.takeOver", { space: page.space });
    await until(async () => (await pageValue(page, "window.__passkey")) !== "pending", "the request's end");
    assert.equal(await pageValue(page, "window.__passkey"), "NotAllowedError");
  });
});

test("G4: a challenge provider's frame keeps the real answer", async () => {
  const hits = await env.chrome(
    `const { challengeURL } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/content/focus.sys.mjs");
     return arg.map(u => challengeURL(u));`,
    [
      "https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=checkbox",
      "https://www.google.com/recaptcha/api2/anchor?k=x",
      "https://www.recaptcha.net/recaptcha/api2/bframe?k=x",
      "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv0/0/x",
      "https://www.google.com/search?q=recaptcha",
      "https://hcaptcha.com.example.net/",
      "https://example.com/recaptcha/",
    ]
  );
  assert.deepEqual(hits, [true, true, true, true, false, false, false]);
});
