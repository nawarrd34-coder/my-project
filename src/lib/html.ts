import * as cheerio from 'cheerio';
import { adapter } from 'parse5-htmlparser2-tree-adapter';

/** Browsers stop nesting at about 512 levels. Far beyond that, a small hostile page would block the server for many seconds. */
const MAX_DEPTH = 1000;

export class HtmlTooDeepError extends Error {
  constructor() { super('This page is nested too deeply to read.'); }
}

/** Parses a page from the internet. Throws HtmlTooDeepError instead of working through a page built to exhaust the parser. */
export function load(html: string): cheerio.CheerioAPI {
  let depth = 0;
  const treeAdapter: typeof adapter = {
    ...adapter,
    onItemPush: () => { if (++depth > MAX_DEPTH) throw new HtmlTooDeepError(); },
    onItemPop: () => { depth--; },
  };
  return cheerio.load(html, { treeAdapter });
}

/** The same, with null for such a page: for pages the scan can do without. */
export function tryLoad(html: string): cheerio.CheerioAPI | null {
  try { return load(html); } catch (e) { if (e instanceof HtmlTooDeepError) return null; throw e; }
}
