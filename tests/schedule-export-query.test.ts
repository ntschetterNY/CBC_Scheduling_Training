/**
 * buildScheduleExport (lib/schedule-export/query.ts) against a fake Supabase
 * client: the broad exports must cover every date on record (no horizon),
 * page past PostgREST's 1,000-row cap, and include inactive teams that still
 * have assignments.
 *
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildScheduleExport } from "@/lib/schedule-export/query";

type Row = Record<string, unknown>;
type Call = { table: string; filters: string[]; range?: [number, number] };

/** A chainable, thenable stand-in for the bits of the query builder we use. */
function fakeSupabase(tables: Record<string, Row[]>, calls: Call[]) {
  return {
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      const call: Call = { table, filters: [] };
      calls.push(call);
      const q = {
        select: () => q,
        order: () => q,
        eq(col: string, v: unknown) {
          call.filters.push(`eq:${col}`);
          rows = rows.filter((r) => r[col] === v);
          return q;
        },
        gte(col: string, v: string) {
          call.filters.push(`gte:${col}`);
          rows = rows.filter((r) => String(r[col]) >= v);
          return q;
        },
        lte(col: string, v: string) {
          call.filters.push(`lte:${col}`);
          rows = rows.filter((r) => String(r[col]) <= v);
          return q;
        },
        range(a: number, b: number) {
          call.range = [a, b];
          rows = rows.slice(a, b + 1);
          return q;
        },
        then(resolve: (v: { data: Row[]; error: null }) => unknown) {
          return Promise.resolve({ data: rows, error: null }).then(resolve);
        },
      };
      return q;
    },
  } as never;
}

const teams = [
  { id: "t1", name: "Deacons", sort_order: 1, active: true },
  { id: "t2", name: "Old Choir", sort_order: 2, active: false },
];
const roles = [
  { id: "r1", team_id: "t1", name: "Prayer", sort_order: 1, active: true },
  { id: "r2", team_id: "t2", name: "Alto", sort_order: 1, active: true },
];

/** 1,500 deacon dates (well past and well into the future) + 1 choir date. */
function assignments() {
  const rows: Row[] = [];
  const start = new Date("2020-01-05T00:00:00Z");
  for (let i = 0; i < 1500; i++) {
    const d = new Date(start);
    d.setUTCDate(d.getUTCDate() + i * 3);
    rows.push({
      id: `a${i}`,
      team_id: "t1",
      role_id: "r1",
      service_date: d.toISOString().slice(0, 10),
      status: "scheduled",
      people: { id: `p${i % 7}`, full_name: `Person ${i % 7}` },
    });
  }
  rows.push({
    id: "choir",
    team_id: "t2",
    role_id: "r2",
    service_date: "2019-06-02",
    status: "confirmed",
    people: { id: "pc", full_name: "Choir Person" },
  });
  return rows;
}

describe("buildScheduleExport — all data", () => {
  it("exports every date and every team, paging past 1,000 rows", async () => {
    const calls: Call[] = [];
    const sb = fakeSupabase(
      { teams, schedule_roles: roles, assignments: assignments() },
      calls
    );
    const model = await buildScheduleExport(sb, { scope: "all" });

    const deacons = model.sections.find((s) => s.teamName === "Deacons");
    const choir = model.sections.find((s) => s.teamName === "Old Choir");
    assert.equal(deacons?.dates.length, 1500);
    assert.ok(choir, "inactive team with assignments is included");
    assert.equal(choir!.dates[0], "2019-06-02");

    const assignCalls = calls.filter((c) => c.table === "assignments");
    assert.equal(assignCalls.length, 2, "two pages of 1,000");
    for (const c of assignCalls) {
      assert.ok(!c.filters.some((f) => f.includes("service_date")), "no date window");
    }
    assert.match(model.note ?? "", /1501 service dates/);
  });

  it("team export covers all dates for that team only", async () => {
    const calls: Call[] = [];
    const sb = fakeSupabase(
      { teams, schedule_roles: roles, assignments: assignments() },
      calls
    );
    const model = await buildScheduleExport(sb, { scope: "team", teamId: "t1" });
    assert.equal(model.sections.length, 1);
    assert.equal(model.sections[0].dates.length, 1500);
  });

  it("still honours an explicit weeks horizon", async () => {
    const calls: Call[] = [];
    const sb = fakeSupabase(
      { teams, schedule_roles: roles, assignments: assignments() },
      calls
    );
    await buildScheduleExport(sb, { scope: "all", weeks: 4 });
    const c = calls.find((x) => x.table === "assignments")!;
    assert.deepEqual(
      c.filters.filter((f) => f.includes("service_date")),
      ["gte:service_date", "lte:service_date"]
    );
  });

  it("applies an explicit from/to date range", async () => {
    const calls: Call[] = [];
    const sb = fakeSupabase(
      { teams, schedule_roles: roles, assignments: assignments() },
      calls
    );
    const model = await buildScheduleExport(sb, {
      scope: "all",
      from: "2021-01-01",
      to: "2021-12-31",
    });
    const dates = model.sections.flatMap((s) => s.dates);
    assert.ok(dates.length > 0);
    assert.ok(dates.every((d) => d >= "2021-01-01" && d <= "2021-12-31"));
    assert.ok(!model.sections.some((s) => s.teamName === "Old Choir"));
  });

  it("from alone drops the past but keeps everything ahead", async () => {
    const calls: Call[] = [];
    const sb = fakeSupabase(
      { teams, schedule_roles: roles, assignments: assignments() },
      calls
    );
    await buildScheduleExport(sb, { scope: "team", teamId: "t1", from: "2024-06-01" });
    const c = calls.find((x) => x.table === "assignments")!;
    assert.deepEqual(
      c.filters.filter((f) => f.includes("service_date")),
      ["gte:service_date"]
    );
  });
});
