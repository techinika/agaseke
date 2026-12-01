import type { EmailService, Env } from "../types";
import { buildCreatorSenderAddress } from "../ses";
import { fetchContentDoc, fetchCreatorBranding, fetchCreatorEmail, fetchSupporters } from "./helpers";
import { escapeHtml, plainTextToEmailHtml, sanitizeEmailUrl } from "./sanitize";
import { insertMidArticleSupportCta } from "./contentHtml";

function normalizePath(path: unknown, fallbackHandle?: unknown): string {
  if (typeof path === "string" && path.startsWith("/")) return path;
  if (typeof fallbackHandle === "string" && fallbackHandle) {
    return `/${fallbackHandle}/community`;
  }
  return "/creator/content";
}

export const contentNew: EmailService = {
  purpose: "content_new",
  async resolveRecipients(data, env) {
    const creatorHandle =
      typeof data.creatorHandle === "string" ? data.creatorHandle.trim() : "";
    const creatorUid =
      typeof data.creatorUid === "string" ? data.creatorUid.trim() : "";
    const { emails, names } = await fetchSupporters(
      (data.creatorId as string) || creatorHandle,
      env || (data.env as Env),
      { creatorHandle: creatorHandle || undefined, creatorUid: creatorUid || undefined },
    );
    return {
      to: emails,
      recipientMeta: Object.fromEntries(emails.map((e) => [e, { name: names[e] }])),
    };
  },
  async resolveSender(data, env) {
    const handle = String(data.creatorHandle || data.creatorId || "").trim();
    const branding = await fetchCreatorBranding(handle, env, data);
    return buildCreatorSenderAddress({
      displayName: branding.brandName,
      handle,
      domain: "comms.agaseke.me",
    });
  },
  buildSubject(data) {
    const brandName = String(
      data.emailBrandName || data.creatorName || data.creatorHandle || "Creator",
    ).trim();
    const contentTitle =
      typeof data.contentTitle === "string" ? data.contentTitle.trim() : "";
    const isArticle = data.contentKind === "article" || Boolean(data.htmlContent);
    if (isArticle && contentTitle) {
      return `${contentTitle} — ${brandName}`;
    }
    if (contentTitle) {
      return `${brandName}: ${contentTitle}`;
    }
    return `New content from ${brandName}!`;
  },
  async buildTemplateData(data, env) {
    const handle = String(data.creatorHandle || data.creatorId || "").trim();
    const branding = await fetchCreatorBranding(handle, env, data);
    const appUrl = String(data.appUrl || env?.APP_URL || "https://agaseke.me").replace(/\/$/, "");
    const contentId = typeof data.contentId === "string" ? data.contentId.trim() : "";

    let rawHtml = typeof data.htmlContent === "string" ? data.htmlContent : "";
    let rawDescription =
      typeof data.contentDescription === "string" ? data.contentDescription : "";
    let contentTitle =
      typeof data.contentTitle === "string" ? data.contentTitle.trim() : "";
    let contentSlug =
      typeof data.contentSlug === "string" ? data.contentSlug.trim() : "";
    let rawCoverUrl = typeof data.coverUrl === "string" ? data.coverUrl.trim() : "";
    let contentKind = typeof data.contentKind === "string" ? data.contentKind : "";
    let isPrivate = data.contentType === "private";

    if ((!rawHtml || !contentTitle) && contentId && env?.FIREBASE_PROJECT_ID) {
      const docFallback = await fetchContentDoc(contentId, env);
      if (docFallback) {
        if (!rawHtml) rawHtml = docFallback.htmlContent;
        if (!rawDescription) rawDescription = docFallback.description;
        if (!contentTitle) contentTitle = docFallback.title;
        if (!contentSlug) contentSlug = docFallback.slug;
        if (!rawCoverUrl) rawCoverUrl = docFallback.coverUrl;
        if (!contentKind) contentKind = docFallback.type;
        if (docFallback.isPrivate) isPrivate = true;
      }
    }

    const isArticle = contentKind === "article" || Boolean(rawHtml.trim());
    const safeBrand = escapeHtml(branding.brandName);
    const safeTitle = contentTitle ? escapeHtml(contentTitle) : `${safeBrand} published new content`;
    const safeCoverUrl = !isPrivate ? sanitizeEmailUrl(rawCoverUrl) : null;

    const ctaUrl =
      isArticle && contentSlug
        ? `${appUrl}/articles/${encodeURIComponent(contentSlug)}`
        : contentId && handle
          ? `${appUrl}/${handle}/community/${encodeURIComponent(contentId)}`
          : handle
            ? `${appUrl}/${handle}/community`
            : appUrl;

    if (isArticle) {
      const sourceHtml = rawHtml.trim() ? rawHtml : plainTextToEmailHtml(rawDescription);
      const newsletterBody = insertMidArticleSupportCta({
        html: sourceHtml,
        creatorName: branding.brandName,
        creatorHandle: handle,
        appUrl,
      });

      const coverHtml = safeCoverUrl
        ? `<img src="${escapeHtml(safeCoverUrl)}" alt="${safeTitle}" style="display:block;width:100%;max-height:320px;object-fit:cover;border-radius:10px;margin:0 0 20px;" />`
        : "";
      const privateBanner = isPrivate
        ? `<p style="margin:0 0 16px;padding:10px 14px;background:#f5f3ff;border-left:3px solid #8b5cf6;border-radius:0 6px 6px 0;color:#6d28d9;font-size:13px;font-weight:600;">Exclusive newsletter for supporters</p>`
        : "";

      return {
        headerColor: isPrivate ? "#7c3aed" : "#ea580c",
        headerTitle: safeBrand,
        whiteLabel: true,
        brandName: branding.brandName,
        brandLogoUrl: branding.brandLogoUrl,
        title: safeTitle,
        body: `${coverHtml}${privateBanner}<div class="agaseke-article-newsletter">${newsletterBody}</div>`,
        ctaText: contentSlug ? "Read Article on Web" : "Open Community Page",
        ctaUrl,
        footerNote: `Newsletter by ${safeBrand} · You are receiving this email because you supported ${safeBrand}.`,
      };
    }

    const postBodyHtml = plainTextToEmailHtml(rawDescription);
    return {
      headerColor: isPrivate ? "#7c3aed" : "#ea580c",
      headerTitle: safeBrand,
      whiteLabel: true,
      brandName: branding.brandName,
      brandLogoUrl: branding.brandLogoUrl,
      title: `${safeBrand} posted: ${safeTitle}`,
      body: `${isPrivate ? `<p style="color:#6d28d9;font-weight:600;margin:0 0 12px;">Exclusive for supporters</p>` : ""}${postBodyHtml}`,
      ctaText: "Open Community Page",
      ctaUrl,
      footerNote: `From ${safeBrand} · You are receiving this email because you supported ${safeBrand}.`,
    };
  },
};

export const contentComment: EmailService = {
  purpose: "content_comment",
  async resolveRecipients(data) {
    const email = await fetchCreatorEmail(
      (data.creatorUid as string) || "",
      data.env as Env,
      (data.creatorHandle as string) || undefined,
    );
    if (!email) return { to: [] };
    return {
      to: email,
      recipientMeta: {
        [email]: {
          name: (data.creatorName as string) || undefined,
          handle: (data.creatorHandle as string) || undefined,
        },
      },
    };
  },
  buildSubject(data) {
    const commenter = String(data.commenterName || "Someone");
    const kind = data.contentKind === "article" ? "article" : "post";
    const title = typeof data.contentTitle === "string" ? data.contentTitle.trim() : "";
    return title
      ? `${commenter} commented on "${title}"`
      : `${commenter} commented on your ${kind} on Agaseke`;
  },
  async buildTemplateData(data) {
    const commenter = escapeHtml(String(data.commenterName || "Someone"));
    const kind = data.contentKind === "article" ? "article" : "post";
    const rawTitle = typeof data.contentTitle === "string" ? data.contentTitle.trim() : "";
    const safeTitle = rawTitle ? escapeHtml(rawTitle) : `your ${kind}`;
    const rawComment = typeof data.commentText === "string" ? data.commentText.trim() : "";
    const excerpt = rawComment.slice(0, 300);
    const safeExcerpt = escapeHtml(excerpt);
    const actionVerb = data.isReply ? "replied to a comment on" : "commented on";
    const ctaPath = normalizePath(data.contentPath, data.creatorHandle);

    return {
      headerColor: "#C40000",
      headerTitle: "New Comment",
      title: `${commenter} ${actionVerb} ${rawTitle ? `"${safeTitle}"` : `your ${kind}`}`,
      body: `${
        safeExcerpt
          ? `<div style="background:#f8f9fa;border-left:3px solid #C40000;padding:12px 16px;margin:12px 0;border-radius:4px;">
               <p style="margin:0;color:#333;font-style:italic;">"${safeExcerpt}${rawComment.length > 300 ? "..." : ""}"</p>
             </div>`
          : `<p>${commenter} left a new comment on your ${kind} on Agaseke.</p>`
      }
      <p style="color:#666;">Head back to your ${kind} to read and reply to the conversation.</p>`,
      ctaText: data.contentKind === "article" ? "View Article" : "View Post",
      ctaUrl: `${data.appUrl}${ctaPath}`,
    };
  },
};

export const contentLikesMilestone: EmailService = {
  purpose: "content_likes_milestone",
  async resolveRecipients(data) {
    const email = await fetchCreatorEmail(
      (data.creatorUid as string) || "",
      data.env as Env,
      (data.creatorHandle as string) || undefined,
    );
    if (!email) return { to: [] };
    return {
      to: email,
      recipientMeta: {
        [email]: {
          name: (data.creatorName as string) || undefined,
          handle: (data.creatorHandle as string) || undefined,
        },
      },
    };
  },
  buildSubject(data) {
    const milestone = Number(data.milestone || 10);
    const kind = data.contentKind === "article" ? "article" : "post";
    const title = typeof data.contentTitle === "string" ? data.contentTitle.trim() : "";
    return title
      ? `Your ${kind} "${title}" reached ${milestone} likes on Agaseke!`
      : `Your ${kind} reached ${milestone} likes on Agaseke!`;
  },
  async buildTemplateData(data) {
    const milestone = Number(data.milestone || 10);
    const kind = data.contentKind === "article" ? "article" : "post";
    const rawTitle = typeof data.contentTitle === "string" ? data.contentTitle.trim() : "";
    const safeTitle = rawTitle ? `"${escapeHtml(rawTitle)}"` : `your ${kind}`;
    const ctaPath = normalizePath(data.contentPath, data.creatorHandle);

    return {
      headerColor: "#C40000",
      headerTitle: `${milestone} Likes Reached`,
      title: `Your ${kind} just hit ${milestone} likes!`,
      body: `<p>Great news — ${rawTitle ? `your ${kind} <strong>${safeTitle}</strong>` : `your ${kind}`} has reached <strong>${milestone} likes</strong> on Agaseke.</p>
             <p style="color:#666;">Keep engaging with your supporters or share a quick update with your community.</p>`,
      ctaText: data.contentKind === "article" ? "Open Article" : "Open Post",
      ctaUrl: `${data.appUrl}${ctaPath}`,
    };
  },
};
