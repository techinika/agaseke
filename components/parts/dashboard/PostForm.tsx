"use client";

import { useState, useRef } from "react";
import { sendCommsEmail } from "@/lib/commsService";
import {
  Loader,
  ArrowLeft,
  UploadCloud,
  Lock,
  Globe,
  X,
} from "lucide-react";
import { db } from "@/db/firebase";
import {
  collection,
  addDoc,
  serverTimestamp,
} from "firebase/firestore";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { useRouter } from "next/navigation";
import { uploadFile, storedAssetValue, type AssetVisibility } from "@/lib/uploadService";
import { MAX_POST_IMAGES, serializePostImages } from "@/lib/postImages";

export default function PostForm() {
  const { creator } = useAuth();
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [newPost, setNewPost] = useState({
    title: "",
    description: "",
    type: "text",
    isPrivate: true,
  });
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadedUrl, setUploadedUrl] = useState("");
  const [uploadedVisibility, setUploadedVisibility] = useState<AssetVisibility | null>(null);
  const [imageItems, setImageItems] = useState<
    Array<{ storedValue: string; previewUrl: string; visibility: AssetVisibility }>
  >([]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length === 0) return;

    if (newPost.type === "image") {
      const remaining = MAX_POST_IMAGES - imageItems.length;
      if (remaining <= 0) {
        toast.error(`You can attach up to ${MAX_POST_IMAGES} photos.`);
        return;
      }
      const queue = files.slice(0, remaining);
      if (files.length > remaining) {
        toast.error(
          `Maximum ${MAX_POST_IMAGES} photos allowed per post. Uploading the first ${remaining}.`,
        );
      }

      setIsUploading(true);
      try {
        for (const file of queue) {
          setUploadProgress(0);
          const previewUrl = URL.createObjectURL(file);
          const data = await uploadFile(
            file,
            "post_image",
            creator?.handle || "",
            undefined,
            newPost.isPrivate ? "private" : "public",
            { onProgress: (pct) => setUploadProgress(pct) },
          );
          const stored = storedAssetValue(data);
          if (!stored) {
            URL.revokeObjectURL(previewUrl);
            throw new Error("Upload failed");
          }
          setImageItems((prev) => [
            ...prev,
            { storedValue: stored, previewUrl, visibility: data.visibility },
          ]);
        }
        toast.success("Photo(s) uploaded successfully!");
      } catch (err: unknown) {
        console.error("Upload error:", err);
        toast.error(err instanceof Error ? err.message : "Failed to upload photo");
      } finally {
        setIsUploading(false);
        setUploadProgress(null);
      }
      return;
    }

    const file = files[0];
    setIsUploading(true);
    setUploadProgress(0);
    setUploadedUrl("");

    try {
      const assetType = newPost.type === "video" ? "post_video" : "post_document";
      const data = await uploadFile(
        file,
        assetType,
        creator?.handle || "",
        undefined,
        newPost.isPrivate ? "private" : "public",
        { onProgress: (pct) => setUploadProgress(pct) },
      );
      const stored = storedAssetValue(data);
      if (stored) {
        setUploadedUrl(stored);
        setUploadedVisibility(data.visibility);
        toast.success("File uploaded successfully!");
      } else {
        throw new Error("Upload failed");
      }
    } catch (err: unknown) {
      console.error("Upload error:", err);
      toast.error(err instanceof Error ? err.message : "Failed to upload file");
      setUploadedUrl("");
    } finally {
      setIsUploading(false);
      setUploadProgress(null);
    }
  };

  const resetForm = () => {
    setNewPost({ title: "", description: "", type: "text", isPrivate: true });
    setUploadedUrl("");
    setUploadedVisibility(null);
    setImageItems([]);
  };

  const handleSubmit = async () => {
    if (!creator?.uid || !newPost.title || !creator?.handle) {
      toast.error("Please fill in required fields");
      return;
    }

    const hasVisibilityMismatch =
      newPost.type === "image"
        ? imageItems.some((img) =>
            newPost.isPrivate
              ? img.visibility !== "private"
              : img.visibility === "private",
          )
        : Boolean(
            (newPost.isPrivate && uploadedUrl && uploadedVisibility !== "private") ||
              (!newPost.isPrivate && uploadedVisibility === "private"),
          );

    // A file uploaded while the post was public lives in the public bucket, so
    // flipping the post to supporters-only afterwards would not protect it.
    if (hasVisibilityMismatch) {
      toast.error(
        newPost.isPrivate
          ? "Re-upload the file now that the post is supporters-only."
          : "Re-upload the file now that the post is public.",
      );
      return;
    }

    const serializedMedia =
      newPost.type === "image"
        ? serializePostImages(imageItems.map((i) => i.storedValue))
        : uploadedUrl;

    setIsUploading(true);
    try {
      const contentData = {
        creatorId: creator.handle,
        creatorUid: creator.uid,
        title: newPost.title,
        description: newPost.description,
        type: newPost.type,
        contentUrl: serializedMedia,
        isPrivate: newPost.isPrivate,
        createdAt: serverTimestamp(),
        publishedAt: serverTimestamp(),
        views: 0,
      };

      const docRef = await addDoc(collection(db, "creatorContent"), contentData);
      toast.success("Content published!");

      try {
        const response = await sendCommsEmail("content_new", {
          creatorId: creator.handle,
          creatorUid: creator.uid,
          creatorName: creator?.name || "Creator",
          emailBrandName: creator?.emailBrandName || "",
          creatorHandle: creator?.handle,
          creatorLogoUrl: creator?.emailBrandLogo || creator?.profilePicture || "",
          contentKind: newPost.type,
          contentTitle: newPost.title,
          contentDescription: newPost.description,
          contentType: newPost.isPrivate ? "private" : "public",
          contentId: docRef.id,
        });
        if (response.success && response.recipientCount > 0) {
          toast.success(`Notified ${response.recipientCount} supporter(s) about your new content!`);
        }
      } catch (notifyError) {
        console.error("Failed to notify supporters:", notifyError);
        toast.error(`Could not notify supporters: ${String(notifyError)}`);
      }

      resetForm();
      router.push("/creator/content");
    } catch {
      toast.error("Failed to save post.");
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-2xl mx-auto px-4 py-8">
        <div className="flex items-center gap-4 mb-8">
          <button
            onClick={() => router.push("/creator/content")}
            className="p-2 hover:bg-muted rounded-lg transition"
          >
            <ArrowLeft size={20} />
          </button>
          <h1 className="text-2xl font-bold uppercase tracking-tight">
            New Post
          </h1>
        </div>

        <div className="bg-card rounded-2xl border border-border p-6 md:p-10 space-y-8">
          <div className="flex gap-2 p-1 bg-muted rounded-lg">
            {["text", "video", "image", "document"].map((t) => (
              <button
                key={t}
                onClick={() => { resetForm(); setNewPost({ ...newPost, type: t }); }}
                className={`flex-1 py-2 rounded-lg text-xs font-medium uppercase ${
                  newPost.type === t ? "bg-card text-orange-600 shadow" : "text-muted-foreground"
                }`}
              >
                {t}
              </button>
            ))}
          </div>

          {newPost.type !== "text" && (
            <div className="space-y-3">
              {!(newPost.type === "image" && imageItems.length >= MAX_POST_IMAGES) && (
                <div
                  onClick={() => fileInputRef.current?.click()}
                  className="border-2 border-dashed border-border rounded-lg p-6 flex flex-col items-center cursor-pointer hover:border-orange-400 transition"
                >
                  <input
                    type="file"
                    ref={fileInputRef}
                    hidden
                    multiple={newPost.type === "image"}
                    onChange={handleFileChange}
                    accept={newPost.type === "image" ? "image/*" : newPost.type === "video" ? "video/*" : ".pdf,.doc,.docx"}
                  />
                  {isUploading ? (
                    <div className="flex flex-col items-center gap-1.5">
                      <Loader className="animate-spin text-orange-500" size={24} />
                      {uploadProgress !== null && (
                        <span className="text-xs font-semibold tabular-nums text-orange-600">
                          Uploading ({uploadProgress}%)
                        </span>
                      )}
                    </div>
                  ) : newPost.type !== "image" && uploadedUrl ? (
                    <div className="text-green-600 text-sm font-medium">File ready</div>
                  ) : (
                    <>
                      <UploadCloud size={24} className="text-muted-foreground mb-2" />
                      <p className="text-sm text-muted-foreground">
                        {newPost.type === "image"
                          ? imageItems.length > 0
                            ? `Add another photo (${imageItems.length}/${MAX_POST_IMAGES})`
                            : "Click to upload 1 to 3 photos"
                          : `Click to upload ${newPost.type}`}
                      </p>
                      <p className="text-xs text-muted-foreground mt-1">
                        {newPost.type === "video"
                          ? "Up to 100MB"
                          : newPost.type === "document"
                            ? "Up to 25MB"
                            : "Up to 20MB each"}
                      </p>
                    </>
                  )}
                </div>
              )}

              {newPost.type === "image" && imageItems.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {imageItems.map((img, idx) => (
                    <div
                      key={`${img.storedValue}-${idx}`}
                      className="relative aspect-[4/3] overflow-hidden rounded-lg border border-border bg-muted"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={img.previewUrl}
                        alt={`Selected upload ${idx + 1}`}
                        className="size-full object-cover"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if (img.previewUrl.startsWith("blob:")) {
                            URL.revokeObjectURL(img.previewUrl);
                          }
                          setImageItems((prev) => prev.filter((_, i) => i !== idx));
                        }}
                        aria-label={`Remove photo ${idx + 1}`}
                        className="absolute top-1.5 right-1.5 flex size-7 items-center justify-center rounded-full bg-black/75 text-white hover:bg-red-600"
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div>
            <label className="text-xs font-bold uppercase text-muted-foreground tracking-widest mb-2 block">
              Post Title
            </label>
            <input
              type="text"
              placeholder="Post Title"
              value={newPost.title}
              onChange={(e) => setNewPost({ ...newPost, title: e.target.value })}
              className="w-full bg-muted p-4 rounded-xl text-sm font-bold outline-none focus:ring-2 focus:ring-orange-100"
            />
          </div>

          <div>
            <label className="text-xs font-bold uppercase text-muted-foreground tracking-widest mb-2 block">
              Content
            </label>
            <textarea
              placeholder="Write your content..."
              value={newPost.description}
              onChange={(e) => setNewPost({ ...newPost, description: e.target.value })}
              className="w-full bg-muted p-4 rounded-xl text-sm outline-none focus:ring-2 focus:ring-orange-100 resize-none h-32"
            />
          </div>

          <div className="flex items-center justify-between p-4 bg-muted rounded-xl">
            <div className="flex items-center gap-3">
              <div className={`p-2 rounded-lg ${newPost.isPrivate ? "bg-amber-100 text-amber-600" : "bg-green-100 text-green-600"}`}>
                {newPost.isPrivate ? <Lock size={18} /> : <Globe size={18} />}
              </div>
              <span className="text-sm font-medium">{newPost.isPrivate ? "Supporters Only" : "Public"}</span>
            </div>
            <button
              onClick={() => setNewPost({ ...newPost, isPrivate: !newPost.isPrivate })}
              className="text-xs text-orange-600 font-medium px-3 py-1.5 bg-card border border-orange-200 rounded-lg hover:bg-orange-50"
            >
              Change
            </button>
          </div>

          <div className="flex gap-3">
            <button
              onClick={() => router.push("/creator/content")}
              className="flex-1 py-4 border-2 border-border rounded-xl font-bold text-sm hover:bg-muted transition"
            >
              Cancel
            </button>
            <button
              onClick={handleSubmit}
              disabled={!newPost.title || isUploading}
              className="flex-[2] bg-foreground text-background py-4 rounded-xl font-bold text-lg hover:bg-orange-500 transition-all disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {isUploading ? <Loader className="animate-spin" size={20} /> : null}
              {isUploading ? "Publishing..." : "Publish"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
