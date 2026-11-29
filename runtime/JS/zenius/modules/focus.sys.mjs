// Focus emulation's parent half (the core; docs/SPI.md, "Focus emulation").
// content/focus.sys.mjs answers the pages' focus checks; this keeps an
// emulating tab shown to its pages after the user looks at it and leaves.
//
// Agent tabs run docShell-active (modules/guards.sys.mjs keepAlive). When the
// user shows one and then another tab, the tab switcher unloads the first
// (AsyncTabSwitcher's unloadNonRequiredTabs) and turns its docShell inactive:
// its page reads visibilityState "hidden" and hears a visibilitychange, and
// a page that watches for the user's presence starts over. The switcher
// spares the browsers its shouldDeactivateDocShell names (print preview,
// split view, Picture-in-Picture, Zen's glance); an emulating tab joins
// them while its task emulates. The patch is there only while some task
// does (I4).

import { log } from "chrome://userscripts/content/zenius/modules/util.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  AsyncTabSwitcher: "moz-src:///browser/components/tabbrowser/AsyncTabSwitcher.sys.mjs",
});

/** browserIds of the tabs that emulate now. */
let shownIds = new Set();
/** {proto, original, ours} while the switcher is patched. */
let patched = null;

/**
 * The tabs whose task emulates focus now, while the agent drives them
 * (publishAgentBrowsers). The switcher leaves their docShells active.
 *
 * @param {Set<number>} ids  browserIds
 */
export function keepShown(ids) {
  shownIds = new Set(ids);
  if (shownIds.size && !patched) {
    install();
  } else if (!shownIds.size && patched) {
    uninstall();
  }
}

function install() {
  let proto = null;
  try {
    proto = lazy.AsyncTabSwitcher.prototype;
  } catch (e) {
    log("focus emulation: the tab switcher isn't there:", e.message);
    return;
  }
  const original = proto?.shouldDeactivateDocShell;
  if (typeof original !== "function") {
    log("focus emulation: the tab switcher has no shouldDeactivateDocShell");
    return;
  }
  const ours = function shouldDeactivateDocShell(browser) {
    try {
      if (browser?.browserId && shownIds.has(browser.browserId)) {
        return false;
      }
    } catch {}
    return original.call(this, browser);
  };
  proto.shouldDeactivateDocShell = ours;
  patched = { proto, original, ours };
}

function uninstall() {
  const { proto, original, ours } = patched;
  patched = null;
  // A patch made after ours keeps it, and ours answers as the original.
  if (proto.shouldDeactivateDocShell === ours) {
    proto.shouldDeactivateDocShell = original;
  }
}

/** For tests (dev.evalChrome): is the switcher patched, and for which tabs? */
export function focusState() {
  return { patched: !!patched, tabs: [...shownIds] };
}
