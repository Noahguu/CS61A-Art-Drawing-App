/// Insert / list / remove Path(...) expressions in `fn draw(...) -> List(Path)`.

export function appendDrawPath(source, expr) {
  const draw = findDrawBody(source);
  if (!draw) {
    return (
      source.replace(/\s*$/, "") +
      `\n\n// sketched (draw() not found):\n// ${expr}\n`
    );
  }

  const { bodyStart, bodyEnd, body } = draw;
  const trimmed = body.trim();
  let newBody;

  if (trimmed === "[]") {
    newBody = `\n  [\n    ${expr},\n  ]\n`;
  } else {
    // 1) Bare / let-then-list body: insert into the trailing `[...]`.
    const listOpen = findTrailingListOpen(body);
    if (listOpen >= 0) {
      newBody = insertIntoListAt(body, listOpen, expr);
    } else {
      // 2) Already wrapped as list.append(orig, [sketch...]) — grow the sketch list.
      const sketchList = findListAppendSketchList(body);
      if (sketchList) {
        newBody = insertIntoListAt(body, sketchList.open, expr);
      } else {
        // 3) Helper / let-then-call body (fan, string_art, tree, ...):
        //    keep `let`s, wrap only the final expression.
        const split = splitLetPrefix(body);
        const prefix = body.slice(0, split).trimEnd();
        const tail = body.slice(split).trim();
        const wrapped =
          `list.append(\n    ${tail},\n    [${expr}],\n  )`;
        newBody =
          prefix.length === 0
            ? `\n  ${wrapped}\n`
            : `\n${prefix}\n  ${wrapped}\n`;
      }
    }
  }

  return source.slice(0, bodyStart) + newBody + source.slice(bodyEnd);
}

/// Path literals in draw()'s sketchable list, with geometry for hit-testing.
export function listRemovablePaths(source) {
  const draw = findDrawBody(source);
  if (!draw) return [];

  let listOpen = findTrailingListOpen(draw.body);
  if (listOpen < 0) {
    const sketch = findListAppendSketchList(draw.body);
    if (!sketch) return [];
    listOpen = sketch.open;
  }
  const listClose = matchingBracket(draw.body, listOpen);
  if (listClose < 0) return [];

  const listAbsStart = draw.bodyStart + listOpen;
  const listText = draw.body.slice(listOpen, listClose + 1);
  const paths = [];
  let i = 1; // skip '['
  while (i < listText.length - 1) {
    while (i < listText.length - 1 && /[\s,]/.test(listText[i])) i += 1;
    if (i >= listText.length - 1) break;
    if (!listText.startsWith("Path(", i)) {
      i = skipValue(listText, i);
      continue;
    }
    const relStart = i;
    const relEnd = matchingParen(listText, i + 4);
    if (relEnd < 0) break;
    const absStart = listAbsStart + relStart;
    const absEnd = listAbsStart + relEnd + 1;
    const expr = source.slice(absStart, absEnd);
    const shape = parsePathShape(expr);
    if (shape) paths.push({ expr, start: absStart, end: absEnd, shape });
    i = relEnd + 1;
  }
  return paths;
}

export function removePathAt(source, start, end) {
  if (start < 0 || end > source.length || start >= end) return source;
  let from = start;
  let to = end;
  const after = source.slice(to);
  const afterComma = after.match(/^\s*,\s*/);
  if (afterComma) {
    to += afterComma[0].length;
  } else {
    const before = source.slice(0, from);
    const beforeComma = before.match(/,\s*$/);
    if (beforeComma) from -= beforeComma[0].length;
  }
  let next = source.slice(0, from) + source.slice(to);
  next = next.replace(/\[\s*,/, "[");
  next = next.replace(/,\s*\]/, "]");
  return next;
}

/// If (wx, wy) is near a removable Path stroke, return source with it removed;
/// otherwise return the original source unchanged.
export function erasePathNear(source, wx, wy, threshold) {
  const paths = listRemovablePaths(source);
  let best = null;
  let bestDist = threshold;
  for (const p of paths) {
    const d = distanceToShape(wx, wy, p.shape);
    if (d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  if (!best) return source;
  return removePathAt(source, best.start, best.end);
}

function insertIntoListAt(body, listOpen, expr) {
  const afterOpen = body.slice(listOpen + 1);
  if (afterOpen.trimStart().startsWith("]")) {
    const close = listOpen + 1 + afterOpen.indexOf("]");
    return (
      body.slice(0, listOpen + 1) +
      `\n    ${expr},\n  ` +
      body.slice(close)
    );
  }
  return (
    body.slice(0, listOpen + 1) +
    `\n    ${expr},` +
    body.slice(listOpen + 1)
  );
}

/// Index where the final expression starts, after any leading `let` bindings.
function splitLetPrefix(body) {
  let i = 0;
  while (true) {
    const ws = body.slice(i).match(/^\s*/);
    i += ws[0].length;
    if (!/^let\b/.test(body.slice(i))) break;
    i += 3;
    const eq = body.indexOf("=", i);
    if (eq < 0) break;
    i = eq + 1;
    i = skipLetRhs(body, i);
  }
  const ws = body.slice(i).match(/^\s*/);
  return i + ws[0].length;
}

/// Skip a let-binding RHS; ends at a depth-0 newline before the next statement.
function skipLetRhs(body, i) {
  let depthParen = 0;
  let depthBracket = 0;
  let depthBrace = 0;
  let started = false;
  while (i < body.length) {
    const c = body[i];
    if (c === '"') {
      i += 1;
      while (i < body.length) {
        if (body[i] === "\\") {
          i += 2;
          continue;
        }
        if (body[i] === '"') break;
        i += 1;
      }
      i += 1;
      started = true;
      continue;
    }
    if (c === "(") depthParen += 1;
    else if (c === ")") depthParen -= 1;
    else if (c === "[") depthBracket += 1;
    else if (c === "]") depthBracket -= 1;
    else if (c === "{") depthBrace += 1;
    else if (c === "}") depthBrace -= 1;

    if (!started && !/\s/.test(c)) started = true;

    const depth = depthParen + depthBracket + depthBrace;
    if (started && depth === 0 && c === "\n") {
      const rest = body.slice(i + 1);
      const next = rest.trimStart();
      // Operator continuation on the next line keeps the RHS going.
      if (/^[+\-*/%.<>|&!=]/.test(next)) {
        i += 1;
        continue;
      }
      return i;
    }
    i += 1;
  }
  return i;
}

/// If body ends with list.append(<orig>, [ ... ]), return { open } for that list.
function findListAppendSketchList(body) {
  const trimmedEnd = body.trimEnd();
  const appendAt = trimmedEnd.lastIndexOf("list.append(");
  if (appendAt < 0) return null;
  const openParen = appendAt + "list.append".length;
  if (trimmedEnd[openParen] !== "(") return null;
  const closeParen = matchingParen(trimmedEnd, openParen);
  if (closeParen < 0) return null;
  if (trimmedEnd.slice(closeParen + 1).trim() !== "") return null;

  // Find the second top-level argument: after first arg's comma, a `[`.
  let i = openParen + 1;
  let depth = 0;
  let comma = -1;
  while (i < closeParen) {
    const c = trimmedEnd[i];
    if (c === '"') {
      i += 1;
      while (i < closeParen) {
        if (trimmedEnd[i] === "\\") {
          i += 2;
          continue;
        }
        if (trimmedEnd[i] === '"') break;
        i += 1;
      }
      i += 1;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth += 1;
    else if (c === ")" || c === "]" || c === "}") depth -= 1;
    else if (c === "," && depth === 0) {
      comma = i;
      break;
    }
    i += 1;
  }
  if (comma < 0) return null;
  const afterComma = trimmedEnd.slice(comma + 1).match(/^\s*/);
  const listOpenInTrimmed = comma + 1 + afterComma[0].length;
  if (trimmedEnd[listOpenInTrimmed] !== "[") return null;

  // Map index in trimmedEnd back into body (trimEnd only drops a suffix).
  const offset = body.length - trimmedEnd.length;
  // But trimEnd doesn't change start — wait, trimEnd only removes trailing ws,
  // so indices in trimmedEnd equal indices in body for the content that remains
  // if body has no leading difference... body may have leading newline;
  // trimmedEnd = body.trimEnd(), so same start index 0.
  return { open: listOpenInTrimmed };
}

function findDrawBody(source) {
  const drawRe =
    /fn\s+draw\s*\(\s*shape_slider\s*:\s*Int\s*\)\s*->\s*List\s*\(\s*Path\s*\)\s*\{/;
  const m = drawRe.exec(source);
  if (!m) return null;
  const bodyStart = m.index + m[0].length;
  const bodyEnd = matchingBrace(source, bodyStart - 1);
  if (bodyEnd < 0) return null;
  return {
    bodyStart,
    bodyEnd,
    body: source.slice(bodyStart, bodyEnd),
  };
}

function findTrailingListOpen(body) {
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== "[") continue;
    const close = matchingBracket(body, i);
    if (close < 0) continue;
    if (body.slice(close + 1).trim() === "") return i;
  }
  return -1;
}

function distanceToShape(x, y, shape) {
  if (shape.kind === "line") {
    return distToSegment(x, y, shape.x0, shape.y0, shape.x1, shape.y1);
  }
  if (shape.kind === "circle") {
    return Math.abs(Math.hypot(x - shape.x, y - shape.y) - shape.r);
  }
  if (shape.kind === "bezier") {
    let best = Infinity;
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      const u = 1 - t;
      const px = u * u * shape.x0 + 2 * u * t * shape.cx + t * t * shape.x1;
      const py = u * u * shape.y0 + 2 * u * t * shape.cy + t * t * shape.y1;
      best = Math.min(best, Math.hypot(x - px, y - py));
    }
    return best;
  }
  return Infinity;
}

function distToSegment(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x0, py - y0);
  let t = ((px - x0) * dx + (py - y0) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

function parsePathShape(expr) {
  let m = expr.match(
    /^Path\(\s*Line\(\s*Point\(\s*(-?\d+)\s*,\s*(-?\d+)\s*\)\s*,\s*Point\(\s*(-?\d+)\s*,\s*(-?\d+)\s*\)\s*\)/,
  );
  if (m) {
    return {
      kind: "line",
      x0: +m[1],
      y0: +m[2],
      x1: +m[3],
      y1: +m[4],
    };
  }
  m = expr.match(
    /^Path\(\s*Circle\(\s*Point\(\s*(-?\d+)\s*,\s*(-?\d+)\s*\)\s*,\s*(-?\d+)\s*\)/,
  );
  if (m) {
    return { kind: "circle", x: +m[1], y: +m[2], r: +m[3] };
  }
  m = expr.match(
    /^Path\(\s*Bezier\(\s*Point\(\s*(-?\d+)\s*,\s*(-?\d+)\s*\)\s*,\s*Point\(\s*(-?\d+)\s*,\s*(-?\d+)\s*\)\s*,\s*Point\(\s*(-?\d+)\s*,\s*(-?\d+)\s*\)\s*\)/,
  );
  if (m) {
    return {
      kind: "bezier",
      x0: +m[1],
      y0: +m[2],
      cx: +m[3],
      cy: +m[4],
      x1: +m[5],
      y1: +m[6],
    };
  }
  return null;
}

function skipValue(text, i) {
  if (text.startsWith("..", i)) i += 2;
  while (i < text.length) {
    const c = text[i];
    if (c === "," || c === "]") return i;
    if (c === "(") {
      const close = matchingParen(text, i);
      i = close < 0 ? text.length : close + 1;
      continue;
    }
    if (c === "[") {
      const close = matchingBracket(text, i);
      i = close < 0 ? text.length : close + 1;
      continue;
    }
    i += 1;
  }
  return i;
}

function matchingParen(source, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < source.length; i++) {
    const c = source[i];
    if (c === '"') {
      i += 1;
      while (i < source.length) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === '"') break;
        i += 1;
      }
      continue;
    }
    if (c === "(") depth += 1;
    else if (c === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function matchingBracket(source, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < source.length; i++) {
    const c = source[i];
    if (c === '"') {
      i += 1;
      while (i < source.length) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === '"') break;
        i += 1;
      }
      continue;
    }
    if (c === "[") depth += 1;
    else if (c === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function matchingBrace(source, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < source.length; i++) {
    const c = source[i];
    if (c === '"') {
      i += 1;
      while (i < source.length) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === '"') break;
        i += 1;
      }
      continue;
    }
    if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}
