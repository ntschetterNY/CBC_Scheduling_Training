import { NextResponse } from "next/server";
import { buildSchedulePdf } from "@/lib/schedule-export/pdf";
import {
  buildScheduleExport,
  type ExportScope,
} from "@/lib/schedule-export/query";
import { buildScheduleXlsx } from "@/lib/schedule-export/xlsx";
import { getScheduleActor } from "@/lib/scheduling/server";

// pdfkit and the xlsx writer are Node-only, and every response is per-user.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/schedule/export — download a schedule as a formatted workbook or PDF.
 *
 * Query:
 *   format  "xlsx" | "pdf"                 (required)
 *   scope   "all" | "team" | "day"         (default "all")
 *   teamId  uuid                           (required for scope=team)
 *   date    YYYY-MM-DD                     (required for scope=day)
 *   weeks   1-52                           (optional, scope=all|team; left
 *                                          out, every date on record)
 *   from    YYYY-MM-DD                     (optional, scope=all|team)
 *   to      YYYY-MM-DD                     (optional, scope=all|team)
 *
 * Reads run on the caller's own Supabase session, so row-level security — not
 * this handler — decides what can end up in the file. Any signed-in, approved
 * user can export what they can already see on the page.
 */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MIME = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
} as const;

export async function GET(req: Request) {
  const actor = await getScheduleActor();
  if (!actor) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const params = new URL(req.url).searchParams;

  const format = params.get("format");
  if (format !== "xlsx" && format !== "pdf") {
    return NextResponse.json(
      { error: 'format must be "xlsx" or "pdf".' },
      { status: 400 }
    );
  }

  const scope = (params.get("scope") ?? "all") as ExportScope;
  if (scope !== "all" && scope !== "team" && scope !== "day") {
    return NextResponse.json(
      { error: 'scope must be "all", "team" or "day".' },
      { status: 400 }
    );
  }

  const teamId = params.get("teamId") ?? undefined;
  if (scope === "team" && (!teamId || !UUID.test(teamId))) {
    return NextResponse.json(
      { error: "A valid teamId is required for scope=team." },
      { status: 400 }
    );
  }

  const date = params.get("date") ?? undefined;
  if (scope === "day" && (!date || !ISO_DATE.test(date))) {
    return NextResponse.json(
      { error: "A date of YYYY-MM-DD is required for scope=day." },
      { status: 400 }
    );
  }

  // No `weeks` means all data: every date on record, past and future.
  const weeksParam = params.get("weeks");
  const weeksRaw = weeksParam === null ? NaN : Number(weeksParam);
  const weeks = Number.isFinite(weeksRaw)
    ? Math.min(Math.max(Math.trunc(weeksRaw), 1), 52)
    : undefined;

  const from = params.get("from") || undefined;
  const to = params.get("to") || undefined;
  if ((from && !ISO_DATE.test(from)) || (to && !ISO_DATE.test(to))) {
    return NextResponse.json(
      { error: "from and to must be dates of YYYY-MM-DD." },
      { status: 400 }
    );
  }
  if (from && to && from > to) {
    return NextResponse.json(
      { error: "The start date is after the end date." },
      { status: 400 }
    );
  }

  try {
    const model = await buildScheduleExport(actor.supabase, {
      scope,
      teamId,
      date,
      weeks,
      from,
      to,
    });
    const body =
      format === "xlsx"
        ? await buildScheduleXlsx(model)
        : await buildSchedulePdf(model);
    const filename = `${model.fileBase}.${format}`;

    return new NextResponse(new Uint8Array(body), {
      headers: {
        "Content-Type": MIME[format],
        "Content-Length": String(body.length),
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Export failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
