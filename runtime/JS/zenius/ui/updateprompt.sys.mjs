// zenius's update prompt (the user's ask, 2026-11-30). When the installer's
// waiter offers a published release (update.offer), Zen's app menu shows it
// the way Zen shows its own pending update: Firefox's AppMenuNotifications
// puts the doorhanger up at the menu button, and after Not now Zen's update
// badge stays on that button and a row sits at the top of the app menu.
//
// Quit and update quits Zen the way the app menu's Quit does, after leaving a
// marker for the waiter, which installs the release and reopens Zen. Zen
// saves its session as at any quit, and its own setting decides what comes
// back: the words promise the tabs only when it keeps them (restoresTabs).
// Nothing else here quits Zen. The prompt shows only for the release the
// waiter names in <home>/update/pending.json, so no other client can put up a
// prompt whose click would quit Zen with nothing to install, and the click
// reads that file again, so a prompt left up by a waiter that stopped goes
// away instead of quitting Zen.

import { AppMenuNotifications } from "resource://gre/modules/AppMenuNotifications.sys.mjs";
import { PrivateBrowsingUtils } from "resource://gre/modules/PrivateBrowsingUtils.sys.mjs";
import { ensurePrivateDir, log, RUNTIME_VERSION, writePrivateJSON, zeniusHome } from "chrome://userscripts/content/zenius/modules/util.sys.mjs";

/** The notification's id. Zen's panel looks up `appMenu-<id>-notification`. */
export const UPDATE_ID = "zenius-update";
const POPUP_ID = `appMenu-${UPDATE_ID}-notification`;
const ROW_ID = `appMenu-${UPDATE_ID}-banner`;
const DESCRIPTION_ID = `${UPDATE_ID}-description`;
/** The doorhanger comes back at most once a day while a release waits. */
export const PROMPT_EVERY_MS = 24 * 60 * 60 * 1000;
const VERSION_RE = /^\d+\.\d+\.\d+$/;

/**
 * Whether Zen's next start brings every tab back. Zen 1.25b always reopens
 * its windows, but keeps their unpinned tabs only when browser.startup.page
 * is 3 (its default) or Zen itself was just updated (ZenSessionManager), and
 * Firefox's resume_session_once doesn't change that.
 */
export function restoresTabs() {
  return Services.prefs.getIntPref("browser.startup.page", 1) === 3 && !PrivateBrowsingUtils.permanentPrivateBrowsing;
}

/**
 * zenius's words for one release.
 *
 * @param {string} version
 * @param {boolean} [tabs]  whether Zen's next start brings the tabs back
 */
export function updateText(version, tabs = true) {
  return {
    title: `zenius ${version} is ready`,
    body: tabs
      ? "It installs when Zen quits. Quit now, and Zen opens again by itself in a few seconds, with your tabs and windows."
      : "It installs when Zen quits. Quit now, and Zen opens again by itself in a few seconds.",
    main: "Quit and update",
    mainKey: "Q",
    secondary: "Not now",
    secondaryKey: "N",
    row: `zenius ${version} ready — quit and update`,
    // Zen's nova look shows a title and a line instead of the row's label.
    novaTitle: "Quit to update zenius",
    novaBody: tabs ? "Zen reopens by itself, with your tabs." : "Zen reopens by itself.",
  };
}

/** Compares x.y.z versions as numbers: negative, zero or positive. */
export function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) {
      return pa[i] - pb[i];
    }
  }
  return 0;
}

// Zen's own update styles match only Firefox's update ids, so the prompt's
// icon, the badge and the row's icon copy them for zenius's id. The last
// rule: Firefox shows its large sign-in promo at the top of the app menu only
// when no update row is there (panelUI-shared.css names #appMenu-update-banner
// alone), and zenius's row takes that place the same way.
const SHEET = `
.popup-notification-icon[popupid="${UPDATE_ID}"] {
  background: url(chrome://browser/skin/update-badge.svg) no-repeat center;
  -moz-context-properties: fill;
  fill: var(--panel-banner-item-update-supported-bgcolor);
}
#PanelUI-menu-button[badge-status="${UPDATE_ID}"] > .toolbarbutton-badge-stack > .toolbarbutton-badge {
  box-shadow: none;
  margin: -5px 0 0 !important;
  margin-inline-end: -3px !important;
  min-width: var(--icon-size-xsmall);
  min-height: var(--icon-size-xsmall);
  -moz-context-properties: fill;
  background: url(chrome://browser/skin/notification-fill-12.svg) no-repeat center;
  background-size: var(--icon-size-xsmall);
  fill: var(--panel-banner-item-update-supported-bgcolor);
}
.panel-banner-item[notificationid="${UPDATE_ID}"] > .toolbarbutton-icon {
  background-image: url(chrome://browser/skin/update-badge.svg);
  background-repeat: no-repeat;
  background-position: center;
  -moz-context-properties: fill;
  fill: var(--panel-banner-item-update-supported-bgcolor);
}
@media -moz-pref("browser.nova.enabled") {
  #${ROW_ID} {
    position: relative;
    align-items: flex-start;
    > .appMenu-update-banner-pulse-ring {
      --border-color: var(--panel-banner-item-icon-color);
      display: block;
      position: absolute;
      width: var(--icon-size-small);
      height: var(--icon-size-small);
      inset-inline-start: var(--promo-padding);
      inset-block-start: var(--space-large);
      border: 4px solid var(--border-color);
      border-radius: var(--border-radius-circle);
      opacity: 0;
      pointer-events: none;
    }
    > .toolbarbutton-text {
      display: none;
    }
    .appMenu-update-banner-text {
      display: flex;
    }
  }
  #appMenu-mainView > .panel-subview-body > #${ROW_ID} {
    margin-inline: var(--panel-separator-padding-inline);
    margin-block: 0 var(--panel-separator-padding-block);
  }
}
#appMenu-mainView:has(#${ROW_ID}:not([hidden])) #appMenu-fxa-sign-in-promo {
  display: none !important;
}
:root[fxastatus="not_configured"]:not([fxadisabled="true"], [fxasignedout], [fxa-sign-in-promo-dismissed])
  #appMenu-mainView:not([showing-fxa-menu-message], [showing-default-cta-menu-message]):has(#${ROW_ID}:not([hidden]))
  #appMenu-fxa-status2 {
  display: flex !important;
}
`;
const SHEET_URI = `data:text/css;charset=utf-8,${encodeURIComponent(SHEET)}`;

/**
 * The prompt, once per process: Firefox's AppMenuNotifications is one per
 * process too, and each window's PanelUI draws its notifications.
 */
export class UpdatePrompt {
  /** @type {Set<Window>} */
  #windows = new Set();
  /** @type {string|null} the release offered */
  #version = null;
  /** @type {object|null} the AppMenuNotifications notification */
  #notification = null;
  #observer = { observe: () => this.#refreshRows() };
  #observing = false;
  // Windows join at their delayed startup, as zenius's UI attaches them.
  #windowObserver = { observe: subject => this.addWindow(subject) };
  #tracking = false;

  /**
   * @param {object} [opts]
   * @param {string} [opts.home]  zenius's home, where the waiter's files are
   * @param {string} [opts.running]  this runtime's version
   */
  constructor({ home = zeniusHome(), running = RUNTIME_VERSION } = {}) {
    this.home = home;
    this.running = running;
    // Seams the UI tests replace; nothing else does.
    this.now = () => Date.now();
    this.quitZen = quitLikeAppMenu;
  }

  get #dir() {
    return PathUtils.join(this.home, "update");
  }

  /** Whether zenius's notification is up, as the prompt or as the badge. */
  get current() {
    const n = this.#notification;
    return n && AppMenuNotifications.notifications.includes(n) ? n : null;
  }

  /** The state, for update.offer's answer and the tests. */
  state() {
    const n = this.current;
    return { version: n ? this.#version : null, shown: n ? (n.dismissed ? "badge" : "prompt") : "none" };
  }

  /**
   * Shows the release: the doorhanger on its first offer and again a day
   * after the last one was shown or put off, the badge and row otherwise.
   * Throws (ZenError codes as messages for the method) when the waiter isn't
   * waiting to install that release.
   *
   * @param {string} version  x.y.z
   * @returns {Promise<"prompt"|"badge">}
   */
  async offer(version) {
    if (typeof version !== "string" || !VERSION_RE.test(version)) {
      throw new OfferError("update.offer needs a version x.y.z");
    }
    if (compareVersions(version, this.running) <= 0) {
      throw new OfferError(`zenius ${this.running} runs already, which isn't older than ${version}`);
    }
    const pending = await readJSON(PathUtils.join(this.#dir, "pending.json"));
    if (pending?.version !== version) {
      throw new OfferError(`the installer isn't waiting to install ${version}`);
    }
    this.#observe();
    this.#track();
    for (const win of this.#windows) {
      this.#ensure(win);
    }
    const last = await readJSON(PathUtils.join(this.#dir, "prompted.json"));
    const due = !(last?.version === version && typeof last.at === "number" && this.now() - last.at < PROMPT_EVERY_MS);
    const n = this.current;
    if (n && this.#version === version && (!n.dismissed || !due)) {
      return n.dismissed ? "badge" : "prompt";
    }
    // Never over another prompt in the app menu, such as Zen's own update:
    // a new doorhanger would put that one away.
    const other = AppMenuNotifications.notifications.some(x => x.id !== UPDATE_ID && !x.dismissed && !x.options.badgeOnly);
    const asPrompt = due && !other;
    this.#version = version;
    this.#label();
    this.#notification = AppMenuNotifications.showNotification(
      UPDATE_ID,
      { callback: win => this.#quitForUpdate(win, version), dismiss: true },
      { callback: () => this.#putOff(version), dismiss: true },
      { dismissed: !asPrompt, onRefresh: () => this.#label() }
    );
    if (asPrompt) {
      await this.#prompted(version);
    }
    this.#refreshRows();
    log(`update: zenius ${version} offered, as the ${asPrompt ? "prompt" : "badge"}`);
    return asPrompt ? "prompt" : "badge";
  }

  /** Takes the prompt, the badge and the row away. @returns {boolean} whether it was up */
  withdraw() {
    const had = !!this.current;
    AppMenuNotifications.removeNotification(UPDATE_ID);
    this.#notification = null;
    this.#version = null;
    this.#refreshRows();
    if (had) {
      log("update: the offer was withdrawn");
    }
    return had;
  }

  /** A browser window opened, or was there at the first offer. @param {Window} win */
  addWindow(win) {
    if (!win.gBrowser || win.closed || this.#windows.has(win)) {
      return;
    }
    this.#windows.add(win);
    win.addEventListener("command", this.#onCommand, true);
    win.addEventListener("unload", () => this.#windows.delete(win), { once: true });
    if (this.#version) {
      this.#ensure(win);
      // Its PanelUI may have looked for zenius's doorhanger before it was
      // there: this lets it draw the prompt or the badge again.
      if (this.current) {
        win.PanelUI?.updateNotifications?.(true);
      }
    }
  }

  /** @param {Window} win */
  removeWindow(win) {
    if (!this.#windows.delete(win)) {
      return;
    }
    win.removeEventListener("command", this.#onCommand, true);
    try {
      win.windowUtils.removeSheetUsingURIString(SHEET_URI, win.windowUtils.AUTHOR_SHEET);
    } catch {
      // Not loaded, or the window is closing.
    }
    win.document.getElementById(POPUP_ID)?.remove();
    rowOf(win)?.remove();
    sheeted.delete(win);
  }

  /** Everything away, as before the first offer: the UI suite's last test and its after(). */
  uninstall() {
    this.withdraw();
    for (const win of [...this.#windows]) {
      this.removeWindow(win);
    }
    if (this.#observing) {
      Services.obs.removeObserver(this.#observer, "appMenu-notifications");
      this.#observing = false;
    }
    if (this.#tracking) {
      Services.obs.removeObserver(this.#windowObserver, "browser-delayed-startup-finished");
      this.#tracking = false;
    }
  }

  /** From the first offer on: nothing of this runs before the waiter's call. */
  #track() {
    if (this.#tracking) {
      return;
    }
    this.#tracking = true;
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      this.addWindow(win);
    }
    Services.obs.addObserver(this.#windowObserver, "browser-delayed-startup-finished");
  }

  #observe() {
    if (!this.#observing) {
      // Another module may clear the app menu's notifications: the row follows.
      Services.obs.addObserver(this.#observer, "appMenu-notifications");
      this.#observing = true;
    }
  }

  /** The window's sheet, doorhanger and row, made once. @param {Window} win */
  #ensure(win) {
    const doc = win.document;
    if (!sheeted.has(win)) {
      win.windowUtils.loadSheetUsingURIString(SHEET_URI, win.windowUtils.AUTHOR_SHEET);
      sheeted.add(win);
    }
    if (!doc.getElementById(POPUP_ID) && win.PanelUI) {
      const pn = doc.createXULElement("popupnotification");
      pn.id = POPUP_ID;
      pn.setAttribute("popupid", UPDATE_ID);
      for (const a of ["closebuttonhidden", "dropmarkerhidden", "checkboxhidden", "buttonhighlight", "hasicon"]) {
        pn.setAttribute(a, "true");
      }
      pn.hidden = true;
      const content = doc.createXULElement("popupnotificationcontent");
      content.setAttribute("orient", "vertical");
      const desc = doc.createXULElement("description");
      desc.id = DESCRIPTION_ID;
      content.append(desc);
      pn.append(content);
      // The panel comes from a template on first use; Firefox makes it then.
      win.PanelUI.notificationPanel.append(pn);
    }
    if (!rowOf(win) && win.PanelUI) {
      const main = win.PanelUI.mainView;
      const row = doc.createXULElement("toolbarbutton");
      row.id = ROW_ID;
      row.className = "panel-banner-item subviewbutton";
      row.setAttribute("wrap", "true");
      row.setAttribute("notificationid", UPDATE_ID);
      // A window opened after the offer gets its row already showing: no
      // notification change comes to refresh it.
      row.hidden = !this.current;
      const ring = doc.createXULElement("box");
      ring.className = "appMenu-update-banner-pulse-ring";
      const text = doc.createXULElement("box");
      text.className = "appMenu-update-banner-text";
      text.setAttribute("orient", "vertical");
      const title = doc.createXULElement("label");
      title.className = "appMenu-update-banner-title text-box-trim-start";
      const line = doc.createXULElement("label");
      line.className = "appMenu-update-banner-description";
      text.append(title, line);
      row.append(ring, text);
      const zens = main?.querySelector("#appMenu-update-banner");
      if (zens) {
        zens.after(row);
      } else {
        main?.querySelector(".panel-subview-body")?.prepend(row);
      }
    }
    this.#label(win);
  }

  /** The release's words in one window, or in all of them. */
  #label(only) {
    if (!this.#version) {
      return;
    }
    const t = updateText(this.#version, restoresTabs());
    for (const win of only ? [only] : this.#windows) {
      const doc = win.document;
      const pn = doc.getElementById(POPUP_ID);
      if (pn) {
        pn.setAttribute("label", t.title);
        pn.setAttribute("buttonlabel", t.main);
        pn.setAttribute("buttonaccesskey", t.mainKey);
        pn.setAttribute("secondarybuttonlabel", t.secondary);
        pn.setAttribute("secondarybuttonaccesskey", t.secondaryKey);
        const desc = pn.querySelector(`#${DESCRIPTION_ID}`);
        if (desc) {
          desc.textContent = t.body;
        }
      }
      const row = rowOf(win);
      if (row) {
        row.setAttribute("label", t.row);
        row.querySelector(".appMenu-update-banner-title").textContent = t.novaTitle;
        row.querySelector(".appMenu-update-banner-description").textContent = t.novaBody;
      }
    }
  }

  /** The row shows whenever the notification is up: it's seen only in the open menu. */
  #refreshRows() {
    const up = !!this.current;
    for (const win of this.#windows) {
      const row = rowOf(win);
      if (row) {
        row.hidden = !up;
      }
    }
  }

  /** The row does what Quit and update does, as Zen's own row restarts Zen. */
  #onCommand = event => {
    if (event.target?.id !== ROW_ID) {
      return;
    }
    const n = this.current;
    if (!n) {
      return;
    }
    event.stopPropagation();
    // The window this listener is on. The row's own ownerGlobal is undefined:
    // it was made while the menu's views waited in their template.
    const win = event.currentTarget;
    win.PanelUI?.hide();
    AppMenuNotifications.callMainAction(win, n, false);
  };

  async #prompted(version) {
    try {
      await ensurePrivateDir(this.#dir, this.home);
      await writePrivateJSON(PathUtils.join(this.#dir, "prompted.json"), { version, at: this.now() });
    } catch (e) {
      log(`update: couldn't record the prompt's time: ${e}`);
    }
  }

  #putOff(version) {
    log(`update: zenius ${version} put off (Not now)`);
    this.#prompted(version);
  }

  /**
   * Quit and update. pending.json first: a waiter that stopped without
   * reaching Zen to withdraw still took its file away, and with no waiter the
   * quit would leave Zen closed, with nothing installed and no one to reopen
   * it, so the offer goes instead. Then the marker, so the waiter knows the
   * quit is the user's click; then the app menu's Quit, so Zen saves its
   * session as at any quit. A quit Zen's checks cancel (a page's "Leave
   * page?", a download) takes the marker back and leaves the badge.
   */
  async #quitForUpdate(win, version) {
    const pending = await readJSON(PathUtils.join(this.#dir, "pending.json"));
    if (pending?.version !== version) {
      log(`update: the installer no longer waits to install zenius ${version}, so Zen stays open and the offer goes`);
      if (this.#version === version) {
        this.withdraw();
      }
      return;
    }
    const marker = PathUtils.join(this.#dir, "quit.json");
    try {
      await ensurePrivateDir(this.#dir, this.home);
      // Compact JSON, epoch seconds: the waiter reads it with sed.
      await writePrivateJSON(marker, { version, at: Math.floor(this.now() / 1000) });
    } catch (e) {
      log(`update: couldn't leave the marker, so Zen stays open: ${e}`);
      return;
    }
    let quitting = false;
    try {
      log(`update: quitting Zen for zenius ${version}, on the user's click`);
      quitting = this.quitZen(win) !== false;
    } catch (e) {
      log(`update: the quit failed: ${e}`);
    }
    if (!quitting) {
      log("update: the quit was cancelled; the badge stays");
      await IOUtils.remove(marker, { ignoreAbsent: true }).catch(() => {});
    }
  }
}

/** A refusal of update.offer: the method turns it into ZEN_INVALID_ARGUMENT. */
export class OfferError extends Error {}

/** @type {WeakSet<Window>} windows with the sheet */
const sheeted = new WeakSet();

/**
 * The app menu's row. The menu's views may still be in their template,
 * where PanelMultiView finds them too.
 *
 * @param {Window} win
 */
function rowOf(win) {
  return win.document.getElementById(ROW_ID) ?? win.PanelUI?.mainView?.querySelector?.(`#${ROW_ID}`) ?? null;
}

/**
 * The app menu's Quit (globalOverlay.js, goQuitApplication, which wants the
 * menu's event): Zen's quit checks, which may cancel, then the attempt, which
 * a window may refuse. Cmd-Q takes the same steps with the source
 * "shortcut", which adds the "Quit Zen?" question of
 * browser.warnOnQuitShortcut; the click on Quit and update has answered it.
 *
 * @param {Window} win
 * @returns {boolean} whether Zen is quitting
 */
function quitLikeAppMenu(win) {
  if (!win.canQuitApplication(undefined, "appmenu")) {
    return false;
  }
  return Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit) !== false;
}

/** The JSON at path, or null if it's missing or unreadable. */
async function readJSON(path) {
  try {
    return await IOUtils.readJSON(path);
  } catch {
    return null;
  }
}

/** The one prompt (update.offer's and update.withdraw's), made at the first import. */
export const updatePrompt = new UpdatePrompt();
