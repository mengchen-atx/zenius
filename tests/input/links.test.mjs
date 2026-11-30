// An agent's click on a link with modifiers held (input/links.sys.mjs).
// Whatever Firefox or Zen would open for it (a tab, a window, Zen's Glance,
// split view or little window), the link opens as a new page of the task,
// in the background, listed in the receipt's popups, and the user's
// windows, tabs and focus stay as they were, with no window raised. From
// the agent's tab, Zen's other messages go nowhere (its Escape closed the
// Glance the user had open), unknown names too; from the user's own tab, or
// while they hold the task, they reach Zen. And the actors and names zenius
// knows are pinned to this Zen's: a Zen whose link handler, its class, its
// receiveMessage or its message names change fails here, so moving
// TESTED_ZEN finds it.
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { openHarness } from "./harness.mjs";

let h;
let task;
const opened = [];
const track = page => (opened.push(page), page);

before(async () => {
  h = await openHarness("links");
  task = await h.taskSpace("input links");
});

afterEach(async () => {
  while (opened.length) {
    await opened.pop().close().catch(() => {});
  }
});

after(async () => {
  await h?.finish();
});

const LINKS = "chrome://userscripts/content/zenius/input/links.sys.mjs";
const chrome = (code, arg) => h.call("dev.evalChrome", { code, arg });
const guardStats = () => chrome("return ChromeUtils.importESModule(arg).linkGuardStats();", LINKS);
const homePage = async () => track(await h.newPageAt(task, `${h.baseUrl}/?run=links-${Date.now()}`));
const ACCEL = process.platform === "darwin" ? "Meta" : "Control";

/** A link at the page's top left, replacing the last one. */
const putLink = (page, href) =>
  page.evaluate(href => {
    document.getElementById("mod")?.remove();
    const a = document.createElement("a");
    a.id = "mod";
    a.href = href;
    a.textContent = "a link";
    a.style.cssText = "position:fixed;left:10px;top:10px;z-index:1000;padding:8px;background:white";
    document.body.append(a);
  }, href);

/**
 * What the user sees (dev.viewState: the active window, and each window's
 * selected tab, Space and focused element), plus every window with its tabs
 * in every Space and whether a Glance is open in it, so that a tab, window
 * or Glance opened outside the task shows too.
 */
async function userView() {
  const view = await h.call("dev.viewState");
  view.allWindows = await chrome(`return [...Services.wm.getEnumerator(null)].map(w => ({
    type: w.document.documentElement.getAttribute("windowtype"),
    tabs: w.gBrowser
      ? [...(w.gZenWorkspaces?.workspaceEnabled ? w.gZenWorkspaces.allStoredTabs : w.gBrowser.tabs)]
          .filter(t => !t.closing)
          .map(t => t.linkedBrowser?.browserId ?? null)
      : null,
    glance: !!w.document.querySelector("[zen-glance-tab]"),
  }));`);
  return view;
}

/**
 * Counts calls to every browser window's focus(), which raises Zen over the
 * app the user is in (I1). Firefox's openLinkIn calls it on the window it
 * loads in, even for a tab in the background. Returns the calls' callers
 * once stopped; the spy calls the real focus meanwhile.
 */
async function spyOnWindowFocus() {
  await chrome(`
    for (const w of Services.wm.getEnumerator("navigator:browser")) {
      if (w.__zenLinksFocusSpy) continue;
      const own = Object.getOwnPropertyDescriptor(w, "focus");
      const real = w.focus;
      const calls = [];
      w.__zenLinksFocusSpy = { own, calls };
      w.focus = function (...args) {
        calls.push(new Error().stack.split("\\n").slice(1, 4).join(" < "));
        return real.apply(this, args);
      };
    }
    return true;`);
  return () =>
    chrome(`
      const calls = [];
      for (const w of Services.wm.getEnumerator("navigator:browser")) {
        const spy = w.__zenLinksFocusSpy;
        if (!spy) continue;
        if (spy.own) Object.defineProperty(w, "focus", spy.own);
        else delete w.focus;
        delete w.__zenLinksFocusSpy;
        calls.push(...spy.calls);
      }
      return calls;`);
}

test("the link handlers zenius guards are this Zen's, with the classes and message names it knows, as browser.health reports them", async () => {
  const r = await chrome(
    String.raw`
      const { LINK_ACTORS, linkGuardStats } = ChromeUtils.importESModule(arg);
      const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
      const read = spec => {
        let stream = null;
        try {
          stream = NetUtil.newChannel({ uri: spec, loadUsingSystemPrincipal: true }).open();
          return NetUtil.readInputStreamToString(stream, stream.available(), { charset: "UTF-8" });
        } catch {
          return null;
        } finally {
          stream?.close();
        }
      };
      const names = (text, re) => [...new Set([...text.matchAll(re)].map(m => m[1]))].sort();
      const actors = {};
      for (const [name, t] of Object.entries(LINK_ACTORS)) {
        const parent = read(t.parentModule);
        if (parent === null) {
          actors[name] = null;
          continue;
        }
        const child = read(t.childModule);
        let Class = null;
        try {
          Class = ChromeUtils.importESModule(t.parentModule)[t.parentClass];
        } catch {}
        actors[name] = {
          parentClass: typeof Class === "function",
          ownReceiveMessage: !!Class && Object.hasOwn(Class.prototype, "receiveMessage"),
          // The names its receiveMessage's switch handles, and every
          // "Actor:Message" string its child has: the messages it sends.
          handled: names(parent, /case\s+"([A-Z]\w*:\w+)"/g),
          sent: child === null ? null : names(child, /"([A-Z]\w*:\w+)"/g),
          known: Object.keys(t.messages).sort(),
          opensLinks: /whereToOpenLink\(/.test(parent) && /openLinkIn\(/.test(parent),
        };
      }
      return { stats: linkGuardStats(), actors };`,
    LINKS
  );
  const zen = Object.keys(r.actors).filter(name => name.startsWith("Zen") && r.actors[name]);
  assert.equal(
    zen.length,
    1,
    `this Zen's link handler is one of ZenContentHandler (1.25b) and ZenGlance (1.24.x); found ${JSON.stringify(zen)}. A Zen that replaced it needs its own entry in LINK_ACTORS (input/links.sys.mjs)`
  );
  assert.deepEqual([...r.stats.guarded].sort(), ["ClickHandler", zen[0]].sort(), "the guards are on Firefox's handler and this Zen's");
  for (const name of [zen[0], "ClickHandler"]) {
    const a = r.actors[name];
    const why = `${name} changed: check LINK_ACTORS (input/links.sys.mjs) against it before moving TESTED_ZEN`;
    assert.ok(a.parentClass, `${why}: no ${name}Parent class`);
    assert.ok(a.ownReceiveMessage, `${why}: its parent has no receiveMessage of its own`);
    assert.deepEqual(a.handled, a.known, `${why}: the names its parent handles`);
    assert.deepEqual(a.sent, a.known, `${why}: the names its child sends`);
  }
  assert.ok(r.actors.ClickHandler.opensLinks, "ClickHandlerParent no longer opens links through whereToOpenLink and openLinkIn: check the guard's \"click\" rule");
  // What zenius doctor reads, to warn when one of the two is missing.
  const { links } = await h.call("browser.health");
  assert.deepEqual(links, { guarded: r.stats.guarded, zenHandler: zen[0], clickHandler: true }, "browser.health's links");
});

// Each path a held modifier takes, on either Zen: Zen's handler (1.25b:
// Shift a Glance, Alt a split view, Ctrl+Alt a little window; 1.24.x: Alt a
// Glance) or Firefox's (the accel key a tab, Shift a window).
const COMBOS = [["Shift"], ["Alt"], [ACCEL, "Alt"], ["Shift", "Alt"], [ACCEL], ["Shift", ACCEL]];

test("a click on a link with modifiers held opens it as a new page of the task, whatever Firefox or Zen would open, and leaves the user's view alone", { timeout: 120_000 }, async () => {
  const page = await homePage();
  const url = await page.url();
  const labels = async () => (await h.call("pages.list", { space: task.spaceId })).map(p => p.label);
  const pagesBefore = await labels();
  const statsBefore = await guardStats();
  const before = await userView();
  const focusCalls = await spyOnWindowFocus();
  try {
    for (const keys of COMBOS) {
      const what = keys.join("+");
      const href = `${h.baseUrl}/?via=${what}-${Date.now()}`;
      await putLink(page, href);
      for (const key of keys) {
        await page.keyboard.down(key);
      }
      let receipt;
      try {
        receipt = await page.click("#mod");
      } finally {
        for (const key of [...keys].reverse()) {
          await page.keyboard.up(key).catch(() => {});
        }
      }
      assert.equal(receipt.popups?.length, 1, `${what}: the receipt lists the new page: ${JSON.stringify(receipt)}`);
      const popup = track(task.page(receipt.popups[0].label));
      assert.equal(await popup.url(), href, `${what}: on the link's URL`);
      assert.equal(await popup.evaluate(() => window.opener === null), true, `${what}: no opener, as for a user's middle click`);
      assert.equal(await page.url(), url, `${what}: the page itself didn't navigate`);
      // I1: nothing changed for the user but the task's new, unselected tab.
      const newTab = await chrome("return ctx.resolvePage(arg).browser.browserId", { space: task.spaceId, page: popup.label });
      const after = await userView();
      for (const w of after.allWindows) {
        w.tabs = w.tabs?.filter(id => id !== newTab) ?? null;
      }
      assert.deepEqual(after, before, `${what}: I1: the user's view changed`);
      await popup.close();
      opened.pop();
    }
    assert.deepEqual(await labels(), pagesBefore, "nothing else joined the task");
    assert.deepEqual(await focusCalls(), [], "a click with modifiers raised a Zen window (its focus() was called)");
    const stats = await guardStats();
    assert.equal(stats.opened - statsBefore.opened, COMBOS.length, "each link opened through the guards, not Firefox's or Zen's own handling");
  } finally {
    await focusCalls().catch(() => {});
  }
});

test("the agent's Escape in its page leaves the Glance the user has open", { timeout: 60_000 }, async () => {
  const page = await homePage();
  const where = { space: page.spaceId, page: page.label };
  const glanceOpen = () => chrome(`return !!ctx.resolvePage(arg).browser.ownerDocument.querySelector("[zen-glance-tab]");`, where);
  const statsBefore = await guardStats();
  // The user's Glance, as their own click would open it, over the tab they're on.
  await chrome(
    `const win = ctx.resolvePage(arg).browser.ownerDocument.defaultView;
     const url = Services.io.newURI(arg.url);
     win.gZenGlanceManager.openGlance({ url: arg.url, triggeringPrincipal: Services.scriptSecurityManager.createContentPrincipal(url, {}) });
     return true;`,
    { ...where, url: `${h.baseUrl}/?glance=${Date.now()}` }
  );
  try {
    await h.until(glanceOpen, "the user's Glance opened");
    await page.keyboard.press("Escape");
    await h.sleep(500);
    assert.equal(await glanceOpen(), true, "the agent's Escape closed the user's Glance");
    const stats = await guardStats();
    const closes = Object.entries(stats.dropped)
      .filter(([name]) => name.endsWith(":CloseGlance"))
      .reduce((n, [name, count]) => n + count - (statsBefore.dropped[name] ?? 0), 0);
    assert.equal(closes, 1, `the guard dropped Zen's CloseGlance: ${JSON.stringify(stats.dropped)}`);
  } finally {
    // As the user's own close does it (Zen's cmd_zenGlanceClose), animation
    // and all: with noAnimation Zen keeps the Glance's tab, selected. It
    // refuses a close while the opening still runs, so again if it's open.
    for (let i = 0; i < 3 && (await glanceOpen().catch(() => false)); i++) {
      await chrome(
        `ctx.resolvePage(arg).browser.ownerDocument.defaultView.gZenGlanceManager.closeGlance({ onTabClose: true });
         return true;`,
        where
      ).catch(() => {});
      await h.until(async () => !(await glanceOpen()), "the user's Glance closed again", 3000).catch(() => {});
    }
  }
});

/**
 * One message to this Zen's link handler, as its child would send it from
 * the agent's tab or the user's selected one, with the Glance manager's
 * openGlance and closeGlance counted instead of run: which of them it
 * reached, and the guard's drops after.
 */
const sendToZen = (page, from, message) =>
  chrome(
    String.raw`
      const { LINK_ACTORS, linkGuardStats } = ChromeUtils.importESModule(arg.LINKS);
      // This build's handler, by which of Zen's two modules it has.
      let name = null;
      let Class = null;
      for (const [n, t] of Object.entries(LINK_ACTORS).filter(([n]) => n.startsWith("Zen"))) {
        try {
          Class = ChromeUtils.importESModule(t.parentModule)[t.parentClass];
          name = n;
          break;
        } catch {}
      }
      if (!Class) {
        throw new Error("this Zen has neither of Zen's link handlers");
      }
      const agent = ctx.resolvePage(arg).browser;
      const win = agent.ownerDocument.defaultView;
      const browser = arg.from === "agent" ? agent : win.gBrowser.selectedBrowser;
      if (arg.from !== "agent" && ctx.service.isTaskBrowserId(browser.browserId)) {
        throw new Error("the window shows a task's tab, not the user's");
      }
      // The actor as Gecko makes it, with the class's own methods
      // (1.24.x's OpenGlance calls this.openGlance), for this tab.
      const actor = Object.create(Class.prototype, {
        browsingContext: { value: { top: { embedderElement: browser }, topChromeWindow: win } },
        manager: { value: browser.browsingContext.currentWindowGlobal },
      });
      const gm = win.gZenGlanceManager;
      const reached = [];
      const undo = ["openGlance", "closeGlance"].map(m => {
        const own = Object.getOwnPropertyDescriptor(gm, m);
        gm[m] = () => {
          reached.push(m);
          return Promise.resolve(null);
        };
        return () => (own ? Object.defineProperty(gm, m, own) : delete gm[m]);
      });
      try {
        await Class.prototype.receiveMessage.call(actor, {
          name: name + ":" + arg.message,
          data: { url: arg.url, triggeringPrincipal: browser.contentPrincipal },
        });
      } finally {
        undo.forEach(f => f());
      }
      return { name, reached, dropped: linkGuardStats().dropped };`,
    { LINKS, space: page.spaceId, page: page.label, from, message, url: `${h.baseUrl}/?sent=${Date.now()}` }
  );

test("Zen's messages from the agent's tab go nowhere, unknown names too; from the user's tab, and while the user holds the task, they reach Zen", { timeout: 60_000 }, async () => {
  const page = await homePage();
  const unknown = await sendToZen(page, "agent", "SomethingNew");
  assert.deepEqual(unknown.reached, [], "an unknown message from the agent's tab reached the Glance");
  assert.equal(unknown.dropped[`${unknown.name}:SomethingNew`], 1, "the guard dropped the unknown message");
  assert.deepEqual((await sendToZen(page, "agent", "CloseGlance")).reached, [], "the agent's CloseGlance reached the Glance");
  assert.deepEqual((await sendToZen(page, "user", "CloseGlance")).reached, ["closeGlance"], "the user's own CloseGlance didn't reach the Glance");
  assert.deepEqual((await sendToZen(page, "user", "OpenGlance")).reached, ["openGlance"], "the user's own OpenGlance didn't reach the Glance");
  // While the user holds the task, their clicks in its page are theirs.
  await h.call("spaces.handOff", { space: page.spaceId });
  try {
    await h.until(
      async () => (await chrome("return ctx.service.spaces.peek(arg)?.ownership ?? null;", page.spaceId)) !== "agent",
      "the task, the user's"
    );
    assert.deepEqual((await sendToZen(page, "agent", "OpenGlance")).reached, ["openGlance"], "during the user's hold, Zen's Glance didn't get their click");
  } finally {
    await h.call("spaces.takeOver", { space: page.spaceId }).catch(() => {});
    await h
      .until(async () => (await chrome("return ctx.service.spaces.peek(arg)?.ownership ?? null;", page.spaceId)) === "agent", "the task, the agent's again")
      .catch(() => {});
  }
});
