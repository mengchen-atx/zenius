// Text that zenius builds from strings it doesn't control: task, Space and
// client names, the agent's state text and action labels, page titles,
// hosts.

/** Embeddings, overrides and isolates: a name could escape its isolate. */
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g;

/**
 * Wrap a name in a first-strong isolate, as Fluent does for every
 * placeable. A right-to-left name keeps its own order (the "!" of
 * "הזמנת שולחן 4!" stays at its left end), and can't pull zenius's words
 * around it ("· closes when you leave this tab") into its run.
 *
 * Its own bidi controls go first, so an unmatched PDI can't end the isolate
 * early and an override can't run on past it. Control characters become a
 * space, so a name can't add lines to a tooltip.
 *
 * Isolate each raw part, then join the parts: an isolate around zenius's
 * own words would take its direction from the first name inside.
 *
 * @param {unknown} text
 * @returns {string} "" for an empty name
 */
export function isolate(text) {
  const clean = String(text ?? "")
    .replace(BIDI_CONTROLS, "")
    .replace(/\p{Cc}+/gu, " ");
  return clean ? `\u2068${clean}\u2069` : "";
}

const FSI = String.fromCodePoint(0x2068);
const PDI = String.fromCodePoint(0x2069);

/**
 * Whether `text` is one isolate() result and nothing else: a line holding a
 * single name or text, which can take its own direction (dir="auto") so a
 * clipped right-to-left one keeps its start. A line that also holds
 * zenius's words must stay left to right, or the words would swap sides
 * with the name.
 *
 * @param {string} text
 */
export function isOneIsolate(text) {
  return text.length > 2 && text.startsWith(FSI) && text.endsWith(PDI) && !text.slice(1, -1).includes(FSI);
}

/**
 * zenius's own words split at the names of buttons they mention, so each
 * name can be set like the button it names (the user's ask: in "The agent
 * is waiting for Resume agent.", the last two words name a button and
 * mustn't look like the words around them). The words stay strings; each
 * name becomes {label}. A name inside an isolate (a task's, a site's, the
 * agent's own words) stays text: zenius didn't write it. Names match whole
 * and as written, the longest first, so "Resume agent" isn't read as
 * "Resume", and "Resumed" or "resume it" is no name.
 *
 * @param {string} text
 * @param {string[]} labels  the buttons' names, as their labels show them
 * @returns {Array<string|{label: string}>}
 */
export function labelParts(text, labels) {
  const names = [...labels].sort((a, b) => b.length - a.length).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const name = new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.join("|")})(?![\\p{L}\\p{N}])`, "gu");
  /** @type {Array<string|{label: string}>} */
  const parts = [];
  // isolate() drops a name's own isolate marks, so each isolate is one
  // FSI, text with no mark, one PDI: a plain split finds each whole.
  for (const piece of String(text ?? "").split(new RegExp(`(${FSI}[^${FSI}${PDI}]*${PDI})`, "u"))) {
    if (!names.length || piece.startsWith(FSI)) {
      pushPart(parts, piece);
      continue;
    }
    let at = 0;
    for (const m of piece.matchAll(name)) {
      pushPart(parts, piece.slice(at, m.index));
      pushPart(parts, { label: m[0] });
      at = m.index + m[0].length;
    }
    pushPart(parts, piece.slice(at));
  }
  return parts;
}

/**
 * Words and labelParts' lists as one list, a space between each and the
 * next. Null, undefined and empty ones are skipped.
 *
 * @param {...(string|Array<string|{label: string}>|null|undefined)} pieces
 * @returns {Array<string|{label: string}>}
 */
export function joinParts(...pieces) {
  /** @type {Array<string|{label: string}>} */
  const parts = [];
  for (const piece of pieces) {
    const list = (typeof piece === "string" ? [piece] : (piece ?? [])).filter(p => p !== "");
    if (!list.length) {
      continue;
    }
    if (parts.length) {
      pushPart(parts, " ");
    }
    for (const p of list) {
      pushPart(parts, p);
    }
  }
  return parts;
}

/**
 * The text of labelParts' pieces, or of plain text: for a screen reader's
 * name, a comparison or a test.
 *
 * @param {string|Array<string|{label: string}>|null|undefined} parts
 * @returns {string}
 */
export function partsText(parts) {
  return typeof parts === "string" ? parts : (parts ?? []).map(p => (typeof p === "string" ? p : p.label)).join("");
}

/** Adds a piece, joining words to the words before them; "" adds nothing. */
function pushPart(parts, piece) {
  if (typeof piece === "string") {
    if (!piece) {
      return;
    }
    if (typeof parts.at(-1) === "string") {
      parts[parts.length - 1] += piece;
      return;
    }
  }
  parts.push(piece);
}
