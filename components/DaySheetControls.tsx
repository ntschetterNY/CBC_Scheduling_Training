"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ScheduleExportMenu } from "./ScheduleExportMenu";

/**
 * Screen-only controls for the day sheet: previous / next service date, a
 * free date picker for ad hoc lookups, the print button, and the export menu.
 *
 * Print uses the browser's own dialog (which doubles as "Save as PDF") and
 * prints what's on screen; Export downloads the server-rendered Excel or PDF,
 * which looks the same for everyone no matter the browser.
 */
export function DaySheetControls({
  date,
  prevDate,
  nextDate,
}: {
  date: string;
  prevDate: string | null;
  nextDate: string | null;
}) {
  const router = useRouter();

  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      {prevDate ? (
        <Link href={`/schedule/day/${prevDate}`} className="btn-secondary">
          ← Previous
        </Link>
      ) : (
        <span className="btn-secondary opacity-40" aria-disabled>
          ← Previous
        </span>
      )}
      {nextDate ? (
        <Link href={`/schedule/day/${nextDate}`} className="btn-secondary">
          Next →
        </Link>
      ) : (
        <span className="btn-secondary opacity-40" aria-disabled>
          Next →
        </span>
      )}
      <input
        type="date"
        value={date}
        onChange={(e) => {
          if (e.target.value) router.push(`/schedule/day/${e.target.value}`);
        }}
        className="input w-auto"
        aria-label="Jump to date"
      />
      <button type="button" onClick={() => window.print()} className="btn-secondary">
        Print
      </button>
      <ScheduleExportMenu scope="day" date={date} variant="primary" />
    </div>
  );
}
