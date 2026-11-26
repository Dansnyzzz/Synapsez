// Where a reply is carried on, and what the model writes again all the same is taken off before it is shown (1.36.0, Task 2c):
// in the same message, after the output limit or a dropped connection (agent.js), or in a message of its own when the person
// presses Continue on a half its provider broke off (review I-8). One rule for every seam (review N-1). Pure, so every way a
// reply can end is tested without a provider.

// The fewest characters taken for words written again (review N-6): fewer do come twice in what a person writes.
export const SEAM_LEAST = 20;

/**
 * How much of what comes next the reply already ends with. A model picking up a
 * sentence often starts a few words back. Only words count: a table's rule, a row
 * of dashes or a line of code that repeats really does come twice, and dropping one
 * would eat what was written. So it has to be long, and hold at least three words.
 */
export function overlapAtSeam(tail, head, { least = SEAM_LEAST, most = 400 } = {}) {
  const limit = Math.min(most, tail.length, head.length);
  const last = tail[tail.length - 1];
  for (let n = limit; n >= least; n -= 1) {
    // Only where the last character could meet: a long reply is not copied once for each length.
    if (head[n - 1] !== last) continue;
    const said = head.slice(0, n);
    if (tail.endsWith(said)) return (said.match(/\p{L}{2,}/gu) || []).length >= 3 ? n : 0;
  }
  return 0;
}

const FENCE = /^[ \t]*(`{3,}|~{3,})(.*)$/;
const RULE = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').length;

/**
 * What a half ends in the middle of, when its two messages would each be drawn wrong for it: a code block left open, or a table.
 * @returns {{ kind: 'fence', open: string, info: string, cut: boolean } | { kind: 'table', head: string, row: string, whole: boolean } | null}
 *   `cut`: inside the line that opens the block. `head`: the table's heading and the rule under it, or what there is of them;
 *   `row`: the row it stopped in, '' between two; `whole`: what it stopped in came to its end.
 */
export function endsInside(text) {
  const lines = String(text || '').split('\n');
  let open = null;
  lines.forEach((line, at) => {
    const [, mark, rest] = FENCE.exec(line) || [];
    if (!mark) return;
    if (!open) {
      if (mark[0] === '~' || !rest.includes('`')) open = { mark, info: rest.trim(), line: line.trim(), at };
    } else if (mark[0] === open.mark[0] && mark.length >= open.mark.length && !rest.trim()) open = null;
  });
  if (open) return { kind: 'fence', open: open.line, info: open.info, cut: open.at === lines.length - 1 };

  const last = lines.at(-1);
  // Between two rows, the line it stopped in is empty and the one above it is the table's.
  const to = last === '' ? lines.length - 2 : lines.length - 1;
  if (to < 0 || !lines[to].trim().startsWith('|')) return null;
  let from = to;
  while (from > 0 && lines[from - 1].trim().startsWith('|')) from -= 1;
  const rows = lines.slice(from, to + 1);
  const ended = (line) => /\|[ \t]*$/.test(line) && cells(line) === cells(rows[0]);
  const ruled = rows.length > 1 && RULE.test(rows[1].trim()) && (rows.length > 2 || last === '' || ended(rows[1])) && cells(rows[1]) === cells(rows[0]);
  if (ruled) {
    const row = rows.length > 2 && last !== '' ? last : '';
    return { kind: 'table', head: rows.slice(0, 2).join('\n'), row, whole: !row || ended(row) };
  }
  return rows.length > 2 || cells(rows[0]) < 2 ? null : { kind: 'table', head: rows.join('\n'), row: '', whole: last === '' };
}

export const CUT_OFF_CONTINUE_NOTE =
  '(Your reply above was cut off partway, and the user pressed Continue. Carry on from the very next character, as one continuous reply: ' +
  'do not start over, do not repeat anything already written, do not add an ellipsis or an introduction, and do not mention this note. ' +
  'Look at the steps and results above to see what is already done; do not repeat anything that sent, posted or changed something.)';
const INSIDE_NOTE = {
  fence: ' (It was cut off inside a code block: go on with the code from where it stops, and close the block. Do not open it again.)',
  table: ' (It was cut off inside a table: go on with the row it stops in, or the next one. Do not write the heading row again.)',
};
export const continueNote = (half) => CUT_OFF_CONTINUE_NOTE + (INSIDE_NOTE[endsInside(half)?.kind] || '');

// Whether the words that have come may still turn out to be ones already written, and are held back until it is known: a reply
// started over is followed to where it stopped.
export const mayRepeat = (half, held) => held.length < 200 || String(half).includes(held.trimStart());

// Where the words that follow begin, of what came: what the half already says is left off — the whole of it started over, the line
// it stopped in, or the words at its end, however far back the model began.
function afterHalf(half, came, inside) {
  // In code, three dots are code.
  let next = inside?.kind === 'fence' ? came : came.replace(/^\s*(?:…|\.\.\.)\s*/, '');
  if (inside?.kind === 'fence' && inside.info && !inside.cut) {
    const opened = /^\s*(?:`{3,}|~{3,})([^\n`]*)\n/.exec(next);
    if (opened && opened[1].trim() === inside.info) next = next.slice(opened[0].length);
  }
  const whole = half.trim();
  const from = next.trimStart();
  // A line of code or a row of a table may really come twice: there, only the one it stopped in is looked for, or more than one.
  const line = inside ? half.slice(half.lastIndexOf('\n') + 1).trim() : '';
  const again = overlapAtSeam(half, from, { least: inside ? SEAM_LEAST * 2 : SEAM_LEAST, most: from.length });
  if (whole.length >= 4 && /\p{L}{2,}/u.test(whole) && from.startsWith(whole)) next = from.slice(whole.length);
  else if (line.length >= 4 && /[\p{L}\p{N}]{2,}/u.test(line) && !inside?.cut && from.startsWith(line)) next = from.slice(line.length);
  else if (again) next = from.slice(again);
  // A space the half ends on is not written twice; after a newline, what starts the line is the line's own indent (review R-2).
  return !inside && /[ \t]$/.test(half) ? next.replace(/^[ \t]+/, '') : next;
}

// What follows a reply carried on in the same message: what came, without what it already says.
export const notRepeated = (written, came) => afterHalf(written, came, endsInside(written));

/**
 * The start of the message that carries a half on: what came, without what the half already says, and with the code block or the
 * table it goes on with opened again, so that each message is drawn as what it is.
 * @param {string} half @param {string} came
 */
export function whatFollows(half, came) {
  const inside = endsInside(half);
  const next = afterHalf(half, came, inside);
  if (!next.trim() || !inside) return next;
  if (inside.kind === 'fence') {
    // Its opening line was not whole: the rest of that comes first, unless the model wrote it again.
    if (inside.cut && /^\s*(?:`{3,}|~{3,})/.test(next)) return next.trimStart();
    if (inside.cut) return `${inside.open}${/^[\w+#.-]{0,16}\n/.test(next) ? '' : '\n'}${next}`;
    // Closed at once: the half's own block ends where its message does.
    const closes = /^\s*(?:`{3,}|~{3,})[ \t]*(?:\n|$)/.exec(next);
    return closes ? next.slice(closes[0].length) : `${inside.open}\n${next}`;
  }
  const line = next.trimStart();
  // The whole table again: it needs nothing before it.
  if (line.startsWith(inside.head.split('\n')[0])) return next;
  if (!inside.whole) return `${inside.head}${inside.row ? `\n${inside.row}` : ''}${next}`;
  // Between two rows: another one, or the table is over.
  return line.startsWith('|') ? `${inside.head}\n${line}` : next;
}
