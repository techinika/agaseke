import { escapeHtml, sanitizeEmailHtml, sanitizeEmailUrl } from "./sanitize";

const VOID_TAGS = new Set(["br", "hr", "img"]);

function splitTopLevelHtmlBlocks(html: string): string[] {
  const blocks: string[] = [];
  const tokenRegex = /<\/?([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g;
  let depth = 0;
  let blockStart = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(html)) !== null) {
    const token = match[0];
    const tag = match[1].toLowerCase();
    const isClosing = token.startsWith("</");
    const isSelfClosing = VOID_TAGS.has(tag) || /\/>\s*$/.test(token);

    if (depth === 0 && match.index > blockStart) {
      const strayText = html.slice(blockStart, match.index).trim();
      if (strayText) blocks.push(strayText);
      blockStart = match.index;
    }

    if (isClosing) {
      if (depth > 0) depth -= 1;
      if (depth === 0) {
        const segment = html.slice(blockStart, tokenRegex.lastIndex).trim();
        if (segment) blocks.push(segment);
        blockStart = tokenRegex.lastIndex;
      }
    } else if (isSelfClosing) {
      if (depth === 0) {
        const segment = html.slice(blockStart, tokenRegex.lastIndex).trim();
        if (segment) blocks.push(segment);
        blockStart = tokenRegex.lastIndex;
      }
    } else {
      if (depth === 0) {
        blockStart = match.index;
      }
      depth += 1;
    }
  }

  if (blockStart < html.length) {
    const trailing = html.slice(blockStart).trim();
    if (trailing) blocks.push(trailing);
  }

  return blocks;
}

function visibleTextLength(html: string): number {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&[a-z0-9#]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim().length;
}

export function buildMidArticleSupportCtaHtml(params: {
  creatorName: string;
  creatorHandle: string;
  appUrl: string;
}): string {
  const safeName = escapeHtml(params.creatorName.trim() || "this creator");
  const cleanHandle = params.creatorHandle.trim().replace(/^@+/, "");
  const rawSupportUrl = cleanHandle
    ? `${params.appUrl.replace(/\/$/, "")}/${cleanHandle}`
    : params.appUrl;
  const safeUrl = escapeHtml(sanitizeEmailUrl(rawSupportUrl) || params.appUrl);

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" data-agaseke-mid-support-cta="true" style="margin:24px 0;background:#fff7ed;border:1px solid #fed7aa;border-radius:10px;">
  <tr>
    <td style="padding:20px 22px;text-align:center;">
      <p style="margin:0 0 6px;color:#9a3412;font-size:15px;font-weight:700;">
        Enjoying this article?
      </p>
      <p style="margin:0 0 14px;color:#7c2d12;font-size:13px;line-height:1.5;">
        If you&apos;ve been enjoying reading this, support ${safeName} so they can keep writing.
      </p>
      <a href="${safeUrl}"
         style="display:inline-block;padding:11px 24px;background:#ea580c;color:#ffffff;text-decoration:none;border-radius:8px;font-size:14px;font-weight:600;">
        Support ${safeName}
      </a>
    </td>
  </tr>
</table>`;
}

export function insertMidArticleSupportCta(params: {
  html: string;
  creatorName: string;
  creatorHandle: string;
  appUrl: string;
}): string {
  const sanitized = sanitizeEmailHtml(params.html);
  const ctaHtml = buildMidArticleSupportCtaHtml({
    creatorName: params.creatorName,
    creatorHandle: params.creatorHandle,
    appUrl: params.appUrl,
  });

  if (!sanitized) {
    return ctaHtml;
  }

  const blocks = splitTopLevelHtmlBlocks(sanitized);
  if (blocks.length <= 1) {
    return `${sanitized}\n${ctaHtml}`;
  }

  const weights = blocks.map((b) => Math.max(visibleTextLength(b), 12));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  const target = totalWeight / 2;

  let cumulative = 0;
  let bestSplitIndex = 1;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (let i = 0; i < blocks.length - 1; i++) {
    cumulative += weights[i];
    const distance = Math.abs(cumulative - target);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestSplitIndex = i + 1;
    }
  }

  const before = blocks.slice(0, bestSplitIndex).join("\n");
  const after = blocks.slice(bestSplitIndex).join("\n");
  return `${before}\n${ctaHtml}\n${after}`;
}
