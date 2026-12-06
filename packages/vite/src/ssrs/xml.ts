/**
 * A small XML reader for SSRS report definitions (.rdl): elements, attributes, text, CDATA and character references.
 * Enough for files that Report Builder, Visual Studio and the report server write; not a validating parser (no DTDs,
 * no entities other than the five predefined ones).
 */

export interface XmlElement {
  /** The name without its prefix (`rd:TypeName` → `TypeName`). */
  name: string;
  /** The name as written, with its prefix. */
  qname: string;
  /** Attributes by their name as written and, when it has a prefix, also by the name without it (`xsi:nil` and `nil`). */
  attrs: Record<string, string>;
  children: XmlElement[];
  /** The element's own text (its text and CDATA, without the children's). */
  text: string;
  /** Line in the file where it starts (1-based). */
  line: number;
}

export class XmlError extends Error {}

const PREDEFINED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(s: string, lineOf: () => number): string {
  if (!s.includes("&")) return s;
  return s.replace(/&([^;\s&]*);?/g, (m, e: string) => {
    if (!m.endsWith(";")) throw new XmlError(`${lineOf()} 行目: & のあとが読めません（&amp; のように書きます）`);
    if (e.startsWith("#x") || e.startsWith("#X")) return String.fromCodePoint(parseInt(e.slice(2), 16));
    if (e.startsWith("#")) return String.fromCodePoint(parseInt(e.slice(1), 10));
    const v = PREDEFINED[e];
    if (v === undefined) throw new XmlError(`${lineOf()} 行目: &${e}; は読めません`);
    return v;
  });
}

/** The text of a file's bytes: UTF-8 (with or without a BOM), UTF-16 with a BOM, or the encoding the XML declaration names. */
export function xmlText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  // Report Builder and Visual Studio write UTF-8; a file saved again by another tool may say another encoding.
  const declared = /^(?:\xef\xbb\xbf)?<\?xml[^>]*?\sencoding\s*=\s*["']([A-Za-z0-9._-]+)["']/.exec(new TextDecoder("latin1").decode(bytes.subarray(0, 256)))?.[1];
  let encoding = "utf-8";
  // "utf-16" in a file whose declaration reads as single bytes is not UTF-16 (.NET's StringWriter says so whatever it is saved in).
  if (declared && !/^utf-?(8|16)/i.test(declared)) {
    try {
      encoding = new TextDecoder(declared).encoding;
    } catch {
      throw new XmlError(`文字コード ${declared} は読めません。UTF-8 で保存し直してください`);
    }
  }
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    throw new XmlError(`${encoding === "utf-8" ? "UTF-8" : declared} として読めない文字があります。UTF-8 で保存し直してください`);
  }
}

const NAME = /^[^\s/>=]+/;
const MAX_DEPTH = 256;

/** Read an XML document: its root element. Throws XmlError when it is not well-formed. */
export function parseXml(text: string): XmlElement {
  let i = 0;
  let line = 1;
  const lineOf = () => line;
  const advance = (to: number) => {
    for (let k = i; k < to; k++) if (text.charCodeAt(k) === 10) line++;
    i = to;
  };
  const stack: XmlElement[] = [];
  let root: XmlElement | undefined;
  const fail = (message: string): never => {
    throw new XmlError(`${line} 行目: ${message}`);
  };
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    const end = lt < 0 ? text.length : lt;
    if (end > i) {
      const raw = text.slice(i, end);
      if (stack.length) stack[stack.length - 1]!.text += decode(raw, lineOf);
      else if (raw.trim()) fail("要素の外に文字があります");
      advance(end);
      if (lt < 0) break;
    }
    if (text.startsWith("<!--", i)) {
      const close = text.indexOf("-->", i + 4);
      if (close < 0) fail("コメント（<!--）が閉じていません");
      advance(close + 3);
    } else if (text.startsWith("<![CDATA[", i)) {
      const close = text.indexOf("]]>", i + 9);
      if (close < 0) fail("CDATA が閉じていません");
      if (!stack.length) fail("要素の外に CDATA があります");
      stack[stack.length - 1]!.text += text.slice(i + 9, close);
      advance(close + 3);
    } else if (text.startsWith("<?", i)) {
      const close = text.indexOf("?>", i + 2);
      if (close < 0) fail("<? が閉じていません");
      advance(close + 2);
    } else if (text.startsWith("<!", i)) {
      fail("DOCTYPE などの宣言は読めません");
    } else if (text.startsWith("</", i)) {
      const close = text.indexOf(">", i);
      if (close < 0) fail("閉じタグが閉じていません");
      const qname = text.slice(i + 2, close).trim();
      const open = stack.pop();
      if (!open) fail(`</${qname}> に対応する開始タグがありません`);
      if (open!.qname !== qname) fail(`<${open!.qname}>（${open!.line} 行目）が </${qname}> で閉じられています`);
      advance(close + 1);
    } else {
      // A start tag: <name attr="v" …> or <name … />.
      const startLine = line;
      let j = i + 1;
      const qname = NAME.exec(text.slice(j, j + 512))?.[0];
      if (!qname) fail("タグの名前が読めません");
      j += qname!.length;
      const attrs: Record<string, string> = {};
      let selfClosing = false;
      for (;;) {
        while (j < text.length && /\s/.test(text[j]!)) j++;
        if (j >= text.length) fail(`<${qname}> が閉じていません`);
        if (text[j] === ">") {
          j++;
          break;
        }
        if (text.startsWith("/>", j)) {
          selfClosing = true;
          j += 2;
          break;
        }
        const key = NAME.exec(text.slice(j, j + 512))?.[0];
        if (!key) fail(`<${qname}> の属性が読めません`);
        j += key!.length;
        while (/\s/.test(text[j] ?? "")) j++;
        if (text[j] !== "=") fail(`<${qname}> の属性 ${key} に = がありません`);
        j++;
        while (/\s/.test(text[j] ?? "")) j++;
        const q = text[j];
        if (q !== '"' && q !== "'") fail(`<${qname}> の属性 ${key} の値が引用符で囲まれていません`);
        const close = text.indexOf(q!, j + 1);
        if (close < 0) fail(`<${qname}> の属性 ${key} の値が閉じていません`);
        const value = decode(text.slice(j + 1, close), lineOf);
        attrs[key!] = value;
        const colon = key!.indexOf(":");
        if (colon >= 0 && !(key!.slice(colon + 1) in attrs)) attrs[key!.slice(colon + 1)] = value;
        j = close + 1;
      }
      const colon = qname!.indexOf(":");
      const el: XmlElement = { name: colon >= 0 ? qname!.slice(colon + 1) : qname!, qname: qname!, attrs, children: [], text: "", line: startLine };
      if (stack.length) stack[stack.length - 1]!.children.push(el);
      else if (root) fail("ルートの要素が 2 つあります");
      else root = el;
      if (!selfClosing) {
        // Report definitions nest a few dozen levels; far more is not one (and would overflow the readers' recursion).
        if (stack.length >= MAX_DEPTH) fail(`要素の入れ子が深すぎます（${MAX_DEPTH} 段まで）`);
        stack.push(el);
      }
      advance(j);
    }
  }
  if (stack.length) fail(`<${stack[stack.length - 1]!.qname}>（${stack[stack.length - 1]!.line} 行目）が閉じていません`);
  if (!root) throw new XmlError("XML の要素がありません");
  return root;
}

/** The first child with this name (without prefix). */
export function child(el: XmlElement | undefined, name: string): XmlElement | undefined {
  return el?.children.find((c) => c.name === name);
}

/** The children with this name (without prefix). */
export function children(el: XmlElement | undefined, name: string): XmlElement[] {
  return el ? el.children.filter((c) => c.name === name) : [];
}

/** Follow a path of child names (`Query/CommandText`). */
export function at(el: XmlElement | undefined, path: string): XmlElement | undefined {
  let cur = el;
  for (const part of path.split("/")) cur = child(cur, part);
  return cur;
}

/** The text at a path of child names, or undefined when the element is not there. */
export function textAt(el: XmlElement | undefined, path: string): string | undefined {
  return at(el, path)?.text;
}

/** Every element below (not the element itself) with this name, in document order. */
export function descendants(el: XmlElement, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  const walk = (e: XmlElement) => {
    for (const c of e.children) {
      if (c.name === name) out.push(c);
      walk(c);
    }
  };
  walk(el);
  return out;
}
