// G1's marks (the core; docs/SPI.md, "Focus emulation"): the origins of the
// authorization requests a task tab's top-level loads went through, the
// document's own URL or a redirect hop's. A top document on a marked origin
// keeps the real focus state (content/focus.sys.mjs grantOf): an OAuth
// consent screen asks the user, and focus emulation mustn't open its button
// to the agent. Its sign-in and consent steps share the request's origin,
// and so carry no client_id of their own. The marks hold until a top document
// on another origin commits in the tab: the provider sent it back to the site.
//
// The request observer is observe/network.sys.mjs's, which runs only while a
// task has pages (I4). A mark goes to content (GRANT_MARKS_KEY) at the
// request, before the response, so the document a marked load makes reads it
// at its creation; the content process gets the change before the load.

import { log } from "chrome://userscripts/content/zenius/modules/util.sys.mjs";
import { onRequestEvent } from "chrome://userscripts/content/zenius/observe/network.sys.mjs";
import { trackerFor } from "chrome://userscripts/content/zenius/observe/navtracker.sys.mjs";
import { GRANT_MARKS_KEY, TASK_BROWSERS_KEY } from "chrome://userscripts/content/zenius/content/taskset.sys.mjs";

/** @type {Map<number, {origins: Set<string>, off: () => void}>} browserId → its marks */
const marks = new Map();
let installed = false;
/** What publish() last sent, to send only a change. */
let published = "[]";

/** The origin of an authorization request's URL (a client_id in its query), else null. */
function requestOrigin(spec) {
  try {
    const u = new URL(spec);
    return u.searchParams.has("client_id") ? u.origin : null;
  } catch {
    return null;
  }
}

function isTaskTab(browserId) {
  return !!Services.ppmm.sharedData.get(TASK_BROWSERS_KEY)?.has(browserId);
}

function publish() {
  const value = new Map([...marks].map(([id, m]) => [id, [...m.origins]]));
  const text = JSON.stringify([...value]);
  if (text === published) {
    return;
  }
  published = text;
  Services.ppmm.sharedData.set(GRANT_MARKS_KEY, value);
  Services.ppmm.sharedData.flush();
}

function clear(browserId) {
  const m = marks.get(browserId);
  if (m) {
    marks.delete(browserId);
    m.off();
  }
}

/** A top-level load of `browserId`'s tab went to an authorization request on `origin`. */
function mark(browserId, origin) {
  let m = marks.get(browserId);
  if (!m) {
    const browser = BrowsingContext.getCurrentTopByBrowserId(browserId)?.embedderElement ?? null;
    if (!browser) {
      return;
    }
    // A top document on an unmarked origin ends the marks. A late commit of
    // an initial about:blank, or one that isn't the load's, changes nothing.
    const off = trackerFor(browser).listen(event => {
      if (event.type !== "commit" || event.stale || event.url === "about:blank") {
        return;
      }
      let origin = null;
      try {
        origin = new URL(event.url).origin;
      } catch {}
      if (!origin || !marks.get(browserId)?.origins.has(origin)) {
        clear(browserId);
        publish();
      }
    });
    m = { origins: new Set(), off };
    marks.set(browserId, m);
  }
  m.origins.add(origin);
}

/**
 * Follow the task tabs' top-level requests for authorization requests.
 * Called once, from the observe layer's setup.
 */
export function installGrantMarks() {
  if (installed) {
    return;
  }
  installed = true;
  onRequestEvent((event, browserId, info, channel) => {
    if (event !== "request") {
      return;
    }
    try {
      if (channel.loadInfo.externalContentPolicyType !== Ci.nsIContentPolicy.TYPE_DOCUMENT || !isTaskTab(browserId)) {
        return;
      }
      const origin = requestOrigin(info.url);
      if (origin && !marks.get(browserId)?.origins.has(origin)) {
        mark(browserId, origin);
        publish();
      }
    } catch (e) {
      log("grant marks: a request:", e.message);
    }
  });
}

/** Drop the marks of tabs that left their task (the task set changed). */
export function sweepGrantMarks() {
  for (const id of [...marks.keys()]) {
    if (!isTaskTab(id)) {
      clear(id);
    }
  }
  publish();
}

/** For tests (dev.evalChrome): each tab's marked origins. */
export function grantMarks() {
  return Object.fromEntries([...marks].map(([id, m]) => [id, [...m.origins]]));
}
