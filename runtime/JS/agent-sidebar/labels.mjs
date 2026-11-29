// The names of buttons in the sidebar's own words, set like those buttons
// (the user's ask: in "The agent is waiting for Resume agent.", the last two
// words name a button and mustn't look like the words around them). The
// split is zenius's (text.sys.mjs's labelParts), read when it's needed, as
// the sidebar reads zenius's other modules; without it the words show
// plain.

const ZENIUS_TEXT = "chrome://userscripts/content/zenius/ui/text.sys.mjs";

/**
 * Sets `el`'s text to `text`, each button name of `names` in it as a span
 * of that name's class: label-accent for the sidebar's accent buttons,
 * label-ink for the ones in the panel's ink and for a page card's Resume
 * agent. A name inside an isolate (a site's, an agent's) stays text. A
 * screen reader reads the same text.
 *
 * @param {Element} el
 * @param {string} text
 * @param {Record<string, string>} names  each button's name: its class
 */
export function setLabelled(el, text, names) {
  /** @type {Array<string|{label: string}>} */
  let parts = [text];
  try {
    parts = ChromeUtils.importESModule(ZENIUS_TEXT).labelParts(text, Object.keys(names));
  } catch (e) {
    console.error("[agent-sidebar] button names stay plain:", e);
  }
  const doc = el.ownerDocument;
  el.replaceChildren(
    ...parts.map(part => (typeof part === "string" ? part : Object.assign(doc.createElement("span"), { className: names[part.label], textContent: part.label })))
  );
}

/**
 * `value` in its own isolate for a line setLabelled sets, as zenius's
 * isolate() makes one: without bidi marks of its own, which could end the
 * isolate early, so labelParts would take what follows as the sidebar's
 * words and could set a name in it apart. Without zenius's module there's
 * no split, and plain marks do.
 *
 * @param {string} value
 * @returns {string}
 */
export function isolated(value) {
  try {
    return ChromeUtils.importESModule(ZENIUS_TEXT).isolate(value);
  } catch {
    return `\u2068${value}\u2069`;
  }
}
