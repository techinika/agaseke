import { describe, expect, it } from "vitest";
import { safeJsonLd } from "@/lib/safeJsonLd";
import {
  escapeHtml,
  sanitizeEmailUrl,
  sanitizeCalendarUrl,
  stripHeaderNewlines,
} from "@/workers/comms/src/services/sanitize";
import { timingSafeEqualString } from "@/workers/comms/src/snsVerify";

describe("safeJsonLd", () => {
  it("escapes HTML/script breakout characters while preserving valid JSON", () => {
    const payload = {
      name: '</script><script>alert(1)</script>',
      url: "https://agaseke.me/?a=1&b=2",
    };
    const serialized = safeJsonLd(payload);
    expect(serialized).not.toContain("</script>");
    expect(serialized).not.toContain("<");
    expect(serialized).not.toContain(">");
    expect(serialized).not.toContain("&");
    expect(serialized).toContain("\\u003c/script\\u003e");
    expect(JSON.parse(serialized)).toEqual(payload);
  });
});

describe("comms sanitization helpers", () => {
  it("escapes HTML special characters", () => {
    expect(escapeHtml(`<img src=x onerror="alert('xss')">`)).toBe(
      "&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;",
    );
  });

  it("rejects dangerous URL schemes in email links and calendar URLs", () => {
    expect(sanitizeEmailUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeEmailUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(sanitizeEmailUrl("https://agaseke.me/creator")).toBe(
      "https://agaseke.me/creator",
    );

    expect(sanitizeCalendarUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeCalendarUrl("data:text/html,evil")).toBeNull();
    expect(sanitizeCalendarUrl("data:text/calendar;charset=utf8,BEGIN:VCALENDAR")).toBe(
      "data:text/calendar;charset=utf8,BEGIN:VCALENDAR",
    );
  });

  it("strips CR/LF header injection sequences", () => {
    expect(stripHeaderNewlines("Creator\r\nBcc: attacker@evil.com")).toBe(
      "Creator Bcc: attacker@evil.com",
    );
  });

  it("compares secrets in constant time", () => {
    expect(timingSafeEqualString("super-secret-123", "super-secret-123")).toBe(true);
    expect(timingSafeEqualString("super-secret-123", "super-secret-124")).toBe(false);
    expect(timingSafeEqualString("short", "much-longer-secret")).toBe(false);
  });
});
