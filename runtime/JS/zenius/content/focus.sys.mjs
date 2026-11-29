// Focus emulation in a task's tabs (the core; docs/SPI.md, "Focus
// emulation"). A task tab is never the selected tab of the active window, so
// Gecko tells its pages they have no focus, and some pages keep a button
// disabled until they have it. While the task turns emulation on
// (spaces.emulateFocus) and the agent drives the tab:
// - document.hasFocus() answers as in a focused tab: true in the top
//   document, and in a frame only while the tab's focus is in it or below
//   (Playwright's rule), in every realm of the tab's documents in this
//   process, the agent's worlds included;
// - each top document gets one trusted focus once it's parsed and at each
//   restore from the cache, and the tab's top document gets one when the
//   task turns emulation on;
// - the page never hears the real blur, or a visibilitychange to hidden,
//   which it would when the user looks at the tab and leaves it. The parent
//   keeps the tab shown to its pages meanwhile (modules/focus.sys.mjs);
// - when emulation ends for the tab, its top document hears one trusted
//   blur, as a focused tab's page does when its tab loses focus, unless the
//   tab has the real focus.
//
// Grant pages keep the real answer (G1): a top document whose URL holds a
// client_id, a page the sign-in rules list (content/signin.sys.mjs), a
// device sign-in page, or one on an origin an authorization request marked
// in this tab (observe/grantpages.sys.mjs). So do challenge providers' frames
// (G4) and frames in another process than their top document.
//
// Only a task's documents load this module (I4). Its listeners are on those
// documents' windows, and check per event whether emulation applies.

import { FOCUS_EMULATION_KEY, GRANT_MARKS_KEY, isAgentDriven } from "chrome://userscripts/content/zenius/content/taskset.sys.mjs";
import { consentByConfig, listedPageOf, TEST_PAGES_KEY } from "chrome://userscripts/content/zenius/content/signin.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  mirrorMethod: "chrome://userscripts/content/zenius/content/agentworld.sys.mjs",
});

// G4: challenge providers' frames keep the real state. Their checks are
// judged server-side, and a focus that no user input came before is one of
// the signals they may weigh.
const CHALLENGE_HOSTS = /(?:^|\.)(?:hcaptcha\.com|recaptcha\.net|challenges\.cloudflare\.com)$/;
const RECAPTCHA_HOST = /^(?:www\.)?google\.com$/;

// G1's device sign-in pages beyond the sign-in rules' list: the paths and
// hosts providers use for them, where the user types a code a device shows.
const DEVICE_PATH = /\/(?:device|devicelogin|deviceauth|activate)\/?$/i;

/** Top documents → their grant flag ({reason}) or null, decided once. */
const grants = new WeakMap();
/** Top documents that had their focus at load. */
const focused = new WeakSet();
/**
 * Window actors whose window has the shield's listeners. An actor is its
 * inner window's: the window (a WindowProxy) stays the same object across
 * the tab's documents, while each new document's inner window needs its
 * own listeners.
 */
const shielded = new WeakSet();

function sharedValue(key) {
  try {
    return Services.cpmm.sharedData.get(key) ?? null;
  } catch {
    return null;
  }
}

/** Is emulation on for `bc`'s tab right now: the task's switch, while the agent drives it? */
function emulating(bc) {
  try {
    return !!sharedValue(FOCUS_EMULATION_KEY)?.has(bc.browserId) && isAgentDriven(bc);
  } catch {
    return false;
  }
}

/** Does `url`'s query hold a client_id (an authorization request's)? */
function hasClientId(u) {
  try {
    return u.searchParams.has("client_id");
  } catch {
    return false;
  }
}

/**
 * G1 for a top document: why it keeps the real focus state, or null.
 * Decided at its first ask, which the guard makes at DOMWindowCreated, while
 * the tab's marks are those of the load that made it: a later load's marks
 * or clearing don't change it.
 *
 * @param {Document} doc  a top document
 * @returns {{reason: "authorization_request"|"listed"|"device_login"|"marked_origin"|"unknown"}|null}
 */
export function grantOf(doc) {
  if (grants.has(doc)) {
    return grants.get(doc);
  }
  let flag = null;
  try {
    const u = new URL(doc.documentURI);
    const extra = sharedValue(TEST_PAGES_KEY) ?? {};
    if (hasClientId(u)) {
      flag = { reason: "authorization_request" };
    } else if (listedPageOf(u, extra) || consentByConfig(u, extra.consentConfig ?? [])) {
      // Microsoft's work and school sign-in host shows its consent prompt
      // at its sign-in page's addresses: the whole host keeps the real state.
      flag = { reason: "listed" };
    } else if (DEVICE_PATH.test(u.pathname) || u.hostname.startsWith("device.")) {
      flag = { reason: "device_login" };
    } else if (sharedValue(GRANT_MARKS_KEY)?.get(doc.defaultView.browsingContext.browserId)?.includes(u.origin)) {
      flag = { reason: "marked_origin" };
    }
  } catch {
    // A document whose URL can't be read keeps the real state.
    flag = { reason: "unknown" };
  }
  grants.set(doc, flag);
  return flag;
}

/** The top document of `bc`'s tab, if it's in this process. */
function topDocument(bc) {
  try {
    return bc.top.docShell?.domWindow?.document ?? null;
  } catch {
    return null;
  }
}

/**
 * Is `url` a challenge provider's (G4): hCaptcha's, reCAPTCHA's (also under
 * google.com/recaptcha/) or Cloudflare's challenges'? A URL that doesn't
 * parse counts.
 *
 * @param {string} url
 */
export function challengeURL(url) {
  try {
    const u = new URL(url);
    return CHALLENGE_HOSTS.test(u.hostname) || (RECAPTCHA_HOST.test(u.hostname) && u.pathname.startsWith("/recaptcha/"));
  } catch {
    return true;
  }
}

/** A challenge provider's frame (G4)? */
function challengeFrame(win) {
  return !!win.browsingContext?.parent && challengeURL(win.document.documentURI);
}

/**
 * Does emulation apply to `win`'s document now: the task's switch, the
 * agent driving, its top document in this process and no grant page (G1),
 * and no challenge frame (G4)?
 *
 * @param {Window} win  an unwaived (Xray) window
 */
export function appliesTo(win) {
  const bc = win?.browsingContext;
  if (!bc || !emulating(bc)) {
    return false;
  }
  const top = topDocument(bc);
  if (!top || grantOf(top)) {
    return false;
  }
  return !challengeFrame(win);
}

/**
 * What zenius's state says about a disabled control in `win` (issue #4's
 * hint in ZEN_NOT_ACTIONABLE, never the page's words): "handOff" on a grant
 * page (G1), "emulateFocus" where the tab's switch is off and the document
 * has no focus, else null. Null where emulation can't help: a challenge
 * frame, or a frame whose top document is in another process.
 *
 * @param {Window} win  an unwaived (Xray) window
 * @returns {"handOff"|"emulateFocus"|null}
 */
export function focusHintFor(win) {
  try {
    const bc = win?.browsingContext;
    const top = bc && topDocument(bc);
    if (!top) {
      return null;
    }
    if (grantOf(top)) {
      return "handOff";
    }
    if (challengeFrame(win)) {
      return null;
    }
    // Through the Xray, hasFocus() is the native: the real answer.
    return !emulating(bc) && !win.document.hasFocus() ? "emulateFocus" : null;
  } catch {
    return null;
  }
}

/**
 * Playwright's rule for a document of an emulating tab: the top document is
 * focused, and a frame is while the tab's focus is in it or below, each
 * frame element up to the top being its document's focused element.
 */
function emulatedFocus(doc) {
  let bc = doc.defaultView?.browsingContext;
  while (bc?.parent) {
    const el = bc.embedderElement;
    if (!el || el.ownerDocument.activeElement !== el) {
      return false;
    }
    bc = bc.parent;
  }
  return !!bc;
}

/**
 * One trusted focus, as Gecko sends a window that gains focus: at the
 * document, then at the window. Chrome makes and dispatches it, so the page
 * sees isTrusted true. Top documents only: a frame hears focus events only
 * when focus moves into it.
 *
 * @returns {boolean} whether it went
 */
function sendFocus(win) {
  if (!win || win.browsingContext?.parent || !appliesTo(win)) {
    return false;
  }
  const doc = win.document;
  doc.dispatchEvent(new win.FocusEvent("focus", { view: win }));
  win.dispatchEvent(new win.FocusEvent("focus", { view: win }));
  return true;
}

/**
 * Install in `actor`'s document, at DOMWindowCreated, before the page's
 * scripts: the hasFocus guard, the focus once the document is parsed, and
 * the shield. Each answers by appliesTo() when it runs, so a task that
 * turns emulation on later, or a page the user holds, gets the right answer.
 *
 * @param {JSWindowActorChild} actor
 */
export function installFocusEmulation(actor) {
  const win = actor.contentWindow;
  const doc = actor.document;
  if (!win || !doc) {
    return;
  }
  if (!actor.browsingContext.parent) {
    // Decided now, while the tab's marks are this load's (grantOf).
    grantOf(doc);
  }
  const page = Cu.waiveXrays(win);
  const proto = page.Document?.prototype;
  const native = proto?.hasFocus;
  if (typeof native === "function") {
    const hasFocus = {
      hasFocus() {
        // `this` may be any document, of any realm (a page can borrow the
        // function), or no document: the native answers those, its brand
        // check included.
        let w = null;
        let target = null;
        try {
          target = Cu.unwaiveXrays(this);
          w = target.defaultView;
        } catch {}
        if (!w || !appliesTo(w)) {
          return Reflect.apply(native, this, arguments);
        }
        return emulatedFocus(target);
      },
    }.hasFocus;
    Cu.exportFunction(hasFocus, proto, { defineAs: "hasFocus" });
    // The agent's worlds see the native through Xrays: they get this too.
    lazy.mirrorMethod(win, "Document.prototype", "hasFocus", hasFocus);
  }
  shield(actor);
  if (!actor.browsingContext.parent) {
    // DOMContentLoaded reaches the window for each document that comes to
    // it: an initial about:blank's window is reused for its tab's first
    // page when the two share an origin. The focus goes after the page's
    // own DOMContentLoaded listeners, so one they add hears it.
    win.addEventListener(
      "DOMContentLoaded",
      e => {
        const d = win.document;
        if (e.target !== d || focused.has(d)) {
          return;
        }
        focused.add(d);
        Services.tm.dispatchToMainThread(() => {
          try {
            if (win.document === d) {
              sendFocus(win);
            }
          } catch {}
        });
      },
      { mozSystemGroup: true }
    );
    // A restore from the cache runs the page again with no DOMContentLoaded,
    // and a page may disarm at that pageshow and wait for a focus, as a
    // focused tab's page gets one. Top documents only: a src-less frame's
    // pageshow fires inside append(), where a listener would take a page
    // stop's interrupt.
    win.addEventListener(
      "pageshow",
      e => {
        const d = win.document;
        if (!e.persisted || e.target !== d) {
          return;
        }
        Services.tm.dispatchToMainThread(() => {
          try {
            if (win.document === d) {
              sendFocus(win);
            }
          } catch {}
        });
      },
      { mozSystemGroup: true }
    );
  }
}

/**
 * The real blur, and a visibilitychange to hidden, stop at the window in
 * the capture phase while emulation applies to its document: the user
 * looked at the tab and left it. The listeners go in at DOMWindowCreated,
 * before the page's, so they run first. zenius's own focus changes for the
 * agent's input aim at elements and pass.
 *
 * @param {JSWindowActorChild} actor  the document's, at its DOMWindowCreated
 */
function shield(actor) {
  if (shielded.has(actor)) {
    return;
  }
  shielded.add(actor);
  const win = actor.contentWindow;
  const stop = e => {
    try {
      if (!e.isTrusted) {
        return;
      }
      const t = e.target;
      if (t !== win && t !== win.document) {
        return;
      }
      if (e.type === "visibilitychange" && win.document.visibilityState !== "hidden") {
        return;
      }
      if (appliesTo(win)) {
        e.stopImmediatePropagation();
      }
    } catch {}
  };
  win.addEventListener("blur", stop, true);
  win.addEventListener("visibilitychange", stop, true);
}

/**
 * focus#start: the task turned emulation on (spaces.emulateFocus). The
 * tab's top document gets its focus now, if emulation applies to it.
 *
 * @param {JSWindowActorChild} actor  the top document's
 * @returns {{focused: boolean, grant: string|null}}
 */
export function start(actor) {
  const win = actor.contentWindow;
  const doc = actor.document;
  if (!win || !doc || actor.browsingContext.parent) {
    return { focused: false, grant: null };
  }
  focused.add(doc);
  return { focused: sendFocus(win), grant: grantOf(doc)?.reason ?? null };
}

/**
 * focus#stop: emulation ended for the tab (the task's switch went off, at
 * the agent's call, a hold or the task's end, or the page left the task).
 * Its top document answered hasFocus() true and may have armed on the
 * focus; a browser never takes focus from a page without a blur, so it
 * hears one now, at the document and then the window, as at a focused
 * tab's loss of focus. None where the tab has the real focus (the user
 * looks at it), on a grant page (G1), which kept the real answer, or where
 * emulation applies again. The parent sends this after the switch reached
 * this process, so the shield lets the blur by.
 *
 * @param {JSWindowActorChild} actor  the top document's
 * @returns {{blurred: boolean}}
 */
export function stop(actor) {
  const win = actor.contentWindow;
  const doc = actor.document;
  if (!win || !doc || actor.browsingContext.parent || appliesTo(win) || grantOf(doc)) {
    return { blurred: false };
  }
  // Through the Xray, hasFocus() is the native: the real answer.
  if (doc.hasFocus()) {
    return { blurred: false };
  }
  doc.dispatchEvent(new win.FocusEvent("blur", { view: win }));
  win.dispatchEvent(new win.FocusEvent("blur", { view: win }));
  return { blurred: true };
}

/**
 * focus#state: what the tab's documents in this process answer (tests): the
 * page's own hasFocus() and whether emulation applies here.
 *
 * @param {JSWindowActorChild} actor
 */
export function state(actor) {
  const win = actor.contentWindow;
  const doc = actor.document;
  if (!win || !doc) {
    return null;
  }
  return {
    applies: appliesTo(win),
    hasFocus: Cu.waiveXrays(doc).hasFocus(),
    grant: actor.browsingContext.parent ? null : (grantOf(doc)?.reason ?? null),
  };
}
