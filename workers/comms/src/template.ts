import type { EmailTemplateData } from "./types";
import { escapeHtml, sanitizeEmailUrl } from "./services/sanitize";

export function renderEmailHtml(data: EmailTemplateData, appUrl: string, assetsUrl: string): string {
  const {
    headerColor = "#ea580c",
    headerTitle = "Agaseke",
    title,
    body,
    ctaText,
    ctaUrl,
    footerNote,
    extraContent = "",
    whiteLabel = false,
    brandName,
    brandLogoUrl,
  } = data;

  const safeBrandTitle = escapeHtml((brandName || headerTitle || "Creator").trim());
  const safeLogoUrl = sanitizeEmailUrl(brandLogoUrl);

  const headerHtml = whiteLabel
    ? `<td style="background: ${headerColor}; padding: 28px 24px; text-align: center;">
        ${
          safeLogoUrl
            ? `<img src="${escapeHtml(safeLogoUrl)}" alt="${safeBrandTitle}" width="56" height="56"
                   style="display:block;width:56px;height:56px;border-radius:9999px;object-fit:cover;margin:0 auto 12px;border:2px solid rgba(255,255,255,0.45);background:#ffffff;" />`
            : ""
        }
        <h1 style="margin: 0; color: #ffffff; font-size: 22px; font-weight: 700;">
          ${safeBrandTitle}
        </h1>
      </td>`
    : `<td style="background: ${headerColor}; padding: 32px 24px; text-align: center;">
        <h1 style="margin: 0; color: #ffffff; font-size: 22px; font-weight: 700;">
          ${headerTitle}
        </h1>
      </td>`;

  const footerHtml = whiteLabel
    ? `<td style="padding: 24px; border-top: 1px solid #eee; text-align: center;">
        ${
          footerNote
            ? `<p style="margin: 0 0 8px; color: #666; font-size: 12px; line-height: 1.5;">
                ${footerNote}
              </p>`
            : ""
        }
        <p style="margin: 0; color: #999; font-size: 11px; letter-spacing: 0.01em;">
          Sent via Agaseke
        </p>
      </td>`
    : `<td style="padding: 24px; border-top: 1px solid #eee; text-align: center;">
        <p style="margin: 0 0 8px; color: #888; font-size: 12px; line-height: 1.5;">
          ${footerNote || "Sent via Agaseke"}
        </p>
        <p style="margin: 0; color: #aaa; font-size: 11px;">
          &copy; ${new Date().getFullYear()} Agaseke. All rights reserved.
        </p>
        <p style="margin: 4px 0 0; color: #aaa; font-size: 11px;">
          ${appUrl}
        </p>
      </td>`;

  const safeCtaUrl = sanitizeEmailUrl(ctaUrl);
  const ctaBlock =
    ctaText && safeCtaUrl
      ? `<tr>
        <td align="center" style="padding: 0 24px 32px;">
          <a href="${escapeHtml(safeCtaUrl)}"
             style="display: inline-block; padding: 14px 36px; background: #ea580c; color: #ffffff;
                    text-decoration: none; border-radius: 8px; font-size: 15px; font-weight: 600;
                    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;">
            ${ctaText}
          </a>
        </td>
       </tr>`
      : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin: 0; padding: 0; background: #f5f5f5; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background: #f5f5f5; padding: 32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="background: #ffffff; border-radius: 12px; overflow: hidden;">
          <tr>
            ${headerHtml}
          </tr>
          <tr>
            <td style="padding: 32px 24px 8px;">
              ${
                title
                  ? `<h2 style="margin: 0 0 16px; color: #1a1a1a; font-size: 20px; font-weight: 600;">
                      ${title}
                    </h2>`
                  : ""
              }
              <div style="color: #555; font-size: 15px; line-height: 1.6;">
                ${body}
              </div>
            </td>
          </tr>
          ${ctaBlock}
          ${extraContent ? `<tr><td style="padding: 0 24px 24px;">${extraContent}</td></tr>` : ""}
          <tr>
            ${footerHtml}
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function renderEmailText(
  body: string,
  appUrl: string,
  options?: { whiteLabel?: boolean; footerNote?: string },
): string {
  const stripHtml = (html: string): string => {
    let formatted = html
      .replace(
        /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
        (_m, href: string, inner: string) => {
          const label = inner.replace(/<[^>]*>/g, "").trim();
          const cleanHref = href.trim();
          if (!label || label === cleanHref) return cleanHref;
          return `${label} (${cleanHref})`;
        },
      )
      .replace(/<img\b[^>]*alt=["']([^"']*)["'][^>]*>/gi, (_m, alt: string) =>
        alt.trim() ? `[Image: ${alt.trim()}] ` : "",
      )
      .replace(/<img\b[^>]*>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<hr\s*\/?>/gi, "\n---\n")
      .replace(/<li\b[^>]*>/gi, "• ")
      .replace(/<\/li>/gi, "\n")
      .replace(/<\/(?:p|div|h1|h2|h3|h4|h5|h6|blockquote|ul|ol|pre|figcaption)>/gi, "\n\n")
      .replace(/<[^>]*>/g, "");

    formatted = formatted
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    return formatted;
  };

  const cleanFooterNote = options?.footerNote ? stripHtml(options.footerNote) : "";
  const footerBase = options?.whiteLabel ? "Sent via Agaseke" : appUrl;
  const footer = cleanFooterNote ? `---\n${cleanFooterNote}\n${footerBase}` : `---\n${footerBase}`;
  return `${stripHtml(body)}\n\n${footer}`;
}
