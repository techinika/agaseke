import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  MAX_POST_IMAGES,
  normalizePostImages,
  primaryPostImageUrl,
  serializePostImages,
} from "@/lib/postImages";
import { PostImageGallery } from "@/components/parts/public/PostImageGallery";

const mockPush = vi.fn();
const mockUploadFile = vi.fn();
const mockUpdateDoc = vi.fn();
const mockSubscribe = vi.fn();
const mockGetDocs = vi.fn();
const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
}));

vi.mock("@/auth/AuthContext", () => ({
  useAuth: () => ({
    user: { uid: "creator-uid-1" },
    creator: {
      uid: "creator-uid-1",
      handle: "aline",
      name: "Aline Creator",
      communityTiers: [],
    },
    profile: { displayName: "Aline Creator" },
  }),
}));

vi.mock("@/db/firebase", () => ({
  db: {},
  auth: { currentUser: { uid: "creator-uid-1" } },
}));

vi.mock("firebase/firestore", () => ({
  collection: vi.fn((_db, ...segments: string[]) => ({ segments })),
  doc: vi.fn((_db, col: string, id: string) => ({ col, id })),
  addDoc: vi.fn(),
  updateDoc: (...args: unknown[]) => mockUpdateDoc(...args),
  getDocs: (...args: unknown[]) => mockGetDocs(...args),
  increment: vi.fn((n: number) => n),
  orderBy: vi.fn(),
  query: vi.fn((...args: unknown[]) => args),
  serverTimestamp: vi.fn(() => "SERVER_TS"),
}));

vi.mock("@/lib/contentManagerService", () => ({
  deleteCreatorPost: vi.fn(),
  subscribeToCreatorContent: (...args: unknown[]) => mockSubscribe(...args),
}));

vi.mock("@/lib/uploadService", async () => {
  const actual = await vi.importActual<typeof import("@/lib/uploadService")>(
    "@/lib/uploadService",
  );
  return {
    ...actual,
    uploadFile: (...args: unknown[]) => mockUploadFile(...args),
  };
});

vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

describe("postImages helpers", () => {
  it("normalizes single string, array, deduplicates, and ignores blanks", () => {
    expect(normalizePostImages(null)).toEqual([]);
    expect(normalizePostImages(undefined)).toEqual([]);
    expect(normalizePostImages("  ")).toEqual([]);
    expect(normalizePostImages(" https://assets.agaseke.me/a.jpg ")).toEqual([
      "https://assets.agaseke.me/a.jpg",
    ]);
    expect(
      normalizePostImages([
        "https://assets.agaseke.me/a.jpg",
        "",
        "https://assets.agaseke.me/a.jpg",
        "https://assets.agaseke.me/b.jpg",
        123,
      ]),
    ).toEqual([
      "https://assets.agaseke.me/a.jpg",
      "https://assets.agaseke.me/b.jpg",
    ]);
  });

  it("serializes 0, 1, and 2-3 images while capping at MAX_POST_IMAGES", () => {
    expect(MAX_POST_IMAGES).toBe(3);
    expect(serializePostImages([])).toBeNull();
    expect(serializePostImages(["https://assets.agaseke.me/1.jpg"])).toBe(
      "https://assets.agaseke.me/1.jpg",
    );
    expect(
      serializePostImages([
        "https://assets.agaseke.me/1.jpg",
        "https://assets.agaseke.me/2.jpg",
      ]),
    ).toEqual([
      "https://assets.agaseke.me/1.jpg",
      "https://assets.agaseke.me/2.jpg",
    ]);
    expect(
      serializePostImages([
        "https://assets.agaseke.me/1.jpg",
        "https://assets.agaseke.me/2.jpg",
        "https://assets.agaseke.me/3.jpg",
        "https://assets.agaseke.me/4.jpg",
      ]),
    ).toEqual([
      "https://assets.agaseke.me/1.jpg",
      "https://assets.agaseke.me/2.jpg",
      "https://assets.agaseke.me/3.jpg",
    ]);
  });

  it("resolves primaryPostImageUrl from coverUrl or first image", () => {
    expect(
      primaryPostImageUrl(
        ["https://assets.agaseke.me/1.jpg", "https://assets.agaseke.me/2.jpg"],
        "https://assets.agaseke.me/cover.jpg",
      ),
    ).toBe("https://assets.agaseke.me/cover.jpg");
    expect(
      primaryPostImageUrl([
        "https://assets.agaseke.me/1.jpg",
        "https://assets.agaseke.me/2.jpg",
      ]),
    ).toBe("https://assets.agaseke.me/1.jpg");
    expect(primaryPostImageUrl(null)).toBeNull();
  });
});

describe("PostImageGallery", () => {
  const imgs = [
    "https://assets.agaseke.me/photo-1.jpg",
    "https://assets.agaseke.me/photo-2.jpg",
    "https://assets.agaseke.me/photo-3.jpg",
  ];

  it("renders nothing when there are no images", () => {
    const { container } = render(
      <PostImageGallery postId="p1" isPrivate={false} contentUrl={null} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders a single image and supports click-to-zoom inside the lightbox", () => {
    render(
      <PostImageGallery
        postId="p1"
        isPrivate={false}
        contentUrl={imgs[0]}
        title="Studio sketch"
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /View full size image: Studio sketch/i }),
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();

    const zoomHeaderBtn = within(dialog).getByRole("button", { name: "Zoom in" });
    expect(zoomHeaderBtn).toHaveAttribute("aria-pressed", "false");

    // Clicking the image itself zooms in seamlessly
    fireEvent.click(within(dialog).getByRole("button", { name: "Zoom in image" }));
    expect(
      within(dialog).getByRole("button", { name: "Zoom out" }),
    ).toHaveAttribute("aria-pressed", "true");

    // Clicking again resets zoom
    fireEvent.click(within(dialog).getByRole("button", { name: "Zoom out image" }));
    expect(
      within(dialog).getByRole("button", { name: "Zoom in" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("renders 2-image and 3-image grids and supports slide navigation and thumbnails", () => {
    const { rerender } = render(
      <PostImageGallery
        postId="p2"
        isPrivate={false}
        contentUrl={imgs.slice(0, 2)}
        title="Two shots"
      />,
    );

    expect(
      screen.getByRole("button", { name: "View image 1 of 2: Two shots" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "View image 2 of 2: Two shots" }),
    ).toBeInTheDocument();

    rerender(
      <PostImageGallery
        postId="p3"
        isPrivate={false}
        contentUrl={imgs}
        title="Three shots"
      />,
    );

    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "View image 2 of 3: Three shots" }),
    );

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("2 / 3")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Next image" }));
    expect(within(dialog).getByText("3 / 3")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(dialog).getByText("1 / 3")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("tab", { name: "Show image 2 of 3" }));
    expect(within(dialog).getByText("2 / 3")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Previous image" }));
    expect(within(dialog).getByText("1 / 3")).toBeInTheDocument();
  });
});

describe("ContentPage updating post images", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:edit-preview");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    mockGetDocs.mockResolvedValue({ docs: [] });
    mockUpdateDoc.mockResolvedValue(undefined);
  });

  it("allows replacing an existing image, adding another photo, setting cover, and saving", async () => {
    mockSubscribe.mockImplementation(
      (_handle: string, cb: (items: unknown[]) => void) => {
        cb([
          {
            id: "post-img-1",
            title: "Original photo post",
            description: "Before edit",
            type: "image",
            contentUrl: "https://assets.agaseke.me/agaseke/posts/aline/old.jpg",
            visibility: "public",
            isPrivate: false,
            views: 12,
          },
        ]);
        return () => {};
      },
    );

    mockUploadFile
      .mockResolvedValueOnce({
        url: "https://assets.agaseke.me/agaseke/posts/aline/replaced.jpg",
        key: "agaseke/posts/aline/replaced.jpg",
        visibility: "public",
        publicId: "agaseke/posts/aline/replaced.jpg",
        assetType: "post_image",
      })
      .mockResolvedValueOnce({
        url: "https://assets.agaseke.me/agaseke/posts/aline/second.jpg",
        key: "agaseke/posts/aline/second.jpg",
        visibility: "public",
        publicId: "agaseke/posts/aline/second.jpg",
        assetType: "post_image",
      });

    const { default: ContentManager } = await import(
      "@/components/pages/Dashboards/ContentPage"
    );
    const { container } = render(<ContentManager />);

    fireEvent.click(screen.getByText("Original photo post"));
    fireEvent.click(screen.getByRole("button", { name: "Edit post" }));

    expect(screen.getByText("Edit Post")).toBeInTheDocument();
    expect(screen.getByText("Photos (1/3)")).toBeInTheDocument();

    // Replace photo 1
    fireEvent.click(screen.getByRole("button", { name: "Replace photo 1" }));
    const fileInputs = Array.from(
      container.querySelectorAll('input[type="file"]'),
    ) as HTMLInputElement[];
    const replaceInput = fileInputs[1];
    const addInput = fileInputs[0];

    fireEvent.change(replaceInput, {
      target: {
        files: [new File(["new1"], "replaced.jpg", { type: "image/jpeg" })],
      },
    });

    await waitFor(() => {
      expect(mockUploadFile).toHaveBeenCalledTimes(1);
    });

    // Add a second photo
    fireEvent.change(addInput, {
      target: {
        files: [new File(["new2"], "second.jpg", { type: "image/jpeg" })],
      },
    });

    await waitFor(() => {
      expect(screen.getByText("Photos (2/3)")).toBeInTheDocument();
    });

    // Promote photo 2 as cover
    fireEvent.click(
      screen.getByRole("button", { name: "Set photo 2 as cover" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => {
      expect(mockUpdateDoc).toHaveBeenCalledTimes(1);
    });

    const payload = mockUpdateDoc.mock.calls[0][1] as Record<string, unknown>;
    expect(payload.type).toBe("image");
    expect(payload.contentUrl).toEqual([
      "https://assets.agaseke.me/agaseke/posts/aline/second.jpg",
      "https://assets.agaseke.me/agaseke/posts/aline/replaced.jpg",
    ]);
  });

  it("allows attaching an image when editing a text post and updates type to image", async () => {
    mockSubscribe.mockImplementation(
      (_handle: string, cb: (items: unknown[]) => void) => {
        cb([
          {
            id: "post-text-1",
            title: "Text note",
            description: "Adding a photo now",
            type: "text",
            contentUrl: null,
            visibility: "public",
            isPrivate: false,
            views: 4,
          },
        ]);
        return () => {};
      },
    );

    mockUploadFile.mockResolvedValueOnce({
      url: "https://assets.agaseke.me/agaseke/posts/aline/attached.jpg",
      key: "agaseke/posts/aline/attached.jpg",
      visibility: "public",
      publicId: "agaseke/posts/aline/attached.jpg",
      assetType: "post_image",
    });

    const { default: ContentManager } = await import(
      "@/components/pages/Dashboards/ContentPage"
    );
    const { container } = render(<ContentManager />);

    fireEvent.click(screen.getByText("Text note"));
    fireEvent.click(screen.getByRole("button", { name: "Edit post" }));

    const addInput = container.querySelector(
      'input[type="file"][multiple]',
    ) as HTMLInputElement;
    fireEvent.change(addInput, {
      target: {
        files: [new File(["img"], "attached.jpg", { type: "image/jpeg" })],
      },
    });

    await waitFor(() => {
      expect(screen.getByText("Photos (1/3)")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => {
      expect(mockUpdateDoc).toHaveBeenCalledTimes(1);
    });

    const payload = mockUpdateDoc.mock.calls[0][1] as Record<string, unknown>;
    expect(payload.type).toBe("image");
    expect(payload.contentUrl).toBe(
      "https://assets.agaseke.me/agaseke/posts/aline/attached.jpg",
    );
  });
});
