/**
 * Serializes JSON-LD data safely for embedding inside a `<script type="application/ld+json">` tag.
 * Escapes HTML-significant characters (`<`, `>`, `&`) as Unicode escapes so user-controlled
 * values cannot break out of the script element.
 */
export function safeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}
