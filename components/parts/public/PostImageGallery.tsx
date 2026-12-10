"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from "lucide-react";
import { MediaAsset } from "@/components/parts/public/MediaAsset";
import { Dialog } from "@/components/ui/Dialog";
import { cn } from "@/lib/cn";
import { normalizePostImages } from "@/lib/postImages";

export interface PostImageGalleryProps {
  postId: string;
  isPrivate: boolean;
  contentUrl: string | string[] | null | undefined;
  title?: string | null;
  variant?: "feed" | "detail";
  className?: string;
}

export function PostImageGallery({
  postId,
  isPrivate,
  contentUrl,
  title,
  variant = "feed",
  className,
}: PostImageGalleryProps) {
  const images = normalizePostImages(contentUrl);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [zoomed, setZoomed] = useState(false);

  const count = images.length;
  const activeUrl =
    lightboxIndex !== null && lightboxIndex >= 0 && lightboxIndex < count
      ? images[lightboxIndex]
      : null;

  const openAt = useCallback((index: number) => {
    setZoomed(false);
    setLightboxIndex(index);
  }, []);

  const closeLightbox = useCallback(() => {
    setZoomed(false);
    setLightboxIndex(null);
  }, []);

  const goPrev = useCallback(() => {
    if (count <= 1) return;
    setZoomed(false);
    setLightboxIndex((prev) =>
      prev === null ? 0 : (prev - 1 + count) % count,
    );
  }, [count]);

  const goNext = useCallback(() => {
    if (count <= 1) return;
    setZoomed(false);
    setLightboxIndex((prev) => (prev === null ? 0 : (prev + 1) % count));
  }, [count]);

  useEffect(() => {
    if (lightboxIndex === null || count <= 1) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        goPrev();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        goNext();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxIndex, count, goPrev, goNext]);

  if (count === 0) return null;

  const altBase = title || "Post image";
  const visibleImages = images.slice(0, 3);
  const extraCount = count - visibleImages.length;

  return (
    <>
      {count === 1 ? (
        <button
          type="button"
          onClick={() => openAt(0)}
          aria-label={`View full size image: ${altBase}`}
          className={cn(
            "group relative block w-full overflow-hidden bg-surface-raised text-left outline-none focus-visible:ring-2 focus-visible:ring-focus",
            variant === "detail"
              ? "border-b border-line"
              : "rounded-control",
            className,
          )}
        >
          <MediaAsset
            postId={postId}
            isPrivate={isPrivate}
            url={images[0]}
            alt={altBase}
            referrerPolicy="no-referrer"
            className={cn(
              "w-full transition-opacity duration-200 group-hover:opacity-95",
              variant === "detail"
                ? "max-h-[34rem] cursor-zoom-in object-contain"
                : "max-h-96 cursor-zoom-in object-cover",
            )}
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-3 bottom-3 inline-flex items-center gap-1 rounded-control bg-black/75 px-2.5 py-1 text-caption font-medium text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
          >
            <ZoomIn className="size-3.5" />
            Zoom
          </span>
        </button>
      ) : count === 2 ? (
        <div
          className={cn(
            "grid grid-cols-2 gap-1.5 overflow-hidden bg-surface-raised sm:gap-2",
            variant === "detail"
              ? "border-b border-line"
              : "rounded-control",
            className,
          )}
        >
          {visibleImages.map((imgUrl, idx) => (
            <button
              key={`${imgUrl}-${idx}`}
              type="button"
              onClick={() => openAt(idx)}
              aria-label={`View image ${idx + 1} of ${count}: ${altBase}`}
              className={cn(
                "group relative overflow-hidden bg-surface-raised text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus",
                variant === "detail"
                  ? "aspect-[4/3] sm:aspect-[5/4]"
                  : "aspect-[4/3]",
              )}
            >
              <MediaAsset
                postId={postId}
                isPrivate={isPrivate}
                url={imgUrl}
                alt={`${altBase} (${idx + 1} of ${count})`}
                referrerPolicy="no-referrer"
                className="size-full cursor-zoom-in object-cover transition-transform duration-200 group-hover:scale-[1.02]"
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute right-2 bottom-2 inline-flex size-8 items-center justify-center rounded-full bg-black/70 text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
              >
                <ZoomIn className="size-4" />
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div
          className={cn(
            "grid grid-cols-2 gap-1.5 overflow-hidden bg-surface-raised sm:grid-cols-3 sm:grid-rows-2 sm:gap-2",
            variant === "detail"
              ? "border-b border-line sm:h-[26rem]"
              : "rounded-control sm:h-72",
            className,
          )}
        >
          {visibleImages.map((imgUrl, idx) => {
            const isHero = idx === 0;
            const showOverflow = idx === 2 && extraCount > 0;
            return (
              <button
                key={`${imgUrl}-${idx}`}
                type="button"
                onClick={() => openAt(idx)}
                aria-label={`View image ${idx + 1} of ${count}: ${altBase}`}
                className={cn(
                  "group relative overflow-hidden bg-surface-raised text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus",
                  isHero
                    ? "col-span-2 aspect-[16/10] sm:col-span-2 sm:row-span-2 sm:aspect-auto sm:h-full"
                    : "col-span-1 aspect-[4/3] sm:col-span-1 sm:row-span-1 sm:aspect-auto sm:h-full",
                )}
              >
                <MediaAsset
                  postId={postId}
                  isPrivate={isPrivate}
                  url={imgUrl}
                  alt={`${altBase} (${idx + 1} of ${count})`}
                  referrerPolicy="no-referrer"
                  className="size-full cursor-zoom-in object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                />
                {isHero && (
                  <span className="pointer-events-none absolute bottom-2.5 left-2.5 rounded bg-black/75 px-2 py-0.5 text-caption font-semibold tabular-nums text-white">
                    1 / {count}
                  </span>
                )}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute right-2 bottom-2 inline-flex size-8 items-center justify-center rounded-full bg-black/70 text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
                >
                  <ZoomIn className="size-4" />
                </span>
                {showOverflow && (
                  <span className="absolute inset-0 flex items-center justify-center bg-black/60 text-title font-bold tabular-nums text-white">
                    +{extraCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      <Dialog
        open={activeUrl !== null}
        onClose={closeLightbox}
        title={altBase}
        size="xl"
        contentClassName="p-2 sm:p-4"
        headerActions={
          <div className="flex items-center gap-2">
            {count > 1 && lightboxIndex !== null && (
              <span className="text-caption font-semibold tabular-nums text-muted-fg">
                {lightboxIndex + 1} / {count}
              </span>
            )}
            <button
              type="button"
              onClick={() => setZoomed((z) => !z)}
              aria-label={zoomed ? "Zoom out" : "Zoom in"}
              aria-pressed={zoomed}
              className="inline-flex min-h-10 items-center gap-1.5 whitespace-nowrap rounded-control border border-line bg-surface-raised px-3 text-caption font-semibold text-fg transition-colors hover:bg-surface-sunken focus-visible:ring-2 focus-visible:ring-focus"
            >
              {zoomed ? (
                <>
                  <ZoomOut className="size-3.5" aria-hidden="true" />
                  <span>Reset</span>
                </>
              ) : (
                <>
                  <ZoomIn className="size-3.5" aria-hidden="true" />
                  <span>Zoom</span>
                </>
              )}
            </button>
          </div>
        }
      >
        {activeUrl && lightboxIndex !== null && (
          <div className="space-y-3">
            <div className="relative flex items-center justify-center overflow-hidden rounded-control bg-surface-raised">
              <div
                className={cn(
                  "flex w-full",
                  zoomed
                    ? "max-h-[74dvh] items-start justify-start overflow-auto p-2"
                    : "items-center justify-center overflow-hidden",
                )}
              >
                <button
                  type="button"
                  onClick={() => setZoomed((z) => !z)}
                  aria-label={zoomed ? "Zoom out image" : "Zoom in image"}
                  className={cn(
                    "block outline-none focus-visible:ring-2 focus-visible:ring-focus",
                    zoomed ? "shrink-0 cursor-zoom-out" : "w-full cursor-zoom-in",
                  )}
                >
                  <MediaAsset
                    postId={postId}
                    isPrivate={isPrivate}
                    url={activeUrl}
                    alt={`${altBase} (${lightboxIndex + 1} of ${count})`}
                    referrerPolicy="no-referrer"
                    className={cn(
                      "rounded-control object-contain transition-all duration-200",
                      zoomed
                        ? "h-auto w-[175%] max-w-none sm:w-[155%]"
                        : "max-h-[72dvh] w-full",
                    )}
                  />
                </button>
              </div>

              {count > 1 && (
                <>
                  <button
                    type="button"
                    onClick={goPrev}
                    aria-label="Previous image"
                    className="absolute left-2 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/75 text-white shadow-md transition-colors hover:bg-black/90 focus-visible:ring-2 focus-visible:ring-focus"
                  >
                    <ChevronLeft className="size-5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={goNext}
                    aria-label="Next image"
                    className="absolute right-2 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/75 text-white shadow-md transition-colors hover:bg-black/90 focus-visible:ring-2 focus-visible:ring-focus"
                  >
                    <ChevronRight className="size-5" aria-hidden="true" />
                  </button>
                </>
              )}
            </div>

            {count > 1 && (
              <div
                className="flex items-center justify-center gap-2 overflow-x-auto pb-1"
                role="tablist"
                aria-label="Post photos"
              >
                {images.map((thumbUrl, idx) => {
                  const active = idx === lightboxIndex;
                  return (
                    <button
                      key={`${thumbUrl}-thumb-${idx}`}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      aria-label={`Show image ${idx + 1} of ${count}`}
                      onClick={() => {
                        setZoomed(false);
                        setLightboxIndex(idx);
                      }}
                      className={cn(
                        "relative size-14 shrink-0 overflow-hidden rounded-control border transition-all outline-none focus-visible:ring-2 focus-visible:ring-focus sm:size-16",
                        active
                          ? "border-brand-strong ring-2 ring-brand-strong"
                          : "border-line opacity-70 hover:opacity-100",
                      )}
                    >
                      <MediaAsset
                        postId={postId}
                        isPrivate={isPrivate}
                        url={thumbUrl}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="size-full object-cover"
                      />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </Dialog>
    </>
  );
}
