"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  Clock,
  Edit3,
  ExternalLink,
  Loader,
  Megaphone,
  PauseCircle,
  PlayCircle,
  Plus,
  Trash2,
  UserCheck,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { auth } from "@/db/firebase";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import {
  NOTICE_DURATION_OPTIONS,
  isNoticeExpired,
  sanitizeNoticeUrl,
  type NoticeActionType,
  type NoticeAudience,
  type NoticeDurationPreset,
  type SystemNotice,
} from "@/lib/notices";

interface NoticeFormState {
  title: string;
  description: string;
  audience: NoticeAudience;
  actionType: NoticeActionType;
  actionLabel: string;
  actionUrl: string;
  durationPreset: NoticeDurationPreset;
  customExpiresAt: string;
  active: boolean;
}

const INITIAL_FORM: NoticeFormState = {
  title: "",
  description: "",
  audience: "all",
  actionType: "dismiss",
  actionLabel: "Got it",
  actionUrl: "",
  durationPreset: "7d",
  customExpiresAt: "",
  active: true,
};

function toLocalDateTimeInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function AdminNoticesPage({ embedded = false }: { embedded?: boolean }) {
  const [notices, setNotices] = useState<SystemNotice[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<NoticeFormState>(INITIAL_FORM);

  const fetchNoticesData = useCallback(async () => {
    const token = await auth.currentUser?.getIdToken();
    if (!token) return [];
    const res = await fetch("/api/admin/notices", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error("Failed to load notices");
    const data = (await res.json()) as { notices?: SystemNotice[] };
    return Array.isArray(data.notices) ? data.notices : [];
  }, []);

  const loadNotices = useCallback(async () => {
    setLoading(true);
    try {
      const list = await fetchNoticesData();
      setNotices(list);
    } catch (error) {
      console.error("Error loading notices:", error);
      toast.error("Could not load notices");
    } finally {
      setLoading(false);
    }
  }, [fetchNoticesData]);

  useEffect(() => {
    let cancelled = false;
    fetchNoticesData()
      .then((list) => {
        if (!cancelled) setNotices(list);
      })
      .catch((error) => {
        if (!cancelled) {
          console.error("Error loading notices:", error);
          toast.error("Could not load notices");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchNoticesData]);

  const resetForm = () => {
    setEditingId(null);
    setForm(INITIAL_FORM);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim() || !form.description.trim()) {
      toast.error("Please enter both a title and description.");
      return;
    }
    if (form.actionType === "link" && !sanitizeNoticeUrl(form.actionUrl)) {
      toast.error("Please provide a valid http(s) or relative (/...) URL.");
      return;
    }

    setSaving(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Admin authentication required");

      const payload = {
        ...(editingId ? { id: editingId } : {}),
        title: form.title.trim(),
        description: form.description.trim(),
        audience: form.audience,
        actionType: form.actionType,
        actionLabel:
          form.actionLabel.trim() ||
          (form.actionType === "link" ? "Learn more" : "Got it"),
        actionUrl: form.actionType === "link" ? form.actionUrl.trim() : null,
        durationPreset: form.durationPreset,
        expiresAt:
          form.durationPreset === "custom" && form.customExpiresAt
            ? new Date(form.customExpiresAt).toISOString()
            : null,
        active: form.active,
      };

      const res = await fetch("/api/admin/notices", {
        method: editingId ? "PATCH" : "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });

      const data = (await res.json().catch(() => null)) as {
        error?: string;
        notice?: SystemNotice;
      } | null;

      if (!res.ok || !data?.notice) {
        throw new Error(data?.error || "Failed to save notice");
      }

      toast.success(editingId ? "Notice updated" : "Notice published");
      resetForm();
      await loadNotices();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to save notice");
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (notice: SystemNotice) => {
    setBusyId(notice.id);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Admin authentication required");
      const res = await fetch("/api/admin/notices", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ id: notice.id, active: !notice.active }),
      });
      if (!res.ok) throw new Error("Failed to update status");
      setNotices((prev) =>
        prev.map((n) => (n.id === notice.id ? { ...n, active: !notice.active } : n)),
      );
      toast.success(!notice.active ? "Notice activated" : "Notice paused");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to update notice");
    } finally {
      setBusyId(null);
    }
  };

  const deleteNotice = async (id: string) => {
    setBusyId(id);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error("Admin authentication required");
      const res = await fetch(`/api/admin/notices?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Failed to delete notice");
      setNotices((prev) => prev.filter((n) => n.id !== id));
      if (editingId === id) resetForm();
      toast.success("Notice deleted");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to delete notice");
    } finally {
      setBusyId(null);
    }
  };

  const startEdit = (notice: SystemNotice) => {
    setEditingId(notice.id);
    setForm({
      title: notice.title,
      description: notice.description,
      audience: notice.audience,
      actionType: notice.actionType,
      actionLabel: notice.actionLabel,
      actionUrl: notice.actionUrl || "",
      durationPreset: notice.durationPreset,
      customExpiresAt: toLocalDateTimeInput(notice.expiresAt),
      active: notice.active,
    });
  };

  const content = (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
      {/* Create / Edit Notice Form */}
      <div className="lg:col-span-5">
        <form
          onSubmit={handleSubmit}
          className="space-y-5 rounded-card border border-line bg-surface p-6"
        >
          <div className="flex items-center justify-between gap-2 border-b border-line pb-4">
            <div>
              <h2 className="text-body font-bold text-fg">
                {editingId ? "Edit notice popup" : "Create notice popup"}
              </h2>
              <p className="text-caption text-muted-fg">
                Appears at the bottom-right corner until clicked or closed.
              </p>
            </div>
            {editingId && (
              <Button type="button" variant="ghost" size="sm" onClick={resetForm}>
                New
              </Button>
            )}
          </div>

          <div>
            <label
              htmlFor="notice-audience"
              className="mb-2 block text-caption font-semibold text-muted-fg"
            >
              Who sees it
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              {[
                { id: "all" as const, label: "All Users", icon: Users },
                { id: "creators" as const, label: "All Creators", icon: UserCheck },
              ].map((item) => {
                const Icon = item.icon;
                const selected = form.audience === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, audience: item.id }))}
                    className={`flex min-h-11 items-center justify-center gap-2 rounded-control border px-3 py-2 text-caption font-semibold transition-colors ${
                      selected
                        ? "border-brand-strong bg-brand-soft text-brand-strong"
                        : "border-line bg-surface-raised text-muted-fg hover:text-fg"
                    }`}
                  >
                    <Icon className="size-4" aria-hidden="true" />
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label
              htmlFor="notice-title"
              className="mb-1.5 block text-caption font-semibold text-muted-fg"
            >
              Title *
            </label>
            <input
              id="notice-title"
              type="text"
              required
              maxLength={120}
              value={form.title}
              onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              placeholder="e.g. Complete your payout verification"
              className="w-full rounded-control border border-line bg-surface px-3.5 py-2.5 text-label text-fg outline-none focus:border-focus"
            />
          </div>

          <div>
            <label
              htmlFor="notice-description"
              className="mb-1.5 block text-caption font-semibold text-muted-fg"
            >
              Description *
            </label>
            <textarea
              id="notice-description"
              required
              rows={3}
              maxLength={600}
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="Tell users what changed or what action to take..."
              className="w-full rounded-control border border-line bg-surface p-3 text-label text-fg outline-none focus:border-focus"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="notice-action-type"
                className="mb-1.5 block text-caption font-semibold text-muted-fg"
              >
                Action Type
              </label>
              <select
                id="notice-action-type"
                value={form.actionType}
                onChange={(e) => {
                  const nextType = e.target.value as NoticeActionType;
                  setForm((f) => ({
                    ...f,
                    actionType: nextType,
                    actionLabel:
                      nextType === "link"
                        ? f.actionLabel === "Got it"
                          ? "Take action"
                          : f.actionLabel
                        : f.actionLabel === "Take action"
                          ? "Got it"
                          : f.actionLabel,
                  }));
                }}
                className="w-full rounded-control border border-line bg-surface px-3 py-2.5 text-label text-fg outline-none focus:border-focus"
              >
                <option value="dismiss">&quot;Got it&quot; button</option>
                <option value="link">Action link</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="notice-action-label"
                className="mb-1.5 block text-caption font-semibold text-muted-fg"
              >
                Button Label
              </label>
              <input
                id="notice-action-label"
                type="text"
                maxLength={48}
                value={form.actionLabel}
                onChange={(e) =>
                  setForm((f) => ({ ...f, actionLabel: e.target.value }))
                }
                placeholder={form.actionType === "link" ? "Learn more" : "Got it"}
                className="w-full rounded-control border border-line bg-surface px-3.5 py-2.5 text-label text-fg outline-none focus:border-focus"
              />
            </div>
          </div>

          {form.actionType === "link" && (
            <div>
              <label
                htmlFor="notice-action-url"
                className="mb-1.5 block text-caption font-semibold text-muted-fg"
              >
                Action Link URL *
              </label>
              <input
                id="notice-action-url"
                type="text"
                required
                value={form.actionUrl}
                onChange={(e) =>
                  setForm((f) => ({ ...f, actionUrl: e.target.value }))
                }
                placeholder="/creator/settings?tab=verification or https://agaseke.me/..."
                className="w-full rounded-control border border-line bg-surface px-3.5 py-2.5 text-label text-fg outline-none focus:border-focus"
              />
            </div>
          )}

          <div>
            <label
              htmlFor="notice-duration"
              className="mb-1.5 block text-caption font-semibold text-muted-fg"
            >
              How long it appears
            </label>
            <select
              id="notice-duration"
              value={form.durationPreset}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  durationPreset: e.target.value as NoticeDurationPreset,
                }))
              }
              className="w-full rounded-control border border-line bg-surface px-3 py-2.5 text-label text-fg outline-none focus:border-focus"
            >
              {NOTICE_DURATION_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {form.durationPreset === "custom" && (
            <div>
              <label
                htmlFor="notice-custom-expiry"
                className="mb-1.5 block text-caption font-semibold text-muted-fg"
              >
                Expires at
              </label>
              <input
                id="notice-custom-expiry"
                type="datetime-local"
                required
                value={form.customExpiresAt}
                onChange={(e) =>
                  setForm((f) => ({ ...f, customExpiresAt: e.target.value }))
                }
                className="w-full rounded-control border border-line bg-surface px-3.5 py-2.5 text-label text-fg outline-none focus:border-focus"
              />
            </div>
          )}

          {/* Mini Popup Preview */}
          {(form.title || form.description) && (
            <div className="rounded-control border border-line bg-surface-raised p-3.5">
              <p className="mb-2 text-caption font-semibold uppercase tracking-wide text-muted-fg">
                Popup preview
              </p>
              <div className="rounded-card border border-line bg-surface p-3.5 shadow-sm">
                <div className="flex items-center gap-1.5 text-caption font-bold uppercase text-brand-strong">
                  <Megaphone className="size-3.5" aria-hidden="true" />
                  Notice
                </div>
                <p className="mt-1.5 text-label font-bold text-fg">
                  {form.title || "Notice title"}
                </p>
                <p className="mt-0.5 text-caption text-muted-fg">
                  {form.description || "Notice description"}
                </p>
                <div className="mt-3 flex justify-end">
                  <span className="inline-flex items-center gap-1 rounded-control bg-brand-strong px-3 py-1.5 text-caption font-semibold text-on-brand">
                    {form.actionType === "dismiss" ? (
                      <Check className="size-3.5" aria-hidden="true" />
                    ) : (
                      <ExternalLink className="size-3.5" aria-hidden="true" />
                    )}
                    {form.actionLabel ||
                      (form.actionType === "link" ? "Learn more" : "Got it")}
                  </span>
                </div>
              </div>
            </div>
          )}

          <div className="flex gap-2">
            {editingId && (
              <Button type="button" variant="secondary" fullWidth onClick={resetForm}>
                Cancel
              </Button>
            )}
            <Button
              type="submit"
              variant="primary"
              fullWidth
              loading={saving}
              leadingIcon={<Plus className="size-4" aria-hidden="true" />}
            >
              {editingId ? "Save Changes" : "Publish Notice"}
            </Button>
          </div>
        </form>
      </div>

      {/* Existing Notices List */}
      <div className="space-y-4 lg:col-span-7">
        <div className="flex items-center justify-between">
          <h2 className="text-body font-bold text-fg">Active &amp; Past Notices</h2>
          <span className="text-caption font-semibold tabular-nums text-muted-fg">
            {notices.length} total
          </span>
        </div>

        {loading ? (
          <div className="flex items-center justify-center rounded-card border border-line bg-surface py-16">
            <Loader className="size-6 animate-spin text-muted-fg" />
          </div>
        ) : notices.length === 0 ? (
          <div className="rounded-card border border-line bg-surface p-10 text-center">
            <Megaphone className="mx-auto mb-3 size-8 text-muted-fg" />
            <p className="text-label font-semibold text-fg">No notices yet</p>
            <p className="mt-1 text-caption text-muted-fg">
              Publish a notice on the left to display a dismissible popup to users or creators.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {notices.map((notice) => {
              const expired = isNoticeExpired(notice.expiresAt);
              const statusTone = !notice.active
                ? "neutral"
                : expired
                  ? "warning"
                  : "success";
              const statusLabel = !notice.active
                ? "Paused"
                : expired
                  ? "Expired"
                  : "Active";

              return (
                <div
                  key={notice.id}
                  className="rounded-card border border-line bg-surface p-4 sm:p-5"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={statusTone}>{statusLabel}</Badge>
                        <Badge tone={notice.audience === "creators" ? "info" : "neutral"}>
                          {notice.audience === "creators"
                            ? "All Creators"
                            : "All Users"}
                        </Badge>
                        {notice.expiresAt ? (
                          <span className="inline-flex items-center gap-1 text-caption text-muted-fg tabular-nums">
                            <Clock className="size-3.5" aria-hidden="true" />
                            Until {new Date(notice.expiresAt).toLocaleString()}
                          </span>
                        ) : (
                          <span className="text-caption text-muted-fg">No expiry</span>
                        )}
                      </div>

                      <h3 className="mt-2 text-body font-bold text-fg">
                        {notice.title}
                      </h3>
                      <p className="mt-1 text-label text-muted-fg">
                        {notice.description}
                      </p>

                      <div className="mt-2.5 flex flex-wrap items-center gap-2 text-caption text-muted-fg">
                        <span className="font-semibold text-fg">
                          Action: {notice.actionLabel}
                        </span>
                        {notice.actionType === "link" && notice.actionUrl && (
                          <span className="truncate font-mono text-brand-strong">
                            → {notice.actionUrl}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busyId === notice.id}
                        onClick={() => void toggleActive(notice)}
                        leadingIcon={
                          notice.active ? (
                            <PauseCircle className="size-4" aria-hidden="true" />
                          ) : (
                            <PlayCircle className="size-4" aria-hidden="true" />
                          )
                        }
                      >
                        {notice.active ? "Pause" : "Activate"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busyId === notice.id}
                        onClick={() => startEdit(notice)}
                        aria-label="Edit notice"
                      >
                        <Edit3 className="size-4" aria-hidden="true" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busyId === notice.id}
                        onClick={() => void deleteNotice(notice.id)}
                        className="text-danger hover:bg-danger-bg"
                        aria-label="Delete notice"
                      >
                        <Trash2 className="size-4" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  if (embedded) return content;

  return (
    <div className="min-h-screen bg-canvas pb-20 text-fg">
      <div className="mx-auto max-w-7xl px-4 pt-8 sm:px-6 lg:px-8">{content}</div>
    </div>
  );
}
