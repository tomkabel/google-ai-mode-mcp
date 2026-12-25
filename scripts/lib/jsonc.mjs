/**
 * Comment- and trailing-comma-tolerant JSON (JSONC) parser, shared by the
 * harness-wiring verifier and the harness-rewrite script.
 *
 * The two used to carry their own copies of a one-line `JSON.parse(text
 * .replace(/,(\\s*[}\\]])/g, "$1"))`, which claims JSONC support it does not
 * have: Zed's `settings.json` and some Kilo configs are written with `//` and
 * `/* *​/` comments, and a config with a comment failed to parse at all — the
 * surface reported E00_surface_unreadable and `npm run check` went red on a
 * perfectly valid config. The comma regex could also corrupt a string that
 * contains `,}` or `,]`.
 *
 * This strips comments and trailing commas OUTSIDE string literals only, so a
 * URL like `https://…` and a literal `,}` in a string survive intact.
 */

/**
 * Remove `//` line comments, `/* *​/` block comments, and trailing commas that
 * sit outside string literals. Returns JSON text, not a value.
 */
export function stripJsonc(text) {
  let out = "";
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === "\\") {
        out += c + (text[i + 1] ?? "");
        i += 1;
        continue;
      }
      if (c === '"') inStr = false;
      out += c;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      out += "\n";
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 1; // land on the closing "/" (loop's i++ steps past it)
      continue;
    }
    out += c;
  }

  // Trailing commas, again only outside strings.
  let res = "";
  inStr = false;
  for (let j = 0; j < out.length; j++) {
    const c = out[j];
    if (inStr) {
      if (c === "\\") {
        res += c + (out[j + 1] ?? "");
        j += 1;
        continue;
      }
      if (c === '"') inStr = false;
      res += c;
      continue;
    }
    if (c === '"') {
      inStr = true;
      res += c;
      continue;
    }
    if (c === ",") {
      let k = j + 1;
      while (k < out.length && /\s/.test(out[k])) k += 1;
      if (out[k] === "}" || out[k] === "]") continue; // drop the comma, keep the closer
    }
    res += c;
  }
  return res;
}

/** Parse JSONC (comments + trailing commas tolerated) into a value. */
export function parseJsonc(text) {
  return JSON.parse(stripJsonc(text));
}
