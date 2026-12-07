// While a Bot streams a long answer, re-parsing all of it on every token is what costs. Its finished
// top-level blocks can be parsed once and kept; only the block still being written re-parses.
// A split is made only where parsing the pieces apart gives exactly what parsing the whole does;
// anything this scanner cannot read for certain ends splitting, and the rest stays one block.

const BLANK = /^[ \t]*$/;
// A fence at column 0 is always top-level: no list item or quote can hold a line that starts there.
// A backtick fence's info string has no backticks; a math fence's meta has no dollar signs.
const FENCE_OPEN = /^(`{3,}|~{3,}|\${2,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,}|\${2,})[ \t]*$/;
// A fence or display math anywhere else sits in a container (or is ambiguous): stop splitting there.
const NESTED_FENCE = /^[ \t>*+\-\d.)]*(?:`{3,}|~{3,}|\$\$)|\\\[/;
// A list item, a thematic break made of * - +, or an indented line: each may continue what came before.
const CONTINUES = /^(?:[ \t]|[-*+](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$))/;
// Text whose meaning crosses blank lines: link and footnote definitions (every one has "]:") resolve
// against the whole message, and some HTML blocks (comments, declarations, <pre>, <script>…) run to their own end.
const WHOLE_MESSAGE = /\]:|<!--|<\?|<![a-z]|<!\[CDATA\[|<(?:pre|script|style|textarea)\b/i;

/**
 * Split Markdown into top-level blocks that render the same apart as together. Joined with blank
 * lines they are the input (minus the blank lines between them). Text that is unsafe to split
 * comes back whole.
 */
export function markdownBlocks(text: string): string[] {
  if (WHOLE_MESSAGE.test(text)) return [text];
  const lines = text.split(/\r?\n/);
  const blocks: string[] = [];
  let start = 0;
  let fence: { char: string; length: number } | null = null;
  let blankRun = -1;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (fence) {
      const close = FENCE_CLOSE.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null;
      continue;
    }
    if (BLANK.test(line)) {
      if (blankRun < 0) blankRun = index;
      continue;
    }
    // The first line after blank lines: the block before them is finished if this line cannot continue it.
    if (blankRun > start && !CONTINUES.test(line)) {
      blocks.push(lines.slice(start, blankRun).join("\n"));
      start = index;
    }
    blankRun = -1;
    const open = FENCE_OPEN.exec(line);
    if (open && !open[2].includes(open[1][0] === "`" || open[1][0] === "$" ? open[1][0] : "\n")) {
      fence = { char: open[1][0], length: open[1].length };
      continue;
    }
    if (NESTED_FENCE.test(line)) break;
  }
  blocks.push(lines.slice(start).join("\n"));
  return blocks;
}
