import type { SupabaseClient } from "@supabase/supabase-js";
import {
  fmtDateRange,
  fmtLongDate,
  slug,
  type AssignmentStatus,
  type ExportCell,
  type ExportSection,
  type ScheduleExport,
} from "@/lib/schedule-export/model";

export type ExportScope = "all" | "team" | "day";

export type ExportRequest = {
  scope: ExportScope;
  /** Required for `scope=team`. */
  teamId?: string;
  /** Required for `scope=day` (YYYY-MM-DD). */
  date?: string;
  /**
   * Optional horizon in weeks ahead for `all` / `team`. Left out, the export
   * covers every date on record, past and future.
   */
  weeks?: number;
  /** Optional first date to include (YYYY-MM-DD), for `all` / `team`. */
  from?: string;
  /** Optional last date to include (YYYY-MM-DD), for `all` / `team`. */
  to?: string;
};

/** PostgREST caps a single response (1,000 rows by default), so page through. */
const PAGE_SIZE = 1000;

async function fetchAll<T>(
  page: (
    from: number,
    to: number
  ) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const rows: T[] = [];
  for (let start = 0; ; start += PAGE_SIZE) {
    const { data, error } = await page(start, start + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return rows;
  }
}

type TeamRow = { id: string; name: string; sort_order: number };
type RoleRow = {
  id: string;
  team_id: string;
  name: string;
  sort_order: number;
  active: boolean;
};
type AssignmentRow = {
  id: string;
  team_id: string;
  role_id: string;
  service_date: string;
  status: string;
  people: { id: string; full_name: string } | null;
};

const asStatus = (s: string): AssignmentStatus =>
  s === "confirmed" || s === "declined" ? s : "scheduled";

/**
 * Read the schedule for one export request and shape it for the renderers.
 *
 * Runs on the caller's Supabase session, so row-level security decides what
 * lands in the file — an export can never reveal more than the page it was
 * downloaded from.
 */
export async function buildScheduleExport(
  supabase: SupabaseClient,
  req: ExportRequest
): Promise<ScheduleExport> {
  const isDay = req.scope === "day";
  // A day sheet is one date. The broad exports cover every date on record
  // unless a horizon is asked for explicitly.
  let from: string | undefined;
  let to: string | undefined;
  if (isDay) {
    from = to = req.date!;
  } else if (req.weeks) {
    from = new Date().toISOString().slice(0, 10);
    const horizon = new Date(from + "T00:00:00");
    horizon.setDate(horizon.getDate() + req.weeks * 7);
    to = horizon.toISOString().slice(0, 10);
  }
  // An explicit date range wins over the weeks horizon, end by end.
  if (!isDay) {
    if (req.from) from = req.from;
    if (req.to) to = req.to;
  }

  // Teams: every team, active or not. Teams with nothing scheduled are still
  // left off the broad exports below, so retired teams only show up when they
  // have assignments on record.
  const teamQuery = supabase
    .from("teams")
    .select("id, name, sort_order")
    .order("sort_order");
  const { data: teamData, error: teamErr } =
    req.scope === "team" ? await teamQuery.eq("id", req.teamId!) : await teamQuery;
  if (teamErr) throw new Error(teamErr.message);
  const teams = (teamData ?? []) as TeamRow[];

  const [roles, assignmentRows] = await Promise.all([
    fetchAll<RoleRow>((start, end) =>
      supabase
        .from("schedule_roles")
        .select("id, team_id, name, sort_order, active")
        .order("sort_order")
        .order("id")
        .range(start, end)
    ),
    fetchAll<AssignmentRow>((start, end) => {
      let q = supabase
        .from("assignments")
        .select(
          "id, team_id, role_id, service_date, status, people(id, full_name)"
        );
      if (from) q = q.gte("service_date", from);
      if (to) q = q.lte("service_date", to);
      if (req.scope === "team") q = q.eq("team_id", req.teamId!);
      // A stable order (date, then id) keeps pages from overlapping.
      return q.order("service_date").order("id").range(start, end);
    }),
  ]);

  const assignments = assignmentRows.filter((a) =>
    teams.some((t) => t.id === a.team_id)
  );

  const sections: ExportSection[] = [];
  for (const team of teams) {
    const teamAssignments = assignments.filter((a) => a.team_id === team.id);
    // A team with nothing scheduled is left off the broad exports; for a
    // single-team export it stays, so the file says so plainly.
    if (teamAssignments.length === 0 && req.scope !== "team") continue;

    // Active roles, plus any retired role that still holds an assignment, so
    // nothing on the schedule is silently dropped from the file.
    const teamRoles = roles.filter(
      (r) =>
        r.team_id === team.id &&
        (r.active || teamAssignments.some((a) => a.role_id === r.id))
    );
    const dates = [...new Set(teamAssignments.map((a) => a.service_date))].sort();

    const cells = dates.map((date) =>
      teamRoles.map((role): ExportCell | null => {
        const a = teamAssignments.find(
          (x) => x.service_date === date && x.role_id === role.id
        );
        if (!a) return null;
        return { name: a.people?.full_name ?? null, status: asStatus(a.status) };
      })
    );

    sections.push({
      teamName: team.name,
      roles: teamRoles.map((r) => r.name),
      dates,
      cells,
    });
  }

  const peopleServing = new Set(
    assignments.filter((a) => a.people).map((a) => a.people!.id)
  ).size;

  // Title, subtitle, filename and note per scope.
  const generatedAt = new Date();
  if (isDay) {
    return {
      layout: "day",
      title: "Day Sheet",
      subtitle: fmtLongDate(req.date!),
      fileBase: `crossbridge-day-sheet-${req.date}`,
      generatedAt,
      sections,
      note:
        peopleServing > 0
          ? `${peopleServing} ${peopleServing === 1 ? "person" : "people"} serving`
          : undefined,
    };
  }

  const allDates = [...new Set(assignments.map((a) => a.service_date))].sort();
  const covered =
    allDates.length > 0
      ? fmtDateRange(allDates[0], allDates[allDates.length - 1])
      : req.from || req.to
        ? "No service dates in this range"
        : req.weeks
        ? `Next ${req.weeks} weeks`
        : "No service dates on record";

  if (req.scope === "team") {
    const teamName = teams[0]?.name ?? "Team";
    return {
      layout: "grid",
      title: `${teamName} Schedule`,
      subtitle: covered,
      fileBase: `crossbridge-${slug(teamName)}-schedule`,
      generatedAt,
      sections,
      note: `${allDates.length} ${
        allDates.length === 1 ? "service date" : "service dates"
      } · ${peopleServing} ${peopleServing === 1 ? "person" : "people"}`,
    };
  }

  return {
    layout: "grid",
    title: "Serve Schedule",
    subtitle: covered,
    fileBase: "crossbridge-serve-schedule",
    generatedAt,
    sections,
    note: `${sections.length} ${
      sections.length === 1 ? "team" : "teams"
    } · ${allDates.length} ${
      allDates.length === 1 ? "service date" : "service dates"
    } · ${peopleServing} ${peopleServing === 1 ? "person" : "people"}`,
  };
}
