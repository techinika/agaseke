export interface SanitizeUrlOptions {
  allowMailto?: boolean;
  allowRelative?: boolean;
}

const ENTITY_MAP: Record<string, string> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
};

const DROP_WITH_CONTENT_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "noscript",
  "template",
  "head",
  "title",
]);

const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "h1",
  "h2",
  "h3",
  "h4",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "ul",
  "ol",
  "li",
  "blockquote",
  "hr",
  "a",
  "img",
  "span",
  "div",
]);

const VOID_TAGS = new Set(["br", "hr", "img"]);

const TAG_EMAIL_STYLES: Record<string, string> = {
  p: "margin:0 0 14px;color:#374151;font-size:15px;line-height:1.65;",
  h1: "margin:20px 0 10px;color:#111827;font-size:22px;font-weight:700;line-height:1.3;",
  h2: "margin:18px 0 8px;color:#111827;font-size:18px;font-weight:700;line-height:1.35;",
  h3: "margin:16px 0 6px;color:#111827;font-size:16px;font-weight:600;line-height:1.4;",
  h4: "margin:14px 0 6px;color:#111827;font-size:15px;font-weight:600;line-height:1.4;",
  ul: "margin:0 0 14px;padding-left:22px;color:#374151;",
  ol: "margin:0 0 14px;padding-left:22px;color:#374151;",
  li: "margin:0 0 6px;line-height:1.6;",
  blockquote:
    "margin:16px 0;padding:10px 16px;border-left:4px solid #ea580c;background:#fff7ed;color:#4b5563;font-style:italic;border-radius:0 8px 8px 0;",
  hr: "border:none;border-top:1px solid #e5e7eb;margin:20px 0;",
  a: "color:#c2410c;font-weight:600;text-decoration:underline;",
  img: "display:block;max-width:100%;height:auto;margin:16px auto;border-radius:8px;",
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function decodeBasicEntities(value: string): string {
  return value.replace(
    /&(?:nbsp|amp|lt|gt|quot|#39|#x27);/gi,
    (match) => ENTITY_MAP[match.toLowerCase()] ?? match,
  );
}

export function sanitizeEmailUrl(
  rawUrl: unknown,
  options: SanitizeUrlOptions = {},
): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = decodeBasicEntities(rawUrl)
    .replace(/[\u0000-\u001F\u007F\s]+/g, (seq) => (seq.includes(" ") ? " " : ""))
    .trim();
  if (!trimmed) return null;

  if (options.allowRelative && trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol === "https:" || protocol === "http:") {
      return parsed.toString();
    }
    if (options.allowMailto && protocol === "mailto:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function parseAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex =
    /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(rawAttrs)) !== null) {
    const key = match[1].toLowerCase();
    if (key.startsWith("on")) continue;
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[key] = decodeBasicEntities(val);
  }
  return attrs;
}

function formatPositiveIntAttr(raw: string | undefined): string | null {
  if (!raw) return null;
  const num = Number.parseInt(raw, 10);
  if (!Number.isFinite(num) || num <= 0 || num > 2400) return null;
  return String(num);
}

/**
 * Pure-JS email-safe HTML allowlist sanitizer.
 * Strips dangerous tags/attributes/protocols and applies email-client inline styles.
 */
export function sanitizeEmailHtml(rawHtml: unknown): string {
  if (typeof rawHtml !== "string") return "";
  let input = rawHtml.trim();
  if (!input) return "";

  // Remove HTML comments
  input = input.replace(/<!--[\s\S]*?-->/g, "");

  // Drop dangerous container tags and their inner contents
  for (const tag of DROP_WITH_CONTENT_TAGS) {
    const paired = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi");
    const self = new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi");
    input = input.replace(paired, "").replace(self, "");
  }

  const out: string[] = [];
  const openStack: string[] = [];
  const tokenRegex = /<\/?([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      out.push(input.slice(lastIndex, match.index));
    }
    lastIndex = tokenRegex.lastIndex;

    const full = match[0];
    const isClosing = full.startsWith("</");
    const tag = match[1].toLowerCase();
    const rawAttrs = match[2] || "";

    if (!ALLOWED_TAGS.has(tag)) {
      continue;
    }

    if (isClosing) {
      if (VOID_TAGS.has(tag)) continue;
      const idx = openStack.lastIndexOf(tag);
      if (idx !== -1) {
        while (openStack.length > idx) {
          const popped = openStack.pop()!;
          out.push(`</${popped}>`);
        }
      }
      continue;
    }

    const attrs = parseAttributes(rawAttrs);
    const renderedAttrs: string[] = [];

    if (tag === "a") {
      const safeHref = sanitizeEmailUrl(attrs.href, { allowMailto: true });
      if (!safeHref) {
        // Keep link text without broken/unsafe anchor
        continue;
      }
      renderedAttrs.push(`href="${escapeHtml(safeHref)}"`);
      renderedAttrs.push(`target="_blank"`);
      renderedAttrs.push(`rel="noopener noreferrer"`);
      renderedAttrs.push(`style="${TAG_EMAIL_STYLES.a}"`);
    } else if (tag === "img") {
      const safeSrc = sanitizeEmailUrl(attrs.src, { allowMailto: false });
      if (!safeSrc) continue;
      renderedAttrs.push(`src="${escapeHtml(safeSrc)}"`);
      renderedAttrs.push(`alt="${escapeHtml((attrs.alt || "").slice(0, 300))}"`);
      if (attrs.title) {
        renderedAttrs.push(`title="${escapeHtml(attrs.title.slice(0, 300))}"`);
      }
      const w = formatPositiveIntAttr(attrs.width);
      const h = formatPositiveIntAttr(attrs.height);
      if (w) renderedAttrs.push(`width="${w}"`);
      if (h) renderedAttrs.push(`height="${h}"`);
      renderedAttrs.push(`style="${TAG_EMAIL_STYLES.img}"`);
    } else if (TAG_EMAIL_STYLES[tag]) {
      renderedAttrs.push(`style="${TAG_EMAIL_STYLES[tag]}"`);
    }

    const attrString = renderedAttrs.length > 0 ? ` ${renderedAttrs.join(" ")}` : "";

    if (VOID_TAGS.has(tag)) {
      out.push(`<${tag}${attrString} />`);
    } else {
      openStack.push(tag);
      out.push(`<${tag}${attrString}>`);
    }
  }

  if (lastIndex < input.length) {
    out.push(input.slice(lastIndex));
  }

  while (openStack.length > 0) {
    out.push(`</${openStack.pop()!}>`);
  }

  return out.join("").trim();
}

export function plainTextToEmailHtml(text: string): string {
  const escaped = escapeHtml(text.trim());
  if (!escaped) return "";
  return escaped
    .split(/\n{2,}/)
    .map(
      (paragraph) =>
        `<p style="${TAG_EMAIL_STYLES.p}">${paragraph.replace(/\n/g, "<br />")}</p>`,
    )
    .join("");
}

export function htmlToPlainText(rawHtml: string): string {
  if (!rawHtml) return "";
  let text = sanitizeEmailHtml(rawHtml);

  text = text.replace(
    /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_m, href: string, inner: string) => {
      const label = inner.replace(/<[^>]+>/g, "").trim();
      const cleanHref = decodeBasicEntities(href).trim();
      if (!label || label === cleanHref) return cleanHref;
      return `${label} (${cleanHref})`;
    },
  );

  text = text.replace(
    /<img\b[^>]*alt=["']([^"']*)["'][^>]*>/gi,
    (_m, alt: string) => (alt.trim() ? `[Image: ${alt.trim()}] ` : ""),
  );
  text = text.replace(/<img\b[^>]*>/gi, "");

  text = text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<hr\s*\/?>/gi, "\n---\n")
    .replace(/<li\b[^>]*>/gi, "• ")
    .replace(/<\/li>/gi, "\n")
    .replace(/<\/(?:p|div|h1|h2|h3|h4|blockquote|ul|ol)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");

  text = decodeBasicEntities(text)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return text;
}

export function hasMeaningfulEmailContent(rawHtml: string): boolean {
  const sanitized = sanitizeEmailHtml(rawHtml);
  if (!sanitized) return false;
  if (/<img\b/i.test(sanitized)) return true;
  return htmlToPlainText(sanitized).trim().length > 0;
}
