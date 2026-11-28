/**
 * The shape both exporters render.
 *
 * The Excel and PDF writers never touch Supabase or Next — they take a
 * `ScheduleExport` and lay it out. That keeps the two files honest about
 * being presentation only, and means the day sheet, a single team, and the
 * whole 12-week schedule all travel through one structure.
 */

export type AssignmentStatus = "scheduled" | "confirmed" | "declined";

export type ExportCell = {
  /** Null when the slot exists but nobody is in it yet. */
  name: string | null;
  status: AssignmentStatus;
};

export type ExportSection = {
  teamName: string;
  /** Column headers on the grid layout, row labels on the day layout. */
  roles: string[];
  /** Service dates, ascending. Exactly one on the day layout. */
  dates: string[];
  /** `cells[dateIndex][roleIndex]`; null when the team has no such slot. */
  cells: (ExportCell | null)[][];
};

export type ScheduleExport = {
  /** `grid` = dates down, roles across. `day` = one date, teams stacked. */
  layout: "grid" | "day";
  /** Big line in the header band, e.g. "Serve Schedule". */
  title: string;
  /** Under the title — the date or date range the export covers. */
  subtitle: string;
  /** Filename stem: slug-safe, no extension. */
  fileBase: string;
  generatedAt: Date;
  sections: ExportSection[];
  /** Optional one-liner under the heading, e.g. "14 people serving". */
  note?: string;
};

/** Parse a `YYYY-MM-DD` service date as a local date (never UTC-shifted). */
const localDate = (iso: string) => new Date(iso + "T00:00:00");

/** "Sunday, December 7, 2026" */
export const fmtLongDate = (iso: string) =>
  localDate(iso).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });

/** "Sun, Dec 7" — the grid's date column. */
export const fmtShortDate = (iso: string) =>
  localDate(iso).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });

/** "Dec 7, 2026" */
export const fmtMediumDate = (iso: string) =>
  localDate(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

/** "Dec 7, 2026 – Feb 22, 2027", collapsing to one date when they match. */
export const fmtDateRange = (first: string, last: string) =>
  first === last
    ? fmtLongDate(first)
    : `${fmtMediumDate(first)} – ${fmtMediumDate(last)}`;

/** "November 28, 2026 at 3:04 PM" — the generated-on stamp. */
export const fmtStamp = (at: Date) =>
  `${at.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  })} at ${at.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  })}`;

/** Lowercase, hyphenated, filename-safe. */
export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "schedule";
