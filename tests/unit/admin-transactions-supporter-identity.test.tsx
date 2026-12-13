import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextRequest } from "next/server";

describe("Admin transactions supporter identity resolution and UI", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("resolves logged-in supporter profile names and emails without resolving anonymous rows", async () => {
    const profileLookups: string[] = [];

    const txDocs = [
      {
        id: "tx-signed-momo",
        data: () => ({
          ref: "PP-SIGNED-1",
          type: "support",
          status: "successful",
          paymentMethod: "momo",
          amount: 2000,
          currency: "RWF",
          creatorId: "aline",
          supporterId: "uid-supporter-1",
          buyerId: "uid-supporter-1",
          phone: "0781234567",
          createdAt: "2026-12-10T10:00:00.000Z",
        }),
      },
      {
        id: "tx-anon",
        data: () => ({
          ref: "PP-ANON-1",
          type: "support",
          status: "successful",
          paymentMethod: "momo",
          amount: 1000,
          currency: "RWF",
          creatorId: "aline",
          supporterId: "uid-should-not-resolve",
          anonymous: true,
          phone: "0789999999",
          createdAt: "2026-12-10T09:00:00.000Z",
        }),
      },
    ];

    vi.doMock("@/lib/authMiddleware", () => ({
      requireAdmin: vi.fn(async () => ({
        uid: "admin-1",
        email: "admin@agaseke.me",
        isAdmin: true,
      })),
    }));

    vi.doMock("@/db/firebaseAdmin", () => ({
      adminDb: {
        getAll: vi.fn(async (...refs: Array<{ collectionName: string; id: string }>) => {
          return refs.map((ref) => {
            if (ref.collectionName === "creators") {
              return {
                id: ref.id,
                exists: ref.id === "aline",
                data: () => ({ name: "Aline Uwase" }),
              };
            }
            if (ref.collectionName === "profiles") {
              profileLookups.push(ref.id);
              if (ref.id === "uid-supporter-1") {
                return {
                  id: ref.id,
                  exists: true,
                  data: () => ({
                    displayName: "Jean Claude",
                    email: "jean@example.com",
                  }),
                };
              }
            }
            return { id: ref.id, exists: false, data: () => ({}) };
          });
        }),
        collection: (collectionName: string) => {
          if (collectionName === "creators" || collectionName === "profiles") {
            return {
              doc: (id: string) => ({ collectionName, id }),
            };
          }
          const makeTxQuery = (isWhere = false) => ({
            where: () => makeTxQuery(true),
            select: () => ({
              get: async () => ({ docs: isWhere ? [] : txDocs }),
              orderBy: () => makeTxQuery(isWhere),
            }),
            orderBy: () => makeTxQuery(isWhere),
            offset: () => makeTxQuery(isWhere),
            limit: () => makeTxQuery(isWhere),
            get: async () => ({ docs: isWhere ? [] : txDocs }),
            count: () => ({
              get: async () => ({ data: () => ({ count: isWhere ? 0 : txDocs.length }) }),
            }),
          });
          return makeTxQuery();
        },
      },
    }));

    const { GET } = await import("@/app/api/admin/transactions/route");
    const res = await GET(
      new NextRequest("https://agaseke.me/api/admin/transactions?page=1&pageSize=25"),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      transactions: Array<{
        ref: string;
        payerName: string;
        payerEmail: string;
        anonymous: boolean;
        supporterId: string;
      }>;
    };

    expect(profileLookups).toEqual(["uid-supporter-1"]);
    expect(body.transactions[0]).toMatchObject({
      ref: "PP-SIGNED-1",
      payerName: "Jean Claude",
      payerEmail: "jean@example.com",
      anonymous: false,
      supporterId: "uid-supporter-1",
    });
    expect(body.transactions[1]).toMatchObject({
      ref: "PP-ANON-1",
      payerName: "",
      payerEmail: "",
      anonymous: true,
    });
  });

  it("displays non-anonymous email or signed-in fallback in table and Details modal instead of Anonymous", async () => {
    vi.doMock("@/db/firebase", () => ({
      auth: {
        currentUser: {
          uid: "admin-1",
          email: "admin@agaseke.me",
          getIdToken: vi.fn(async () => "admin-token"),
        },
      },
    }));

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            transactions: [
              {
                id: "tx-email-only",
                ref: "PP-EMAIL-ONLY-1",
                providerRef: "PP-EMAIL-ONLY-1",
                orderTrackingId: "",
                type: "support",
                status: "successful",
                paymentMethod: "card",
                amount: 5000,
                currency: "RWF",
                sourceCurrency: "",
                sourceAmountMinor: 0,
                fxRate: 0,
                creatorId: "aline",
                creatorUid: "creator-1",
                creatorName: "Aline Uwase",
                supporterId: "uid-supporter-2",
                buyerId: "uid-supporter-2",
                initiatedBy: "uid-supporter-2",
                anonymous: false,
                payerName: "",
                payerEmail: "supporter2@example.com",
                phone: "",
                productId: "",
                productName: "",
                message: "",
                createdAt: "2026-12-10T10:00:00.000Z",
                successfulAt: "2026-12-10T10:01:00.000Z",
                stalledAt: "",
                cancelledAt: "",
                failedAt: "",
                retriedRef: "",
                retryOfRef: "",
                redirectUrl: "",
              },
              {
                id: "tx-uid-only",
                ref: "PP-UID-ONLY-2",
                providerRef: "PP-UID-ONLY-2",
                orderTrackingId: "",
                type: "support",
                status: "pending",
                paymentMethod: "momo",
                amount: 1500,
                currency: "RWF",
                sourceCurrency: "",
                sourceAmountMinor: 0,
                fxRate: 0,
                creatorId: "aline",
                creatorUid: "creator-1",
                creatorName: "Aline Uwase",
                supporterId: "uid-supporter-no-email",
                buyerId: "uid-supporter-no-email",
                initiatedBy: "uid-supporter-no-email",
                anonymous: false,
                payerName: "",
                payerEmail: "",
                phone: "",
                productId: "",
                productName: "",
                message: "",
                createdAt: "2026-12-10T09:00:00.000Z",
                successfulAt: "",
                stalledAt: "",
                cancelledAt: "",
                failedAt: "",
                retriedRef: "",
                retryOfRef: "",
                redirectUrl: "",
              },
            ],
            total: 2,
            page: 1,
            pageSize: 25,
            totalPages: 1,
            counts: { all: 2, successful: 1, pending: 1, stalled: 0, failed: 0, cancelled: 0 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    const { default: AdminTransactionsPage } = await import(
      "@/components/pages/Dashboards/Admin/AdminTransactionsPage"
    );
    render(<AdminTransactionsPage />);

    await waitFor(() => {
      expect(screen.getByText("supporter2@example.com")).toBeInTheDocument();
    });
    expect(screen.getByText("Signed-in supporter")).toBeInTheDocument();

    const detailsButtons = screen.getAllByRole("button", { name: "Details" });
    fireEvent.click(detailsButtons[0]);

    const dialog = screen.getByRole("dialog", { name: /PP-EMAIL-ONLY-1 details/i });
    expect(within(dialog).getAllByText("supporter2@example.com").length).toBeGreaterThanOrEqual(1);
    expect(within(dialog).getByText("uid-supporter-2")).toBeInTheDocument();
    expect(within(dialog).queryByText("Anonymous")).not.toBeInTheDocument();
  });
});
