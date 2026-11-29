import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { OnboardingFlow } from "@/features/onboarding/OnboardingFlow";
import { FirstCreatorShareModal } from "@/components/parts/creator/FirstCreatorShareModal";
import { CreatorHome } from "@/features/creator-home/CreatorHome";
import { t } from "@/lib/i18n";

const mockUpdateDoc = vi.fn<
  (ref: unknown, data: unknown) => Promise<void>
>(async () => {});
const mockWriteClipboard = vi.fn(async () => {});

vi.mock("@/db/firebase", () => ({
  db: {},
}));

vi.mock("firebase/firestore", () => ({
  doc: vi.fn((_db, col: string, id: string) => ({ col, id })),
  updateDoc: (ref: unknown, data: unknown) => mockUpdateDoc(ref, data),
  serverTimestamp: vi.fn(() => "SERVER_TS"),
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("@/components/ui/QRCode", () => ({
  QRCode: ({ value }: { value: string }) => (
    <div data-testid="creator-qr-code">{value}</div>
  ),
}));

vi.mock("@/features/creator-home/hooks/useCreatorHome", () => ({
  useCreatorHome: () => ({
    creator: {
      uid: "u1",
      handle: "aline",
      name: "Aline Creator",
      verified: true,
      currency: "RWF",
      location: "Rwanda",
    },
    stats: {
      currency: "RWF",
      totalEarnings: 15000,
      pendingBalance: 5000,
      supportersCount: 3,
      views: 120,
      earningsByCurrency: { RWF: 15000 },
      pendingByCurrency: { RWF: 5000 },
      perCurrencyBalances: [
        {
          currency: "RWF",
          symbol: "RWF",
          earnings: 15000,
          pending: 5000,
          withdrawn: 0,
        },
      ],
    },
    supports: [
      {
        id: "sup-1",
        name: "Jean Bosco",
        anonymous: false,
        amount: 5000,
        currency: "RWF",
        message: "Keep going!",
        createdAt: {
          seconds: Math.floor((Date.now() - 1000 * 60 * 60 * 24 * 740) / 1000),
        },
      },
    ],
    loading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

describe("onboarding layout & 1-month country policy", () => {
  it("renders even-width Back and Continue buttons on step > 1 without truncation", () => {
    const { container } = render(
      <OnboardingFlow
        step={2}
        formData={{
          username: "aline",
          fullName: "Aline",
          bio: "",
          country: "RW",
          currency: "RWF",
          socials: {
            instagram: "",
            linkedin: "",
            twitter: "",
            youtube: "",
            tiktok: "",
            web: "",
          },
          momoNumber: "",
          momoNetwork: "MTN",
        }}
        usernameStatus="available"
        countries={[{ id: "RW", code: "RW", name: "Rwanda" }]}
        currencies={[{ code: "RWF", name: "Rwandan Franc", symbol: "RWF" }]}
        availableCurrencies={[{ code: "RWF", name: "Rwandan Franc", symbol: "RWF" }]}
        locationDataError={false}
        locationLoading={false}
        loading={false}
        onFieldChange={vi.fn()}
        onSocialChange={vi.fn()}
        onNext={vi.fn()}
        onBack={vi.fn()}
        onFinish={vi.fn()}
        onSkip={vi.fn()}
        onRetryLocation={vi.fn()}
      />,
    );

    const footerGrid = container.querySelector(".grid.grid-cols-2");
    expect(footerGrid).toBeInTheDocument();
    expect(screen.getByRole("button", { name: t("onboarding.back") })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: t("onboarding.continue") }),
    ).toBeInTheDocument();
    expect(screen.getByText(/once per month/i)).toBeInTheDocument();
  });
});

describe("first-time creator share modal & recent support relative times", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(navigator, {
      clipboard: { writeText: mockWriteClipboard },
    });
  });

  it("shows copyable creator link & QR code and persists sharePromptPending=false on continue", async () => {
    render(<FirstCreatorShareModal handle="aline" displayName="Aline Creator" />);

    expect(
      screen.getAllByText("https://agaseke.me/aline").length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId("creator-qr-code")).toHaveTextContent(
      "https://agaseke.me/aline",
    );

    fireEvent.click(screen.getByRole("button", { name: /copy link/i }));
    await waitFor(() => {
      expect(mockWriteClipboard).toHaveBeenCalledWith("https://agaseke.me/aline");
    });

    fireEvent.click(screen.getByRole("button", { name: /go to my dashboard/i }));
    await waitFor(() => {
      expect(mockUpdateDoc).toHaveBeenCalledWith(
        { col: "creators", id: "aline" },
        expect.objectContaining({ sharePromptPending: false }),
      );
    });
  });

  it("renders relative timestamps on recent support items in CreatorHome", () => {
    render(<CreatorHome />);
    expect(screen.getByText("Jean Bosco")).toBeInTheDocument();
    expect(screen.getByText(/2 years ago/i)).toBeInTheDocument();
  });
});
