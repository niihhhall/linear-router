/**
 * Markdown (as Linear writes it) to Notion blocks. Pure.
 *
 * Covers what issue descriptions, comments and project updates use: headings, bullet, numbered and
 * check lists, quotes, code fences, and inline bold, code and links. Anything else becomes a plain
 * paragraph, so no text is lost. Notion limits each text run to 2,000 characters and each block to
 * 100 runs, so long text is split.
 */

/** A Notion block as sent to the API, for example `{ type: "paragraph", paragraph: {...} }`. */
export type NotionBlock = Record<string, unknown>;
/** Notion page property values keyed by property name. */
export type NotionProperties = Record<string, unknown>;

const MAX_RUN = 2000;
const MAX_RUNS = 100;

interface Run {
  type: "text";
  text: { content: string; link?: { url: string } };
  annotations?: { bold?: boolean; code?: boolean; color?: string };
}

function chunk(content: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < content.length; i += MAX_RUN) out.push(content.slice(i, i + MAX_RUN));
  return out;
}

function run(content: string, extra: Partial<Pick<Run, "annotations">> & { url?: string } = {}) {
  return chunk(content).map((c): Run => {
    const r: Run = { type: "text", text: { content: c } };
    if (extra.url) r.text.link = { url: extra.url };
    if (extra.annotations) r.annotations = extra.annotations;
    return r;
  });
}

const safeUrl = (raw: string): string | null => {
  const url = raw.trim().replace(/^<|>$/g, "");
  return /^https?:\/\/\S+$/i.test(url) && url.length <= 2000 ? url : null;
};

/** Inline markdown (bold, code, links) to Notion text runs. */
export function richText(text: string, options: { color?: string; bold?: boolean } = {}): Run[] {
  const runs: Run[] = [];
  const base = {
    ...(options.bold ? { bold: true } : {}),
    ...(options.color ? { color: options.color } : {}),
  };
  const annotations = (more: Run["annotations"] = {}) => {
    const a = { ...base, ...more };
    return Object.keys(a).length > 0 ? { annotations: a } : {};
  };
  const re = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]{1,500})\]\((<[^>\n]+>|[^)\s]+)\)/g;
  let at = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > at) runs.push(...run(text.slice(at, i), annotations()));
    if (m[1] !== undefined) runs.push(...run(m[1], annotations({ code: true })));
    else if (m[2] !== undefined) runs.push(...run(m[2], annotations({ bold: true })));
    else {
      const url = safeUrl(m[4] ?? "");
      runs.push(...run(m[3] ?? "", { ...annotations(), ...(url ? { url } : {}) }));
    }
    at = i + m[0].length;
  }
  if (at < text.length) runs.push(...run(text.slice(at), annotations()));
  return runs.slice(0, MAX_RUNS);
}

export const block = (type: string, runs: Run[], extra: Record<string, unknown> = {}) =>
  ({ object: "block", type, [type]: { rich_text: runs, ...extra } }) as NotionBlock;

export const paragraph = (text: string, options: { color?: string; bold?: boolean } = {}) =>
  block("paragraph", richText(text, options));

export const heading = (level: 2 | 3, text: string) => block(`heading_${level}`, run(text));

export const bullet = (runs: Run[]) => block("bulleted_list_item", runs);

/** One markdown line that is its own block (heading, list item, quote), or null for text. */
function lineToBlock(line: string): NotionBlock | null {
  const h = /^\s*#{1,6}\s+(.*)$/.exec(line);
  if (h) return block("heading_3", richText(h[1] ?? ""));
  const todo = /^\s*[-*+]\s+\[( |x|X)\]\s+(.*)$/.exec(line);
  if (todo) return block("to_do", richText(todo[2] ?? ""), { checked: todo[1] !== " " });
  const li = /^\s*[-*+]\s+(.*)$/.exec(line);
  if (li) return block("bulleted_list_item", richText(li[1] ?? ""));
  const num = /^\s*\d+[.)]\s+(.*)$/.exec(line);
  if (num) return block("numbered_list_item", richText(num[1] ?? ""));
  const quote = /^\s*>\s?(.*)$/.exec(line);
  if (quote) return block("quote", richText(quote[1] ?? ""));
  return null;
}

/** Markdown text to Notion blocks, at most `max` blocks (a last note says the rest is in Linear). */
export function markdownBlocks(text: string | null, max = 60): NotionBlock[] {
  if (!text?.trim()) return [];
  const blocks: NotionBlock[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  const flush = () => {
    if (para.length > 0) blocks.push(block("paragraph", richText(para.join("\n"))));
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const fence = /^\s*```(.*)$/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      for (i += 1; i < lines.length && !/^\s*```/.test(lines[i] ?? ""); i++)
        code.push(lines[i] ?? "");
      blocks.push(block("code", run(code.join("\n")), { language: "plain text" }));
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const lineBlock = lineToBlock(line);
    if (lineBlock) {
      flush();
      blocks.push(lineBlock);
    } else para.push(line);
  }
  flush();
  if (blocks.length <= max) return blocks;
  return [
    ...blocks.slice(0, max - 1),
    paragraph("The rest of this text is in Linear.", { color: "gray" }),
  ];
}
