import { NextRequest, NextResponse } from "next/server";
import { admin, adminDb } from "@/db/firebaseAdmin";
import { requireAdmin } from "@/lib/authMiddleware";
import {
  computeNoticeExpiresAt,
  sanitizeNoticeUrl,
  serializeNoticeDoc,
  type NoticeActionType,
  type NoticeAudience,
  type NoticeDurationPreset,
} from "@/lib/notices";

const COLLECTION = "systemNotices";
const VALID_PRESETS = new Set<NoticeDurationPreset>([
  "24h",
  "3d",
  "7d",
  "14d",
  "30d",
  "never",
  "custom",
]);

function cleanString(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLen);
}

export async function GET(request: NextRequest) {
  const authUser = await requireAdmin(request);
  if (authUser instanceof NextResponse) return authUser;

  try {
    const snap = await adminDb
      .collection(COLLECTION)
      .orderBy("createdAt", "desc")
      .limit(100)
      .get();

    const notices = snap.docs.map((doc) =>
      serializeNoticeDoc(doc.id, doc.data() as Record<string, unknown>),
    );

    return NextResponse.json({ notices });
  } catch (error) {
    console.error("Failed to list system notices:", error);
    return NextResponse.json(
      { error: "Failed to load notices" },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  const authUser = await requireAdmin(request);
  if (authUser instanceof NextResponse) return authUser;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const title = cleanString(body.title, 120);
  const description = cleanString(body.description, 600);
  if (title.length < 2) {
    return NextResponse.json(
      { error: "Title must be at least 2 characters" },
      { status: 400 },
    );
  }
  if (description.length < 2) {
    return NextResponse.json(
      { error: "Description must be at least 2 characters" },
      { status: 400 },
    );
  }

  const audience: NoticeAudience =
    body.audience === "creators" ? "creators" : "all";
  const actionType: NoticeActionType =
    body.actionType === "link" ? "link" : "dismiss";
  const rawActionUrl = cleanString(body.actionUrl, 500);
  const safeActionUrl =
    actionType === "link" ? sanitizeNoticeUrl(rawActionUrl) : null;

  if (actionType === "link" && !safeActionUrl) {
    return NextResponse.json(
      { error: "Please enter a valid http(s) or relative (/...) URL for link actions" },
      { status: 400 },
    );
  }

  const actionLabel =
    cleanString(body.actionLabel, 48) ||
    (actionType === "link" ? "Learn more" : "Got it");

  const durationPreset: NoticeDurationPreset = VALID_PRESETS.has(
    body.durationPreset as NoticeDurationPreset,
  )
    ? (body.durationPreset as NoticeDurationPreset)
    : "7d";
  const customExpiresAt = cleanString(body.expiresAt, 64) || null;
  const expiresAtIso = computeNoticeExpiresAt(durationPreset, customExpiresAt);

  if (durationPreset === "custom" && (!expiresAtIso || Date.parse(expiresAtIso) <= Date.now())) {
    return NextResponse.json(
      { error: "Custom expiration must be a valid future date and time" },
      { status: 400 },
    );
  }

  const active = body.active !== false;

  try {
    const now = admin.firestore.FieldValue.serverTimestamp();
    const docRef = adminDb.collection(COLLECTION).doc();
    const record = {
      title,
      description,
      actionType,
      actionLabel,
      actionUrl: safeActionUrl,
      audience,
      active,
      durationPreset,
      expiresAt: expiresAtIso,
      createdBy: authUser.uid,
      createdAt: now,
      updatedAt: now,
    };
    await docRef.set(record);

    const created = await docRef.get();
    return NextResponse.json(
      {
        ok: true,
        notice: serializeNoticeDoc(
          created.id,
          (created.data() || {}) as Record<string, unknown>,
        ),
      },
      { status: 201 },
    );
  } catch (error) {
    console.error("Failed to create system notice:", error);
    return NextResponse.json(
      { error: "Failed to create notice" },
      { status: 500 },
    );
  }
}

export async function PATCH(request: NextRequest) {
  const authUser = await requireAdmin(request);
  if (authUser instanceof NextResponse) return authUser;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const id = cleanString(body.id, 128);
  if (!id) {
    return NextResponse.json({ error: "Notice id is required" }, { status: 400 });
  }

  const ref = adminDb.collection(COLLECTION).doc(id);
  const existing = await ref.get();
  if (!existing.exists) {
    return NextResponse.json({ error: "Notice not found" }, { status: 404 });
  }

  const updates: Record<string, unknown> = {
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };

  if (typeof body.active === "boolean") {
    updates.active = body.active;
  }

  if (body.title !== undefined) {
    const title = cleanString(body.title, 120);
    if (title.length < 2) {
      return NextResponse.json(
        { error: "Title must be at least 2 characters" },
        { status: 400 },
      );
    }
    updates.title = title;
  }

  if (body.description !== undefined) {
    const description = cleanString(body.description, 600);
    if (description.length < 2) {
      return NextResponse.json(
        { error: "Description must be at least 2 characters" },
        { status: 400 },
      );
    }
    updates.description = description;
  }

  if (body.audience !== undefined) {
    updates.audience = body.audience === "creators" ? "creators" : "all";
  }

  if (body.actionType !== undefined) {
    const actionType: NoticeActionType =
      body.actionType === "link" ? "link" : "dismiss";
    updates.actionType = actionType;
    if (actionType === "link") {
      const safeUrl = sanitizeNoticeUrl(cleanString(body.actionUrl, 500));
      if (!safeUrl) {
        return NextResponse.json(
          { error: "Please enter a valid http(s) or relative (/...) URL" },
          { status: 400 },
        );
      }
      updates.actionUrl = safeUrl;
    } else {
      updates.actionUrl = null;
    }
  } else if (body.actionUrl !== undefined) {
    const safeUrl = sanitizeNoticeUrl(cleanString(body.actionUrl, 500));
    if (!safeUrl) {
      return NextResponse.json(
        { error: "Please enter a valid http(s) or relative (/...) URL" },
        { status: 400 },
      );
    }
    updates.actionUrl = safeUrl;
  }

  if (body.actionLabel !== undefined) {
    const label = cleanString(body.actionLabel, 48);
    if (label) updates.actionLabel = label;
  }

  if (body.durationPreset !== undefined) {
    const durationPreset: NoticeDurationPreset = VALID_PRESETS.has(
      body.durationPreset as NoticeDurationPreset,
    )
      ? (body.durationPreset as NoticeDurationPreset)
      : "7d";
    const customExpiresAt = cleanString(body.expiresAt, 64) || null;
    const expiresAtIso = computeNoticeExpiresAt(durationPreset, customExpiresAt);
    if (
      durationPreset === "custom" &&
      (!expiresAtIso || Date.parse(expiresAtIso) <= Date.now())
    ) {
      return NextResponse.json(
        { error: "Custom expiration must be a valid future date and time" },
        { status: 400 },
      );
    }
    updates.durationPreset = durationPreset;
    updates.expiresAt = expiresAtIso;
  }

  try {
    await ref.update(updates);
    const updated = await ref.get();
    return NextResponse.json({
      ok: true,
      notice: serializeNoticeDoc(
        updated.id,
        (updated.data() || {}) as Record<string, unknown>,
      ),
    });
  } catch (error) {
    console.error("Failed to update system notice:", error);
    return NextResponse.json(
      { error: "Failed to update notice" },
      { status: 500 },
    );
  }
}

export async function DELETE(request: NextRequest) {
  const authUser = await requireAdmin(request);
  if (authUser instanceof NextResponse) return authUser;

  const idFromQuery = cleanString(request.nextUrl.searchParams.get("id"), 128);
  let id = idFromQuery;
  if (!id) {
    try {
      const body = (await request.json()) as { id?: unknown };
      id = cleanString(body.id, 128);
    } catch {
      // ignore empty body
    }
  }

  if (!id) {
    return NextResponse.json({ error: "Notice id is required" }, { status: 400 });
  }

  try {
    await adminDb.collection(COLLECTION).doc(id).delete();
    return NextResponse.json({ ok: true, id });
  } catch (error) {
    console.error("Failed to delete system notice:", error);
    return NextResponse.json(
      { error: "Failed to delete notice" },
      { status: 500 },
    );
  }
}
