// The update prompt's Quit and update, for real: the UI suite
// (tests/ux/updateprompt.test.mjs) stubs the quit. Here the click quits Zen
// by itself, as the app menu's Quit does, and leaves the waiter's marker.
// Zen saves its session as at any quit, so its next start, with Zen's
// default browser.startup.page 3 (the dev profile's is 0), brings back a tab
// opened just before the click, which only that quit's save can hold.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setup, sleep } from "./lib.mjs";

const VERSION = "99.0.0"; // newer than any runtime
let h;
let home;

before(async () => {
  h = await setup();
  home = await h.chrome(`return service.paths.home;`);
});
after(async () => {
  await h
    ?.chrome(
      `for (const name of ["pending.json", "prompted.json", "quit.json"]) {
         await IOUtils.remove(PathUtils.join(arg, "update", name), { ignoreAbsent: true });
       }
       // The dev profile's value again, for the test files after this one.
       Services.prefs.setIntPref("browser.startup.page", 0);
       return true;`,
      home
    )
    .catch(() => {});
  await h?.close();
});

const anyTabAt = u =>
  h.chrome(
    `const { allTabs } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/windows.sys.mjs");
     return [...allTabs()].some(t => t.linkedBrowser.currentURI.spec === arg);`,
    u
  );
/** Whether this instance's dev Zen runs: zen-dev.sh status exits 1 once it's gone. */
const running = () => {
  try {
    execFileSync(process.env.ZENIUS_DEV, [h.instance, "status"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

test("Quit and update quits Zen by itself, and Zen's next start has the tab opened just before", async () => {
  const page = `${h.base}/api/text?update-quit`;
  await h.userSpace("update quit", page);
  await h.chrome(
    `const dir = PathUtils.join(arg.home, "update");
     await IOUtils.makeDirectory(dir, { createAncestors: true, permissions: 0o700 });
     await IOUtils.writeJSON(PathUtils.join(dir, "pending.json"), { version: arg.version, since: 1 });
     return true;`,
    { home, version: VERSION }
  );
  assert.deepEqual(await h.call("update.offer", { version: VERSION }), { shown: "prompt" });

  // The user's click on Quit and update, a moment after this call answers.
  assert.equal(running(), true, "zen-dev.sh sees Zen running before the click");
  const at = Math.floor(Date.now() / 1000);
  await h.chrome(`
    const { AppMenuNotifications } = ChromeUtils.importESModule("resource://gre/modules/AppMenuNotifications.sys.mjs");
    const n = AppMenuNotifications.notifications.find(x => x.id === "zenius-update");
    win.setTimeout(() => AppMenuNotifications.callMainAction(win, n, true), 200);
    return true;
  `);
  // Zen ends by itself, as after any quit: no kill.
  for (const end = Date.now() + 30000; running() && Date.now() < end; ) {
    await sleep(250);
  }
  assert.equal(running(), false, "Zen quit within 30 s of the click");
  const marker = JSON.parse(readFileSync(join(home, "update", "quit.json"), "utf8"));
  assert.equal(marker.version, VERSION);
  assert.ok(marker.at >= at - 1 && marker.at <= Math.floor(Date.now() / 1000) + 1, JSON.stringify(marker));

  // The waiter starts Zen again: here zen-dev.sh, with Zen's default restore.
  await h.restart({ "browser.startup.page": 3 });
  assert.equal(await anyTabAt(page), true, "the tab came back");
});
