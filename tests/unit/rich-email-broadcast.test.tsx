import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { render, screen } from "@testing-library/react";
import {
  hasMeaningfulEmailContent,
  htmlToPlainText,
  sanitizeEmailHtml,
  sanitizeEmailUrl,
} from "@/lib/emailSanitizer";
import {
  sanitizeEmailHtml as workerSanitizeEmailHtml,
  plainTextToEmailHtml as workerPlainTextToEmailHtml,
} from "../../workers/comms/src/services/sanitize";
import BroadcastEmailModal from "@/components/pages/Dashboards/supporterspage/BroadcastEmailModal";

interface EmailServiceLike {
  buildSubject(data: Record<string, unknown>): string;
  buildTemplateData(
    data: Record<string, unknown>,
    env: Record<string, unknown>,
  ): Promise<{
    headerColor: string;
    headerTitle: string;
    title: string;
    body: string;
    ctaText?: string;
    ctaUrl?: string;
    footerNote?: string;
  }>;
}

vi.mock("@/auth/AuthContext", () => ({
  useAuth: () => ({
    creator: { uid: "creator-1", handle: "aline", name: "Aline" },
  }),
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

describe("rich-text email sanitization & worker templates", () => {
  it("keeps formatting, inline links, and centered images while stripping XSS", () => {
    const dirtyHtml = `
      <h2>Hello [NAME]</h2>
      <p>Check out our <a href="https://agaseke.me/explore" onclick="alert(1)">new release</a>!</p>
      <img src="https://assets.agaseke.me/agaseke/posts/hero.png" alt="Launch banner" onerror="evil()" />
      <p><a href="javascript:alert(2)">Bad link</a></p>
      <img src="data:image/svg+xml,<svg onload=alert(3)>" alt="Bad image" />
      <script>fetch('https://evil.test')</script>
      <iframe src="https://evil.test/frame"></iframe>
    `;

    const clean = sanitizeEmailHtml(dirtyHtml);
    expect(clean).toContain("<h2");
    expect(clean).toContain('href="https://agaseke.me/explore"');
    expect(clean).toContain('src="https://assets.agaseke.me/agaseke/posts/hero.png"');
    expect(clean).toContain("margin:16px auto");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("onerror");
    expect(clean).not.toContain("javascript:");
    expect(clean).not.toContain("data:image/svg");
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("<iframe");
    expect(clean).toContain("Bad link");

    const plain = htmlToPlainText(clean);
    expect(plain).toContain("Hello [NAME]");
    expect(plain).toContain("new release (https://agaseke.me/explore)");
    expect(plain).toContain("[Image: Launch banner]");

    expect(hasMeaningfulEmailContent("<p></p>")).toBe(false);
    expect(
      hasMeaningfulEmailContent(
        '<p><img src="https://assets.agaseke.me/agaseke/photo.png" alt="Photo" /></p>',
      ),
    ).toBe(true);
    expect(sanitizeEmailUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeEmailUrl("mailto:team@agaseke.me", { allowMailto: true })).toBe(
      "mailto:team@agaseke.me",
    );
  });

  it("builds rich broadcast templates with creator branding, inline images, and safe CTA", async () => {
    const broadcastPath = new URL(
      "../../workers/comms/src/services/broadcast.ts",
      import.meta.url,
    ).pathname;
    const templatePath = new URL(
      "../../workers/comms/src/template.ts",
      import.meta.url,
    ).pathname;
    const { broadcast } = (await import(broadcastPath)) as {
      broadcast: EmailServiceLike;
    };
    const { renderEmailText } = (await import(templatePath)) as {
      renderEmailText: (body: string, appUrl: string) => string;
    };

    expect(
      workerSanitizeEmailHtml(
        '<p>Safe</p><img src="https://assets.agaseke.me/a.png" onerror="x()" />',
      ),
    ).not.toContain("onerror");
    expect(workerPlainTextToEmailHtml("Hello\nWorld")).toContain("<br />");

    const templateData = await broadcast.buildTemplateData(
      {
        subject: "Big Update <script>",
        htmlMessage:
          '<p>Hi [NAME],</p><img src="https://assets.agaseke.me/photo.jpg" alt="Update" /><p>Read <a href="https://agaseke.me/aline">here</a></p>',
        senderName: "Aline Studio",
        ctaText: "View Page",
        ctaUrl: "https://agaseke.me/aline",
      },
      {},
    );

    expect(templateData.headerTitle).toBe("Aline Studio");
    expect(templateData.title).toContain("Big Update &lt;script&gt;");
    expect(templateData.body).toContain('src="https://assets.agaseke.me/photo.jpg"');
    expect(templateData.body).toContain('href="https://agaseke.me/aline"');
    expect(templateData.ctaText).toBe("View Page");
    expect(templateData.ctaUrl).toBe("https://agaseke.me/aline");
    expect(templateData.footerNote).toContain("Aline Studio");

    const blockedCta = await broadcast.buildTemplateData(
      {
        subject: "Update",
        message: "Line 1\nLine 2",
        ctaText: "Click",
        ctaUrl: "javascript:alert(1)",
      },
      {},
    );
    expect(blockedCta.ctaUrl).toBeUndefined();
    expect(blockedCta.headerTitle).toBe("Agaseke Update");
    expect(blockedCta.body).toContain("Line 1<br />Line 2");

    const plainText = renderEmailText(templateData.body, "https://agaseke.me");
    expect(plainText).toContain("Hi [NAME],");
    expect(plainText).toContain("here (https://agaseke.me/aline)");
    expect(plainText).toContain("---\nhttps://agaseke.me");
  });

  it("builds verification revoked feedback emails with escaped reason", async () => {
    const verificationPath = new URL(
      "../../workers/comms/src/services/verification.ts",
      import.meta.url,
    ).pathname;
    const { verificationFeedback } = (await import(verificationPath)) as {
      verificationFeedback: EmailServiceLike;
    };

    const subject = verificationFeedback.buildSubject({
      approved: false,
      revoked: true,
    });
    expect(subject.toLowerCase()).toContain("revoked");

    const tpl = await verificationFeedback.buildTemplateData(
      {
        approved: false,
        revoked: true,
        creatorName: "Aline",
        reason: "Document expired <check>",
        appUrl: "https://agaseke.me",
      },
      { APP_URL: "https://agaseke.me" },
    );
    expect(tpl.title.toLowerCase()).toContain("revoked");
    expect(tpl.body).toContain("Document expired &lt;check&gt;");
    expect(tpl.ctaUrl).toBe("https://agaseke.me/creator/settings?tab=verification");
  });

  it("saves admin broadcast history via /api/admin/broadcasts", async () => {
    vi.resetModules();
    const added: Record<string, unknown>[] = [];
    vi.doMock("@/db/firebaseAdmin", () => ({
      admin: { firestore: { FieldValue: { serverTimestamp: () => "TS" } } },
      adminDb: {
        collection: () => ({
          add: vi.fn(async (data: Record<string, unknown>) => {
            added.push(data);
            return { id: "bc_1" };
          }),
        }),
      },
    }));
    vi.doMock("@/lib/authMiddleware", () => ({
      requireAdmin: vi.fn(async () => ({
        uid: "admin-1",
        email: "admin@agaseke.me",
        isAdmin: true,
      })),
    }));

    const { POST } = await import("@/app/api/admin/broadcasts/route");
    const res = await POST(
      new NextRequest("http://localhost/api/admin/broadcasts", {
        method: "POST",
        body: JSON.stringify({
          subject: "Platform Update",
          htmlMessage:
            '<p>Hello</p><img src="https://assets.agaseke.me/pic.png" alt="Pic" /><script>alert(1)</script>',
          targetLabel: "ALL",
          sentCount: 25,
          status: "success",
        }),
      }),
    );

    expect(res.status).toBe(201);
    expect(added[0].htmlMessage).not.toContain("<script>");
    expect(added[0].htmlMessage).toContain('src="https://assets.agaseke.me/pic.png"');
    expect(added[0].sentCount).toBe(25);

    vi.doUnmock("@/db/firebaseAdmin");
    vi.doUnmock("@/lib/authMiddleware");
  });

  it("renders creator BroadcastEmailModal with rich composer toolbar and preview tab", () => {
    render(
      <BroadcastEmailModal
        emailForm={{
          subject: "Hello supporters",
          htmlMessage: "<p>Thank you <strong>[NAME]</strong>!</p>",
          message: "Thank you [NAME]!",
        }}
        setEmailForm={vi.fn()}
        onClose={vi.fn()}
        onSend={vi.fn()}
        sending={false}
        recipientCount={5}
        creatorName="Aline"
        creatorHandle="aline"
      />,
    );

    expect(screen.getByText("Email Your Supporters")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /compose/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /email preview/i })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /insert image in message/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /insert or edit link/i })).toBeInTheDocument();
  });
});
