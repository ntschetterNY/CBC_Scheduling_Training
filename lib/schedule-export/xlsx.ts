import writeXlsxFile, {
  type CellObject,
  type Row,
  type SheetData,
} from "write-excel-file/node";
import {
  fmtShortDate,
  fmtStamp,
  type ExportCell,
  type ExportSection,
  type ScheduleExport,
} from "@/lib/schedule-export/model";
import { C } from "@/lib/schedule-export/theme";

/**
 * Builds the `.xlsx` workbook.
 *
 * Written for someone who will open this in Excel and immediately print it or
 * read it on a phone — not for a data analyst. So: a branded title block on
 * every sheet, frozen headers, one sheet per team, sized columns, zebra rows,
 * a tinted cell wherever a slot is still open, and a legend at the bottom.
 */

const LEGEND =
  "✓ confirmed   ✗ declined   — unassigned — slot still open";

/** Excel forbids : \ / ? * [ ] in sheet names and caps them at 31 characters. */
function sheetName(raw: string, taken: Set<string>) {
  const base = raw.replace(/[:\\/?*[\]]/g, " ").trim().slice(0, 31) || "Sheet";
  let name = base;
  for (let i = 2; taken.has(name.toLowerCase()); i++) {
    const suffix = ` (${i})`;
    name = base.slice(0, 31 - suffix.length) + suffix;
  }
  taken.add(name.toLowerCase());
  return name;
}

/** Column width in characters, from the widest thing that has to fit in it. */
const widthFor = (values: string[], min: number, max: number) =>
  Math.min(max, Math.max(min, ...values.map((v) => v.length + 3)));

/** The one place that decides how a filled, open, or missing slot reads. */
function personCell(cell: ExportCell | null, zebra: boolean): CellObject {
  const base = {
    borderStyle: "thin" as const,
    borderColor: C.border,
    alignVertical: "center" as const,
    fontSize: 11,
  };
  if (!cell) {
    // No such slot on this date — a structural gap, not an unfilled one.
    return {
      ...base,
      value: "\u2014",
      align: "center",
      textColor: C.muted,
      backgroundColor: zebra ? C.zebra : C.white,
    };
  }
  if (!cell.name) {
    return {
      ...base,
      value: "— unassigned —",
      fontStyle: "italic" as const,
      textColor: C.danger,
      backgroundColor: C.openSlot,
    };
  }
  const mark =
    cell.status === "confirmed"
      ? " ✓"
      : cell.status === "declined"
        ? " ✗"
        : "";
  return {
    ...base,
    value: cell.name + mark,
    textColor:
      cell.status === "confirmed"
        ? C.success
        : cell.status === "declined"
          ? C.danger
          : C.text,
    fontWeight: cell.status === "declined" ? ("bold" as const) : undefined,
    backgroundColor: zebra ? C.zebra : C.white,
  };
}

/** Title band + gold rule + generated-on line, repeated at the top of each sheet. */
function titleBlock(
  model: ScheduleExport,
  heading: string,
  subheading: string,
  cols: number
): SheetData {
  const span = (cell: Record<string, unknown>): Row =>
    [{ ...cell, columnSpan: cols }, ...Array(cols - 1).fill(null)] as Row;

  return [
    span({
      value: heading,
      fontSize: 16,
      fontWeight: "bold",
      textColor: C.white,
      backgroundColor: C.teal,
      alignVertical: "center",
      height: 30,
    }),
    span({
      value: subheading,
      fontSize: 11,
      textColor: C.onTeal,
      backgroundColor: C.teal,
      alignVertical: "center",
      height: 18,
    }),
    span({ value: "", backgroundColor: C.gold, height: 4 }),
    span({
      value: [
        "CrossBridge Church · Serve Teams",
        model.note,
        `Generated ${fmtStamp(model.generatedAt)}`,
      ]
        .filter(Boolean)
        .join("  ·  "),
      fontSize: 9,
      textColor: C.muted,
      height: 18,
      alignVertical: "center",
    }),
    span({ value: "", height: 6 }),
  ];
}

const legendRow = (cols: number): Row =>
  [
    {
      value: LEGEND,
      columnSpan: cols,
      fontSize: 9,
      fontStyle: "italic" as const,
      textColor: C.muted,
      height: 18,
    },
    ...Array(cols - 1).fill(null),
  ] as Row;

/** One team = one sheet: service dates down the side, roles across the top. */
function gridSheet(model: ScheduleExport, section: ExportSection) {
  const cols = section.roles.length + 1;
  const data: SheetData = titleBlock(
    model,
    section.teamName,
    `${model.title} · ${model.subtitle}`,
    cols
  );

  const headerRowIndex = data.length + 1; // 1-based, for the freeze pane

  data.push([
    {
      value: "Service date",
      fontWeight: "bold",
      fontSize: 10,
      textColor: C.white,
      backgroundColor: C.tealLight,
      borderStyle: "thin",
      borderColor: C.teal,
      alignVertical: "center",
      height: 28,
    },
    ...section.roles.map((role) => ({
      value: role,
      fontWeight: "bold" as const,
      fontSize: 10,
      textColor: C.white,
      backgroundColor: C.tealLight,
      borderStyle: "thin" as const,
      borderColor: C.teal,
      align: "center" as const,
      alignVertical: "center" as const,
      wrap: true,
    })),
  ] as Row);

  section.dates.forEach((date, i) => {
    const zebra = i % 2 === 1;
    data.push([
      {
        value: fmtShortDate(date),
        fontWeight: "bold",
        fontSize: 11,
        textColor: C.teal,
        backgroundColor: zebra ? C.zebra : C.white,
        borderStyle: "thin",
        borderColor: C.border,
        alignVertical: "center",
        height: 20,
      },
      ...section.cells[i].map((cell) => personCell(cell, zebra)),
    ] as Row);
  });

  data.push([null], legendRow(cols));

  const columns = [
    { width: widthFor(section.dates.map(fmtShortDate), 16, 20) },
    ...section.roles.map((role, r) => ({
      width: widthFor(
        [role, ...section.cells.map((row) => row[r]?.name ?? "unassigned")],
        14,
        28
      ),
    })),
  ];

  return {
    data,
    columns,
    orientation: "landscape" as const,
    showGridLines: false,
    stickyRowsCount: headerRowIndex,
    stickyColumnsCount: 1,
  };
}

/** One service date, every team stacked as its own Role / Serving block. */
function daySheet(model: ScheduleExport) {
  const cols = 3;
  const data: SheetData = titleBlock(
    model,
    model.title,
    model.subtitle,
    cols
  );
  const headerRowIndex = data.length;

  for (const section of model.sections) {
    data.push([
      {
        value: section.teamName,
        columnSpan: cols,
        fontSize: 12,
        fontWeight: "bold",
        textColor: C.white,
        backgroundColor: C.teal,
        alignVertical: "center",
        height: 22,
      },
      null,
      null,
    ] as Row);

    data.push(
      ["Role", "Serving", "Status"].map((h) => ({
        value: h,
        fontWeight: "bold" as const,
        fontSize: 9,
        textColor: C.muted,
        backgroundColor: C.surface,
        borderStyle: "thin" as const,
        borderColor: C.border,
      })) as Row
    );

    section.roles.forEach((role, r) => {
      const cell = section.cells[0]?.[r] ?? null;
      const person = personCell(cell, false);
      data.push([
        {
          value: role,
          fontSize: 11,
          textColor: C.text,
          borderStyle: "thin",
          borderColor: C.border,
          alignVertical: "center",
          height: 20,
        },
        { ...person, fontWeight: cell?.name ? "bold" : person.fontWeight },
        {
          value: cell
            ? cell.name
              ? cell.status === "confirmed"
                ? "Confirmed"
                : cell.status === "declined"
                  ? "Declined"
                  : "Scheduled"
              : "Open"
            : "",
          fontSize: 10,
          textColor:
            cell?.status === "confirmed"
              ? C.success
              : cell && (cell.status === "declined" || !cell.name)
                ? C.danger
                : C.muted,
          borderStyle: "thin",
          borderColor: C.border,
          alignVertical: "center",
        },
      ] as Row);
    });

    data.push([null]);
  }

  if (model.sections.length === 0) {
    data.push([
      {
        value: "Nothing is scheduled for this date yet.",
        columnSpan: cols,
        fontSize: 11,
        fontStyle: "italic",
        textColor: C.muted,
      },
      null,
      null,
    ] as Row);
  }

  data.push(legendRow(cols));

  const allRoles = model.sections.flatMap((s) => s.roles);
  const allNames = model.sections.flatMap((s) =>
    (s.cells[0] ?? []).map((c) => c?.name ?? "unassigned")
  );

  return {
    data,
    columns: [
      { width: widthFor(allRoles, 22, 34) },
      { width: widthFor(allNames, 24, 34) },
      { width: 14 },
    ],
    showGridLines: false,
    stickyRowsCount: headerRowIndex,
  };
}

/** Shown instead of a grid when the window has nothing in it at all. */
function emptySheet(model: ScheduleExport) {
  const data: SheetData = titleBlock(model, model.title, model.subtitle, 1);
  data.push([
    {
      value: "No assignments in this window yet.",
      fontSize: 11,
      fontStyle: "italic",
      textColor: C.muted,
    },
  ]);
  return { data, columns: [{ width: 60 }], showGridLines: false };
}

export async function buildScheduleXlsx(model: ScheduleExport): Promise<Buffer> {
  const taken = new Set<string>();

  if (model.layout === "day") {
    return writeXlsxFile(
      [{ ...daySheet(model), sheet: sheetName("Day Sheet", taken) }],
      { fontFamily: "Calibri", fontSize: 11 }
    ).toBuffer();
  }

  const sheets =
    model.sections.length > 0
      ? model.sections.map((section) => ({
          ...gridSheet(model, section),
          sheet: sheetName(section.teamName, taken),
        }))
      : [{ ...emptySheet(model), sheet: sheetName("Schedule", taken) }];

  return writeXlsxFile(sheets, { fontFamily: "Calibri", fontSize: 11 }).toBuffer();
}
