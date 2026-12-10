import { NextRequest, NextResponse } from "next/server";
import { admin, adminDb } from "@/db/firebaseAdmin";
import { requireAuth } from "@/lib/authMiddleware";
import { isCurrencyCode } from "@/lib/money";
import {
  getPreferredPayoutMethod,
  normalizePayoutMethods,
  toLegacyPayoutFields,
  validatePayoutMethods,
  type CountryOptionRecord,
} from "@/lib/payouts/methods";

function cleanString(value: unknown, max = 120): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export async function POST(request: NextRequest) {
  const authUser = await requireAuth(request);
  if (authUser instanceof NextResponse) return authUser;

  let body: {
    country?: unknown;
    payoutCurrency?: unknown;
    payoutMethods?: unknown;
    preferredPayoutMethodId?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const countryCode = cleanString(body.country, 16).toUpperCase();
  const payoutCurrency = cleanString(body.payoutCurrency, 10).toUpperCase();
  const preferredId = cleanString(body.preferredPayoutMethodId, 64);

  if (!countryCode) {
    return NextResponse.json(
      { error: "Select your country from the list.", code: "COUNTRY_REQUIRED" },
      { status: 400 },
    );
  }

  if (!payoutCurrency || !isCurrencyCode(payoutCurrency)) {
    return NextResponse.json(
      { error: "Select a valid payout currency.", code: "INVALID_PAYOUT_CURRENCY" },
      { status: 400 },
    );
  }

  try {
    const creatorSnap = await adminDb
      .collection("creators")
      .where("uid", "==", authUser.uid)
      .limit(1)
      .get();

    if (creatorSnap.empty) {
      return NextResponse.json(
        { error: "Creator profile not found", code: "CREATOR_NOT_FOUND" },
        { status: 404 },
      );
    }

    const creatorDoc = creatorSnap.docs[0];
    const creatorData = (creatorDoc.data() || {}) as Record<string, unknown>;
    if (creatorData.verified !== true) {
      return NextResponse.json(
        {
          error: "Only verified creators can update payout services directly.",
          code: "CREATOR_NOT_VERIFIED",
        },
        { status: 403 },
      );
    }

    const [countrySnap, currencySnap] = await Promise.all([
      adminDb
        .collection("countries")
        .where("code", "==", countryCode)
        .limit(1)
        .get(),
      adminDb
        .collection("currencies")
        .where("code", "==", payoutCurrency)
        .limit(1)
        .get(),
    ]);

    if (countrySnap.empty) {
      return NextResponse.json(
        { error: "Selected country is not supported", code: "INVALID_COUNTRY" },
        { status: 400 },
      );
    }

    const currencyDocData = currencySnap.empty
      ? null
      : (currencySnap.docs[0].data() as { enabled?: unknown });
    if (currencySnap.empty || currencyDocData?.enabled === false) {
      return NextResponse.json(
        {
          error: "Selected payout currency is not enabled",
          code: "CURRENCY_NOT_CONFIGURED",
        },
        { status: 400 },
      );
    }

    const dbCountry: CountryOptionRecord = {
      id: countrySnap.docs[0].id,
      ...(countrySnap.docs[0].data() as Omit<CountryOptionRecord, "id">),
    };

    const normalizedMethods = normalizePayoutMethods(body.payoutMethods, preferredId);
    const validation = validatePayoutMethods(normalizedMethods, dbCountry);
    if (!validation.valid) {
      const firstMethodErr = Object.values(validation.errorsById)
        .flatMap((m) => Object.values(m))
        .find(Boolean);
      return NextResponse.json(
        {
          error: validation.formError || firstMethodErr || "Invalid payout details",
          code: "INVALID_PAYOUT_METHODS",
          errors: validation.errorsById,
        },
        { status: 400 },
      );
    }

    const preferredMethod = getPreferredPayoutMethod(normalizedMethods, preferredId);
    const resolvedCountryCode = cleanString(dbCountry.code, 16).toUpperCase() || countryCode;
    const legacy = toLegacyPayoutFields(
      preferredMethod,
      resolvedCountryCode,
      payoutCurrency,
    );

    const serverNow = admin.firestore.FieldValue.serverTimestamp();
    const preferredMethodId = preferredMethod?.id || "";

    const creatorUpdates: Record<string, unknown> = {
      verified: true,
      payoutMethods: normalizedMethods,
      preferredPayoutMethodId: preferredMethodId,
      payoutCurrency,
      verifiedPayoutCurrency: payoutCurrency,
      verifiedCountry: resolvedCountryCode,
      payoutPreference: legacy.payoutPreference,
      verifiedPayoutPreference: legacy.payoutPreference,
      payoutNumber: legacy.accountNumber,
      verifiedAccountNumber: legacy.accountNumber,
      verifiedAccountName: legacy.accountName,
      network: legacy.bankName,
      verifiedBankName: legacy.bankName,
      verifiedSwiftCode: legacy.swiftCode,
      verifiedRoutingCode: legacy.routingCode,
      verifiedIban: legacy.iban,
      verifiedBankCountry: legacy.bankCountry,
      verifiedPhoneCode: legacy.phoneCode,
      payoutMethodsUpdatedAt: serverNow,
      updatedAt: serverNow,
    };

    const approvedRequestsSnap = await adminDb
      .collection("verificationRequests")
      .where("uid", "==", authUser.uid)
      .where("status", "==", "approved")
      .limit(10)
      .get();

    const batch = adminDb.batch();
    batch.update(creatorDoc.ref, creatorUpdates);

    for (const reqDoc of approvedRequestsSnap.docs) {
      batch.update(reqDoc.ref, {
        country: resolvedCountryCode,
        payoutCurrency,
        payoutMethods: normalizedMethods,
        preferredPayoutMethodId: preferredMethodId,
        payoutPreference: legacy.payoutPreference,
        bankName: legacy.bankName,
        accountName: legacy.accountName,
        accountNumber: legacy.accountNumber,
        swiftCode: legacy.swiftCode || "N/A",
        routingCode: legacy.routingCode,
        iban: legacy.iban,
        bankCountry: legacy.bankCountry,
        phoneCode: legacy.phoneCode,
        ...(legacy.phoneNumber ? { phoneNumber: legacy.phoneNumber } : {}),
        updatedAt: serverNow,
      });
    }

    const logRef = adminDb.collection("activityLogs").doc();
    batch.set(logRef, {
      level: "info",
      category: "creator_settings",
      message: `Updated payout services (${normalizedMethods.length} method${normalizedMethods.length === 1 ? "" : "s"}, ${payoutCurrency}) for @${creatorDoc.id}`,
      creatorId: authUser.uid,
      creatorHandle: creatorDoc.id,
      payoutCurrency,
      country: resolvedCountryCode,
      preferredPayoutMethodId: preferredMethodId,
      methodCount: normalizedMethods.length,
      createdAt: serverNow,
    });

    await batch.commit();

    return NextResponse.json({
      ok: true,
      country: resolvedCountryCode,
      payoutCurrency,
      preferredPayoutMethodId: preferredMethodId,
      payoutMethods: normalizedMethods,
    });
  } catch (error) {
    console.error("Failed to update creator payout methods:", error);
    return NextResponse.json(
      { error: "Failed to update payout services" },
      { status: 500 },
    );
  }
}
