// While a Bot streams a long answer, re-parsing all of it on every token is what costs. Its finished
// top-level blocks can be parsed once and kept; only the block still being written re-parses.
// A split is made only where parsing the pieces apart gives exactly what parsing the whole does.

const BLANK = /^[ \t]*$/;
const FENCE_OPEN = /^([ \t]*)(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^([ \t]*)(`{3,}|~{3,})[ \t]*$/;
// A list item, a thematic break made of * - +, or an indented line: each may continue what came before.
const CONTINUES = /^(?:[ \t]|[-*+](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$))/;
// Text whose meaning crosses blank lines: link and footnote definitions resolve against the whole
// message, and some HTML blocks (comments, <pre>, <script>…) run until their own end marker.
const WHOLE_MESSAGE = /^[ \t]{0,3}\[[^\]]+\]:|<!--|<\?|<!\[CDATA\[|<(?:pre|script|style|textarea)\b/im;

const indentWidth = (indent: string) => indent.replace(/\t/g, "    ").length;

/**
 * Split Markdown into top-level blocks that render the same apart as together. Joined with blank
 * lines they are the input (minus the blank lines between them). Text that is unsafe to split
 * comes back whole.
 */
export function markdownBlocks(text: string): string[] {
  if (WHOLE_MESSAGE.test(text)) return [text];
  const lines = text.split("\n");
  const blocks: string[] = [];
  let start = 0;
  let fence: { char: string; length: number; indent: number } | null = null;
  // Display math ($$ … $$ or \[ … \]) may hold blank lines.
  let dollars = false;
  let brackets = 0;
  let blankRun = -1;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (fence) {
      const close = FENCE_CLOSE.exec(line);
      if (close && close[2][0] === fence.char && close[2].length >= fence.length && indentWidth(close[1]) <= fence.indent + 3) fence = null;
      continue;
    }
    if (BLANK.test(line)) {
      if (blankRun < 0) blankRun = index;
      continue;
    }
    // The first line after blank lines: the block before them is finished if this line cannot continue it.
    if (blankRun >= 0 && blankRun > start && !dollars && brackets <= 0 && !CONTINUES.test(line)) {
      blocks.push(lines.slice(start, blankRun).join("\n"));
      start = index;
    }
    blankRun = -1;
    const open = FENCE_OPEN.exec(line);
    if (open && !(open[2][0] === "`" && open[3].includes("`"))) {
      fence = { char: open[2][0], length: open[2].length, indent: indentWidth(open[1]) };
      continue;
    }
    if ((line.match(/\$\$/g)?.length ?? 0) % 2 === 1) dollars = !dollars;
    brackets += (line.match(/\\\[/g)?.length ?? 0) - (line.match(/\\\]/g)?.length ?? 0);
  }
  blocks.push(lines.slice(start).join("\n"));
  return blocks;
}
