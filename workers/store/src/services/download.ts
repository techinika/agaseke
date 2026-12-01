import type { Env } from "../types";
import { firestoreRunQuery, firestoreGet, extractFirestoreDocument } from "../firestore";
import { logActivity } from "../logger";

export async function handleDownload(
  env: Env,
  productId: string,
  uid: string
): Promise<Response> {
  const productSnap = await firestoreGet(env, `storeProducts/${productId}`);
  if (!productSnap) {
    return new Response(JSON.stringify({ error: "Product not found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }

  const product = extractFirestoreDocument(productSnap.fields as Record<string, unknown>);
  if (product.type === "physical") {
    return new Response(JSON.stringify({ error: "Physical products cannot be downloaded" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }

  const orders = await firestoreRunQuery(env, "storeOrders", [
    { fieldPath: "buyerId", op: "EQUAL", value: uid },
  ]);

  const paidStatuses = new Set(["paid", "processing", "shipped", "delivered", "completed"]);
  const hasPaidOrder = (orders || []).some((doc) => {
    const fields = (doc as { fields?: Record<string, unknown> }).fields;
    if (!fields) return false;
    const order = extractFirestoreDocument(fields);
    const status = String(order.status || "").toLowerCase();
    const paymentStatus = String(order.paymentStatus || "").toLowerCase();
    if (!paidStatuses.has(status) && paymentStatus !== "paid") return false;
    if (String(order.productId || "") === productId) return true;
    if (Array.isArray(order.items)) {
      return order.items.some((entry) => {
        if (!entry || typeof entry !== "object") return false;
        const item = entry as Record<string, unknown>;
        const nestedProductId =
          item.product && typeof item.product === "object"
            ? (item.product as Record<string, unknown>).id
            : undefined;
        return String(item.productId || nestedProductId || "") === productId;
      });
    }
    return false;
  });

  if (!hasPaidOrder) {
    await logActivity(env, "warn", "store", `Download denied: no paid order for product=${productId}`, {
      uid,
      productId,
    });
    return new Response(JSON.stringify({ error: "Purchase required. You have not paid for this product." }), {
      status: 403,
      headers: { "content-type": "application/json" },
    });
  }

  const fileUrl = product.fileUrl as string | undefined;
  const publicId = product.publicId as string | undefined;
  const rawFileName = (product.fileName as string) || (product.name as string) || "download";
  const safeFileName = rawFileName
    .replace(/[\r\n\x00-\x1f\x7f"\\\/]/g, "_")
    .trim()
    .slice(0, 180) || "download";

  let storagePath = "";
  if (publicId) {
    storagePath = publicId;
  } else if (fileUrl) {
    try {
      const urlObj = new URL(fileUrl);
      storagePath = decodeURIComponent(urlObj.pathname).replace(/^\/+/, "");
    } catch {
      storagePath = "";
    }
  }

  const isInvalidStoragePath =
    !storagePath ||
    storagePath.length > 1024 ||
    storagePath.startsWith("/") ||
    storagePath.includes("..") ||
    storagePath.includes("\\") ||
    /[\x00-\x1f\x7f]/.test(storagePath);

  if (isInvalidStoragePath) {
    return new Response(JSON.stringify({ error: "Product file not found on storage" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }

  try {
    const object = await env.UPLOADS_BUCKET.get(storagePath);
    if (!object) {
      return new Response(JSON.stringify({ error: "Product file not found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }

    const contentType = object.httpMetadata?.contentType || "application/octet-stream";
    const disposition = `attachment; filename="${safeFileName}"`;

    await logActivity(env, "info", "store", `Download served for product=${productId}`, {
      uid,
      productId,
      fileName: safeFileName,
    });

    return new Response(object.body, {
      headers: {
        "content-type": contentType,
        "content-disposition": disposition,
        "x-content-type-options": "nosniff",
        "cache-control": "no-store, max-age=0",
      },
    });
  } catch (err) {
    console.error("Download error:", err);
    await logActivity(env, "error", "store", `Download failed for product=${productId}`, {
      uid,
      productId,
      error: String(err),
    });
    return new Response(JSON.stringify({ error: "Download failed" }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  }
}
