import { attention } from "micromark-core-commonmark";
import type { Break, Nodes, PhrasingContent, Root, Text } from "mdast";
import type { Code, Construct, Extension, State } from "micromark-util-types";
import type { Processor } from "unified";

const DOLLAR = 36, ASTERISK = 42;
// Line endings, tabs and the end of the text have no character of their own here.
const char = (code: Code) => code === null || code < 0 ? " " : String.fromCharCode(code);
const isWord = (code: Code) => /[\p{L}\p{N}_]/u.test(char(code));

const PRICE = /^\d[\d.,]*(?:[kmb]n?|%)?[\s;:!?)\]/–—*_~+'’"-]/i;
const LATEX = /\\[a-z]|\^/i;

/** Whether `$body$` is a formula rather than two dollar signs in a sentence ("$36 or $40", "50 $, 80 $", "$HOME/$USER"). */
function isFormula(before: Code, body: string, after: Code) {
  // Text that closes a sentence or markup ("1.500 $, total 60$", "[80 $](url)", "**8,20 $** … 14,20$") opens no formula.
  if (isWord(before) || /^[\s,;:!?)\]}*/–—'"’]|^\.(?!\d)|[\s\\]$|`/.test(body)) return false;
  // A word may follow a variable or LaTeX ("the $n$th term", "$2^k$th"), not other text ("$HOME/$USER").
  if (isWord(after) && !/^\p{L}$/u.test(body) && !LATEX.test(body)) return false;
  // After a leading amount, words outside LaTeX commands mean prose ("$36 for [x^2](url), or 80$"), not "$1 + 2 = 3$".
  return !PRICE.test(body) || !/\p{L}{2}/u.test(body.replace(/\\[a-z]+/gi, ""));
}

const formulaAhead: Construct = {
  tokenize(effects, ok, nok) {
    const before = this.previous;
    let body = "", run = 0;
    const scan: State = (code) => {
      if (code === null) return nok(code);
      effects.consume(code);
      if (code === DOLLAR) { run = 1; return close; }
      body += char(code);
      return scan;
    };
    const close: State = (code) => {
      if (code === DOLLAR) { effects.consume(code); run++; return close; }
      if (run === 1) return isFormula(before, body, code) ? ok(code) : nok(code);
      body += "$".repeat(run);
      return scan(code);
    };
    return (code) => {
      effects.enter("data");
      effects.consume(code);
      return (next) => next === DOLLAR ? ok(next) : scan(next);
    };
  },
};

/** Takes a dollar sign that opens no formula as text, before the math extension can pair it with a later one. */
const plainDollar: Construct = {
  name: "plainDollar",
  previous: (code) => code !== DOLLAR,
  tokenize(effects, ok, nok) {
    return effects.check(formulaAhead, nok, (code) => {
      effects.enter("data");
      effects.consume(code);
      effects.exit("data");
      return ok;
    });
  },
};

/** CommonMark leaves `**Note:**text` and `**"Open"**den` unclosed, because a letter follows the punctuation. An opening bracket still only opens: "(**inner**)". */
const bold: Construct = {
  ...attention,
  tokenize(effects, ok, nok) {
    const before = this.previous;
    return attention.tokenize.call(this, effects, (code) => {
      const run = this.events[this.events.length - 1][1];
      if (run.end.offset - run.start.offset === 2 && /[^\s\p{Ps}\p{Pi}]/u.test(char(before)) && isWord(code)) run._close = true;
      return ok(code);
    }, nok);
  },
};

const syntax: Extension = { text: { [DOLLAR]: plainDollar, [ASTERISK]: bold } };

const VOID_TAG = /^<(?:br|hr|img|input|wbr)(?![\w-])/i;
const OPEN_TAG = /^<([a-z][\w-]*)(?:[^<>]*[^/<>])?>$/i;
// A host has no apostrophe, so one right after it starts a suffix: "http://localhost:3000'de".
const HOST_SUFFIX = /^((?:https?:\/\/|www\.)[^/?#'’]+)(['’]\p{L}+)$/u;

function prose(siblings: PhrasingContent[]): PhrasingContent[] {
  const closed = new Set(siblings.map((node) => node.type === "html" ? /^<\/([a-z][\w-]*)/i.exec(node.value)?.[1].toLowerCase() : undefined));
  return siblings.flatMap((node): PhrasingContent[] => {
    if (node.type === "html") {
      if (/^<br(?![\w-])/i.test(node.value)) return [{ type: "break" } satisfies Break];
      const tag = !VOID_TAG.test(node.value) && OPEN_TAG.exec(node.value)?.[1];
      // "<name>" with no "</name>" is a placeholder the reader needs, not markup.
      if (tag && !closed.has(tag.toLowerCase())) return [{ type: "text", value: node.value } satisfies Text];
    }
    if (node.type === "link" && node.children.length === 1 && node.children[0].type === "text") {
      const [, host, suffix] = HOST_SUFFIX.exec(node.children[0].value) ?? [];
      // Only a bare autolink, whose address is its text: not "[http://example.com's](https://en.wikipedia.org/wiki/Wendy's)".
      if (suffix && (node.url === node.children[0].value || node.url === `http://${node.children[0].value}`)) return [{ ...node, url: node.url.slice(0, -suffix.length), children: [{ type: "text", value: host }] }, { type: "text", value: suffix }];
    }
    return [node];
  });
}

/** Reads Markdown the way people and Bots write sentences: prices, suffixes and <placeholders> stay text. Use after remark-math. */
export function remarkProse(this: Processor) {
  const data = this.data() as { micromarkExtensions?: Extension[] };
  (data.micromarkExtensions ??= []).push(syntax);
  const visit = (node: Nodes) => {
    switch (node.type) {
      case "paragraph": case "heading": case "emphasis": case "strong": case "delete": case "link": case "tableCell":
        node.children = prose(node.children);
    }
    if ("children" in node) for (const child of node.children) visit(child);
  };
  return (tree: Root) => { visit(tree); };
}
