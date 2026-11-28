"use client";

import { useEffect, useRef, useState } from "react";

type Scope = "all" | "team" | "day";
type Format = "xlsx" | "pdf";

/** Today as YYYY-MM-DD in the viewer's own time zone. */
function localToday() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** Pull the server's filename out of Content-Disposition, with a fallback. */
function filenameFrom(header: string | null, fallback: string) {
  const match = header?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  return match ? decodeURIComponent(match[1]) : fallback;
}

const OPTIONS: {
  format: Format;
  label: string;
  hint: string;
  icon: string;
}[] = [
  {
    format: "xlsx",
    label: "Excel spreadsheet",
    hint: "Opens in Excel, Numbers or Google Sheets",
    icon: "\u{1F4D7}",
  },
  {
    format: "pdf",
    label: "PDF document",
    hint: "Formatted to print or email as-is",
    icon: "\u{1F4C4}",
  },
];

/**
 * "Export" button with a two-item menu: a formatted Excel workbook or a
 * print-ready PDF. Both come from /api/schedule/export, so the file always
 * matches what the page is showing.
 *
 * The download goes through fetch rather than a plain link so a failure can
 * be shown in the UI instead of dumping JSON into a new tab.
 */
export function ScheduleExportMenu({
  scope,
  teamId,
  date,
  weeks,
  variant = "secondary",
  align = "right",
  label = "Export",
}: {
  scope: Scope;
  /** Required when `scope` is "team". */
  teamId?: string;
  /** Required when `scope` is "day" (YYYY-MM-DD). */
  date?: string;
  /** Optional horizon in weeks; the API clamps it to 1-52. Left out, the
   *  file covers every date on record. */
  weeks?: number;
  variant?: "secondary" | "primary" | "ghost";
  align?: "left" | "right";
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<Format | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // Date range for the broad exports. Starts at today so past dates stay out
  // unless asked for; a blank end means "everything ahead".
  const showRange = scope !== "day";
  const [fromDate, setFromDate] = useState(localToday);
  const [toDate, setToDate] = useState("");
  const rangeInvalid = showRange && !!fromDate && !!toDate && fromDate > toDate;

  // Close on outside click / Escape, matching the site nav.
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const disabled = (scope === "team" && !teamId) || (scope === "day" && !date);

  async function download(format: Format) {
    if (busy) return;
    setBusy(format);
    setError(null);
    try {
      const params = new URLSearchParams({ format, scope });
      if (teamId) params.set("teamId", teamId);
      if (date) params.set("date", date);
      if (weeks) params.set("weeks", String(weeks));
      if (showRange && fromDate) params.set("from", fromDate);
      if (showRange && toDate) params.set("to", toDate);

      const res = await fetch(`/api/schedule/export?${params}`);
      if (!res.ok) {
        const detail = await res.json().catch(() => null);
        throw new Error(detail?.error ?? `Export failed (${res.status}).`);
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filenameFrom(
        res.headers.get("Content-Disposition"),
        `schedule.${format}`
      );
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Revoke on the next tick; Safari needs the URL alive during the click.
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Export failed.");
    } finally {
      setBusy(null);
    }
  }

  const btnClass =
    variant === "primary"
      ? "btn-primary"
      : variant === "ghost"
        ? "btn-ghost"
        : "btn-secondary";

  return (
    <div ref={rootRef} className="relative print:hidden">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled || busy !== null}
        aria-expanded={open}
        aria-haspopup="menu"
        className={`${btnClass} gap-2`}
        title={
          disabled ? "Pick a team first" : "Download this schedule as a file"
        }
      >
        <span aria-hidden className="text-base leading-none">
          {busy ? "…" : "↓"}
        </span>
        {busy ? "Preparing…" : label}
      </button>

      {open && (
        <div
          role="menu"
          className={`absolute z-50 mt-2 w-72 overflow-hidden rounded-2xl border
            border-brand-border bg-brand-card py-1 shadow-card
            ${align === "left" ? "left-0" : "right-0"}`}
        >
          {showRange && (
            <div className="border-b border-brand-border px-4 pb-3 pt-2">
              <p className="pb-2 font-sans text-[10px] font-semibold uppercase tracking-[0.18em] text-brand-muted">
                Dates
              </p>
              <div className="grid grid-cols-2 gap-2">
                <label className="font-sans text-xs text-brand-muted">
                  From
                  <input
                    type="date"
                    value={fromDate}
                    max={toDate || undefined}
                    onChange={(e) => setFromDate(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-brand-border bg-brand-surface px-2 py-1 text-sm text-brand-text"
                  />
                </label>
                <label className="font-sans text-xs text-brand-muted">
                  To
                  <input
                    type="date"
                    value={toDate}
                    min={fromDate || undefined}
                    onChange={(e) => setToDate(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-brand-border bg-brand-surface px-2 py-1 text-sm text-brand-text"
                  />
                </label>
              </div>
              <p className="pt-1.5 font-sans text-[11px] text-brand-muted">
                {rangeInvalid
                  ? "From must be on or before To."
                  : `Leave a date blank for no limit${
                      fromDate || toDate ? "" : " (all dates)"
                    }.`}
              </p>
            </div>
          )}
          <p className="px-4 pb-1 pt-2 font-sans text-[10px] font-semibold uppercase tracking-[0.18em] text-brand-muted">
            Download as
          </p>
          {OPTIONS.map((opt) => (
            <button
              key={opt.format}
              type="button"
              role="menuitem"
              onClick={() => void download(opt.format)}
              disabled={busy !== null || rangeInvalid}
              className="flex w-full items-start gap-3 px-4 py-2.5 text-left
                transition-colors hover:bg-brand-surface disabled:opacity-50"
            >
              <span aria-hidden className="mt-0.5 w-5 text-center text-base">
                {opt.icon}
              </span>
              <span className="min-w-0">
                <span className="block font-sans text-sm font-semibold text-brand-text">
                  {opt.label}
                </span>
                <span className="block font-sans text-xs text-brand-muted">
                  {opt.hint}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}

      {error && (
        <p
          role="alert"
          className="absolute right-0 z-50 mt-2 w-64 rounded-xl bg-brand-danger/10
            px-3 py-2 font-sans text-xs text-brand-danger"
        >
          {error}
        </p>
      )}
    </div>
  );
}
