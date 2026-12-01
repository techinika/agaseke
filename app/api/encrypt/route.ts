import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/authMiddleware";

const GENERAL_WORKER_URL =
  process.env.NEXT_PUBLIC_GENERAL_WORKER_URL || "http://localhost:8787";
const MAX_ENCRYPT_TEXT_LENGTH = 50_000;

export async function POST(request: NextRequest) {
  const authUser = await requireAuth(request);
  if (authUser instanceof NextResponse) return authUser;

  const internalSecret = process.env.INTERNAL_AUTH_SECRET;
  if (!internalSecret) {
    console.error("INTERNAL_AUTH_SECRET is not configured for /api/encrypt");
    return NextResponse.json(
      { error: "Encryption service is unavailable" },
      { status: 503 },
    );
  }

  try {
    const body = (await request.json().catch(() => null)) as { text?: unknown } | null;
    if (
      !body ||
      typeof body.text !== "string" ||
      body.text.length === 0 ||
      body.text.length > MAX_ENCRYPT_TEXT_LENGTH
    ) {
      return NextResponse.json(
        { error: "Valid text payload is required" },
        { status: 400 },
      );
    }

    const res = await fetch(`${GENERAL_WORKER_URL}/api/general/encrypt`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Internal-Auth": internalSecret,
      },
      body: JSON.stringify({ text: body.text }),
    });
    const data = await res.json();
    return NextResponse.json(data, { status: res.status });
  } catch (error) {
    console.error("Encryption proxy error:", error);
    return NextResponse.json({ error: "Encryption failed" }, { status: 500 });
  }
}
