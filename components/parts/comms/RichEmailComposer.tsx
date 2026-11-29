"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import LinkExtension from "@tiptap/extension-link";
import ImageExtension from "@tiptap/extension-image";
import UnderlineExtension from "@tiptap/extension-underline";
import Placeholder from "@tiptap/extension-placeholder";
import DOMPurify from "dompurify";
import {
  Bold,
  Check,
  Eye,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Minus,
  PenLine,
  Pilcrow,
  Quote,
  Redo2,
  Underline as UnderlineIcon,
  Undo2,
  Unlink,
  Upload,
  UserPlus,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { uploadFile } from "@/lib/uploadService";
import { sanitizeEmailHtml, sanitizeEmailUrl } from "@/lib/emailSanitizer";

export interface RichEmailComposerProps {
  value: string;
  onChange: (html: string) => void;
  subject?: string;
  senderHeader?: string;
  ctaText?: string;
  ctaUrl?: string;
  ownerHandle?: string;
  placeholder?: string;
  showHandleToken?: boolean;
  disabled?: boolean;
  onUploadingChange?: (uploading: boolean) => void;
  minHeightClassName?: string;
}

const IMAGE_FILE_ACCEPT = "image/png,image/jpeg,image/webp,image/gif";
const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp|gif)$/i;

function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || IMAGE_EXTENSIONS.test(file.name);
}

function replacePreviewPlaceholders(text: string): string {
  return text
    .replace(/\[NAME\]/g, "Aline")
    .replace(/\[HANDLE\]/g, "aline");
}

export function RichEmailComposer({
  value,
  onChange,
  subject = "",
  senderHeader = "Agaseke Update",
  ctaText = "",
  ctaUrl = "",
  ownerHandle = "agaseke-platform",
  placeholder = "Write your message... Add headings, links, or upload images right in the middle of your email.",
  showHandleToken = false,
  disabled = false,
  onUploadingChange,
  minHeightClassName = "min-h-56",
}: RichEmailComposerProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<"compose" | "preview">("compose");
  const [activePopover, setActivePopover] = useState<"link" | "image" | null>(null);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkText, setLinkText] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [imageAlt, setImageAlt] = useState("");
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);

  const ownerRef = useRef(ownerHandle);
  useEffect(() => {
    ownerRef.current = ownerHandle;
  }, [ownerHandle]);

  useEffect(() => {
    onUploadingChange?.(uploadingImage);
  }, [uploadingImage, onUploadingChange]);

  const uploadImagesRef = useRef<(files: File[]) => Promise<void>>(async () => {});

  const editor = useEditor({
    immediatelyRender: false,
    editable: !disabled,
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
      }),
      UnderlineExtension,
      LinkExtension.configure({
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        HTMLAttributes: {
          rel: "noopener noreferrer",
          target: "_blank",
        },
      }),
      ImageExtension.configure({
        inline: false,
        allowBase64: false,
      }),
      Placeholder.configure({
        placeholder,
      }),
    ],
    content: value || "",
    onUpdate({ editor: instance }) {
      onChange(instance.getHTML());
    },
    editorProps: {
      handleDrop(_view, event) {
        const files = Array.from(event.dataTransfer?.files || []).filter(isImageFile);
        if (files.length === 0) return false;
        event.preventDefault();
        void uploadImagesRef.current(files);
        return true;
      },
      handlePaste(_view, event) {
        const files = Array.from(event.clipboardData?.files || []).filter(isImageFile);
        if (files.length === 0) return false;
        event.preventDefault();
        void uploadImagesRef.current(files);
        return true;
      },
    },
  });

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  useEffect(() => {
    if (!editor) return;
    const current = editor.getHTML();
    if (!value && current !== "<p></p>") {
      editor.commands.clearContent(false);
    } else if (value && value !== current) {
      editor.commands.setContent(value, { emitUpdate: false });
    }
  }, [editor, value]);

  const handleUploadImageFiles = async (files: File[]) => {
    if (!editor || disabled || files.length === 0) return;
    setUploadingImage(true);
    setUploadProgress(10);
    try {
      for (const file of files) {
        const uploaded = await uploadFile(
          file,
          "post_image",
          ownerRef.current || "agaseke-platform",
          "email-broadcast",
          "public",
          {
            onProgress: (pct) => setUploadProgress(pct),
          },
        );
        const safeUrl = sanitizeEmailUrl(uploaded.url);
        if (!safeUrl) {
          throw new Error("Uploaded image returned an invalid URL");
        }
        const alt =
          imageAlt.trim() ||
          file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim() ||
          "Email image";
        editor.chain().focus().setImage({ src: safeUrl, alt }).run();
        editor.chain().focus().createParagraphNear().run();
      }
      setImageAlt("");
      setImageUrl("");
      setActivePopover(null);
      toast.success("Image inserted into email");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not upload image",
      );
    } finally {
      setUploadingImage(false);
      setUploadProgress(null);
    }
  };

  useEffect(() => {
    uploadImagesRef.current = handleUploadImageFiles;
  });

  const openLinkPopover = () => {
    if (!editor) return;
    if (activePopover === "link") {
      setActivePopover(null);
      return;
    }
    const existingHref = (editor.getAttributes("link").href as string) || "";
    const { from, to } = editor.state.selection;
    const selectedText = editor.state.doc.textBetween(from, to, " ");
    setLinkUrl(existingHref);
    setLinkText(selectedText);
    setActivePopover("link");
  };

  const applyLink = () => {
    if (!editor) return;
    const safeUrl = sanitizeEmailUrl(linkUrl, { allowMailto: true });
    if (!safeUrl) {
      toast.error("Enter a valid https://, http://, or mailto: URL");
      return;
    }
    const { from, to } = editor.state.selection;
    const hasSelection = to > from;
    if (hasSelection) {
      editor
        .chain()
        .focus()
        .extendMarkRange("link")
        .setLink({ href: safeUrl })
        .run();
    } else {
      const label = linkText.trim() || safeUrl;
      editor
        .chain()
        .focus()
        .insertContent({
          type: "text",
          text: label,
          marks: [{ type: "link", attrs: { href: safeUrl } }],
        })
        .insertContent(" ")
        .run();
    }
    setActivePopover(null);
    setLinkUrl("");
    setLinkText("");
  };

  const insertImageFromUrl = () => {
    if (!editor) return;
    const safeUrl = sanitizeEmailUrl(imageUrl);
    if (!safeUrl) {
      toast.error("Enter a valid https:// or http:// image URL");
      return;
    }
    editor
      .chain()
      .focus()
      .setImage({ src: safeUrl, alt: imageAlt.trim() || "Email image" })
      .run();
    editor.chain().focus().createParagraphNear().run();
    setImageUrl("");
    setImageAlt("");
    setActivePopover(null);
  };

  const insertToken = (token: string) => {
    if (!editor || disabled) return;
    if (mode !== "compose") setMode("compose");
    editor.chain().focus().insertContent(token).run();
  };

  const safePreviewHtml = useMemo(() => {
    const cleaned = sanitizeEmailHtml(replacePreviewPlaceholders(value || ""));
    if (typeof window === "undefined") return cleaned;
    return DOMPurify.sanitize(cleaned, {
      ADD_ATTR: ["target", "rel", "style"],
    });
  }, [value]);

  const safePreviewCtaUrl = sanitizeEmailUrl(ctaUrl);

  const toolbarBtnClass = (active = false) =>
    `inline-flex size-8 items-center justify-center rounded-control border text-caption transition-colors disabled:opacity-40 ${
      active
        ? "border-brand-strong bg-brand-soft text-brand-strong"
        : "border-transparent bg-transparent text-muted-fg hover:border-line hover:bg-surface hover:text-fg"
    }`;

  return (
    <div className="overflow-hidden rounded-card border border-line bg-surface">
      {/* Header: Mode switcher & personalization chips */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface-sunken px-3 py-2">
        <div
          role="tablist"
          aria-label="Email editor mode"
          className="inline-flex rounded-control border border-line bg-surface p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "compose"}
            onClick={() => setMode("compose")}
            className={`inline-flex items-center gap-1.5 rounded-control px-3 py-1.5 text-caption font-semibold transition-colors ${
              mode === "compose"
                ? "bg-brand-strong text-on-brand"
                : "text-muted-fg hover:text-fg"
            }`}
          >
            <PenLine className="size-3.5" aria-hidden="true" />
            Compose
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "preview"}
            onClick={() => {
              setActivePopover(null);
              setMode("preview");
            }}
            className={`inline-flex items-center gap-1.5 rounded-control px-3 py-1.5 text-caption font-semibold transition-colors ${
              mode === "preview"
                ? "bg-brand-strong text-on-brand"
                : "text-muted-fg hover:text-fg"
            }`}
          >
            <Eye className="size-3.5" aria-hidden="true" />
            Email Preview
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-caption font-medium text-muted-fg">Personalize:</span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => insertToken("[NAME]")}
            className="inline-flex items-center gap-1 rounded-control border border-line bg-surface px-2.5 py-1 text-caption font-semibold text-fg transition-colors hover:border-brand-strong hover:text-brand-strong disabled:opacity-50"
          >
            <UserPlus className="size-3" aria-hidden="true" />
            [NAME]
          </button>
          {showHandleToken && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => insertToken("[HANDLE]")}
              className="inline-flex items-center gap-1 rounded-control border border-line bg-surface px-2.5 py-1 text-caption font-semibold text-fg transition-colors hover:border-brand-strong hover:text-brand-strong disabled:opacity-50"
            >
              @[HANDLE]
            </button>
          )}
        </div>
      </div>

      {mode === "compose" ? (
        <>
          {/* Rich formatting toolbar */}
          <div className="flex flex-wrap items-center gap-1 border-b border-line bg-surface-raised px-2.5 py-2">
            <button
              type="button"
              aria-label="Normal paragraph"
              title="Normal text"
              disabled={disabled || !editor}
              onClick={() => editor?.chain().focus().setParagraph().run()}
              className={toolbarBtnClass(editor?.isActive("paragraph"))}
            >
              <Pilcrow className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Heading 2"
              title="Heading"
              disabled={disabled || !editor}
              onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
              className={toolbarBtnClass(editor?.isActive("heading", { level: 2 }))}
            >
              <Heading2 className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Heading 3"
              title="Subheading"
              disabled={disabled || !editor}
              onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
              className={toolbarBtnClass(editor?.isActive("heading", { level: 3 }))}
            >
              <Heading3 className="size-4" aria-hidden="true" />
            </button>

            <span className="mx-1 h-5 w-px bg-line" aria-hidden="true" />

            <button
              type="button"
              aria-label="Bold"
              title="Bold"
              disabled={disabled || !editor}
              onClick={() => editor?.chain().focus().toggleBold().run()}
              className={toolbarBtnClass(editor?.isActive("bold"))}
            >
              <Bold className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Italic"
              title="Italic"
              disabled={disabled || !editor}
              onClick={() => editor?.chain().focus().toggleItalic().run()}
              className={toolbarBtnClass(editor?.isActive("italic"))}
            >
              <Italic className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Underline"
              title="Underline"
              disabled={disabled || !editor}
              onClick={() => editor?.chain().focus().toggleUnderline().run()}
              className={toolbarBtnClass(editor?.isActive("underline"))}
            >
              <UnderlineIcon className="size-4" aria-hidden="true" />
            </button>

            <span className="mx-1 h-5 w-px bg-line" aria-hidden="true" />

            <button
              type="button"
              aria-label="Bullet list"
              title="Bullet list"
              disabled={disabled || !editor}
              onClick={() => editor?.chain().focus().toggleBulletList().run()}
              className={toolbarBtnClass(editor?.isActive("bulletList"))}
            >
              <List className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Numbered list"
              title="Numbered list"
              disabled={disabled || !editor}
              onClick={() => editor?.chain().focus().toggleOrderedList().run()}
              className={toolbarBtnClass(editor?.isActive("orderedList"))}
            >
              <ListOrdered className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Blockquote"
              title="Quote"
              disabled={disabled || !editor}
              onClick={() => editor?.chain().focus().toggleBlockquote().run()}
              className={toolbarBtnClass(editor?.isActive("blockquote"))}
            >
              <Quote className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Divider line"
              title="Insert divider"
              disabled={disabled || !editor}
              onClick={() => editor?.chain().focus().setHorizontalRule().run()}
              className={toolbarBtnClass(false)}
            >
              <Minus className="size-4" aria-hidden="true" />
            </button>

            <span className="mx-1 h-5 w-px bg-line" aria-hidden="true" />

            <button
              type="button"
              aria-label="Insert or edit link"
              title="Insert link"
              disabled={disabled || !editor}
              onClick={openLinkPopover}
              className={toolbarBtnClass(
                activePopover === "link" || editor?.isActive("link"),
              )}
            >
              <Link2 className="size-4" aria-hidden="true" />
            </button>
            {editor?.isActive("link") && (
              <button
                type="button"
                aria-label="Remove link"
                title="Remove link"
                disabled={disabled}
                onClick={() => editor.chain().focus().unsetLink().run()}
                className={toolbarBtnClass(false)}
              >
                <Unlink className="size-4" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              aria-label="Insert image in message"
              title="Insert image"
              disabled={disabled || !editor || uploadingImage}
              onClick={() =>
                setActivePopover((prev) => (prev === "image" ? null : "image"))
              }
              className={`inline-flex h-8 items-center gap-1.5 rounded-control border px-2.5 text-caption font-semibold transition-colors disabled:opacity-40 ${
                activePopover === "image"
                  ? "border-brand-strong bg-brand-soft text-brand-strong"
                  : "border-line bg-surface text-fg hover:border-brand-strong hover:text-brand-strong"
              }`}
            >
              {uploadingImage ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <ImagePlus className="size-3.5" aria-hidden="true" />
              )}
              <span>{uploadingImage ? "Uploading..." : "Add Image"}</span>
            </button>

            <div className="ml-auto flex items-center gap-1">
              <button
                type="button"
                aria-label="Undo"
                title="Undo"
                disabled={disabled || !editor?.can().undo()}
                onClick={() => editor?.chain().focus().undo().run()}
                className={toolbarBtnClass(false)}
              >
                <Undo2 className="size-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Redo"
                title="Redo"
                disabled={disabled || !editor?.can().redo()}
                onClick={() => editor?.chain().focus().redo().run()}
                className={toolbarBtnClass(false)}
              >
                <Redo2 className="size-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Inline Link Inserter */}
          {activePopover === "link" && (
            <div className="border-b border-line bg-surface-sunken p-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="flex-1 space-y-1">
                  <label className="block text-caption font-semibold text-muted-fg">
                    Link URL
                  </label>
                  <input
                    type="url"
                    value={linkUrl}
                    onChange={(e) => setLinkUrl(e.target.value)}
                    placeholder="https://agaseke.me/..."
                    className="w-full rounded-control border border-line bg-surface px-3 py-1.5 text-label text-fg outline-none focus:border-focus"
                  />
                </div>
                {editor?.state.selection.empty && (
                  <div className="flex-1 space-y-1">
                    <label className="block text-caption font-semibold text-muted-fg">
                      Link text
                    </label>
                    <input
                      type="text"
                      value={linkText}
                      onChange={(e) => setLinkText(e.target.value)}
                      placeholder="Read more here"
                      className="w-full rounded-control border border-line bg-surface px-3 py-1.5 text-label text-fg outline-none focus:border-focus"
                    />
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={applyLink}
                    className="inline-flex h-9 items-center gap-1 rounded-control bg-brand-strong px-3 text-caption font-semibold text-on-brand hover:bg-brand-hover"
                  >
                    <Check className="size-3.5" aria-hidden="true" />
                    Apply
                  </button>
                  <button
                    type="button"
                    aria-label="Close link inserter"
                    onClick={() => setActivePopover(null)}
                    className="inline-flex size-9 items-center justify-center rounded-control border border-line bg-surface text-muted-fg hover:text-fg"
                  >
                    <X className="size-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Inline Image Inserter (Upload or URL) */}
          {activePopover === "image" && (
            <div className="space-y-3 border-b border-line bg-surface-sunken p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={IMAGE_FILE_ACCEPT}
                    className="hidden"
                    onChange={(e) => {
                      const files = Array.from(e.target.files || []).filter(isImageFile);
                      if (files.length > 0) {
                        void handleUploadImageFiles(files);
                      }
                      e.target.value = "";
                    }}
                  />
                  <button
                    type="button"
                    disabled={uploadingImage}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-control bg-brand-strong px-3.5 text-caption font-semibold text-on-brand hover:bg-brand-hover disabled:opacity-50"
                  >
                    {uploadingImage ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Upload className="size-3.5" aria-hidden="true" />
                    )}
                    {uploadingImage
                      ? `Uploading (${uploadProgress ?? 0}%)`
                      : "Upload image from device"}
                  </button>
                  <span className="text-caption text-muted-fg">
                    or paste an image URL below
                  </span>
                </div>
                <button
                  type="button"
                  aria-label="Close image inserter"
                  onClick={() => setActivePopover(null)}
                  className="inline-flex size-8 items-center justify-center rounded-control border border-line bg-surface text-muted-fg hover:text-fg"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="flex-1 space-y-1">
                  <label className="block text-caption font-semibold text-muted-fg">
                    Image URL (https://)
                  </label>
                  <input
                    type="url"
                    value={imageUrl}
                    onChange={(e) => setImageUrl(e.target.value)}
                    placeholder="https://assets.agaseke.me/..."
                    className="w-full rounded-control border border-line bg-surface px-3 py-1.5 text-label text-fg outline-none focus:border-focus"
                  />
                </div>
                <div className="sm:w-44 space-y-1">
                  <label className="block text-caption font-semibold text-muted-fg">
                    Alt description
                  </label>
                  <input
                    type="text"
                    value={imageAlt}
                    onChange={(e) => setImageAlt(e.target.value)}
                    placeholder="Optional caption"
                    className="w-full rounded-control border border-line bg-surface px-3 py-1.5 text-label text-fg outline-none focus:border-focus"
                  />
                </div>
                <button
                  type="button"
                  onClick={insertImageFromUrl}
                  className="inline-flex h-9 items-center justify-center rounded-control border border-line bg-surface px-3.5 text-caption font-semibold text-fg hover:border-brand-strong hover:text-brand-strong"
                >
                  Insert URL
                </button>
              </div>
            </div>
          )}

          {/* TipTap Email Canvas */}
          <div className={`email-editor max-h-96 overflow-y-auto bg-surface ${minHeightClassName}`}>
            <EditorContent editor={editor} />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface-sunken px-3.5 py-2 text-caption text-muted-fg">
            <span>Tip: Drag & drop or paste images directly into the message.</span>
            <span>Links & images stay centered inside emails.</span>
          </div>
        </>
      ) : (
        /* Live Email Card Preview */
        <div className="bg-surface-sunken p-4 sm:p-6">
          <div className="mx-auto max-w-lg overflow-hidden rounded-card border border-line bg-surface shadow-sm">
            <div className="bg-brand-strong px-6 py-6 text-center text-on-brand">
              <p className="text-title font-bold">{senderHeader || "Agaseke Update"}</p>
            </div>
            <div className="space-y-4 p-6">
              <h3 className="text-body-lg font-bold text-fg">
                {subject.trim()
                  ? replacePreviewPlaceholders(subject)
                  : "Your email subject appears here"}
              </h3>
              {safePreviewHtml ? (
                <div
                  className="email-preview-body text-label leading-relaxed text-fg"
                  dangerouslySetInnerHTML={{ __html: safePreviewHtml }}
                />
              ) : (
                <p className="text-label italic text-muted-fg">
                  Start composing your email to preview formatted text, links, and inline
                  images.
                </p>
              )}

              {ctaText.trim() && safePreviewCtaUrl && (
                <div className="pt-2 text-center">
                  <span className="inline-block rounded-control bg-brand-strong px-6 py-2.5 text-label font-semibold text-on-brand">
                    {ctaText.trim()}
                  </span>
                </div>
              )}
            </div>
            <div className="border-t border-line px-6 py-4 text-center text-caption text-muted-fg">
              Preview uses sample name &ldquo;Aline&rdquo; for [NAME].
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
