/**
 * The Excel and PDF schedule exports (lib/schedule-export/*).
 *
 * Run: npm test  (node --test with tests/setup/register.mjs registered)
 *
 * The real writers execute against hand-built `ScheduleExport` models — no
 * Supabase involved — and the assertions open the produced files: the `.xlsx`
 * is unzipped and its OOXML parts inspected, the `.pdf` has its content
 * streams inflated. That catches the failures that matter for a file someone
 * else opens: a corrupt archive, a lost sheet, an unmerged title band, a
 * dropped name, or a character the built-in PDF fonts can't encode.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pdfStreams, readZip } from "./setup/zip.ts";
import { buildSchedulePdf } from "@/lib/schedule-export/pdf";
import { buildScheduleXlsx } from "@/lib/schedule-export/xlsx";
import type {
  ExportCell,
  ExportSection,
  ScheduleExport,
} from "@/lib/schedule-export/model";

const GENERATED = new Date("2026-11-28T15:04:00");

const cell = (
  name: string | null,
  status: ExportCell["status"] = "scheduled"
): ExportCell => ({ name, status });

const section = (
  teamName: string,
  roles: string[],
  dates: string[],
  cells: (ExportCell | null)[][]
): ExportSection => ({ teamName, roles, dates, cells });

/** Three teams over three Sundays, with a confirm, a decline, an open slot
 *  and a missing slot — one of each thing a renderer has to handle. */
const gridModel: ScheduleExport = {
  layout: "grid",
  title: "Serve Schedule",
  subtitle: "Nov 29, 2026 – Dec 13, 2026",
  fileBase: "crossbridge-serve-schedule",
  generatedAt: GENERATED,
  note: "3 teams · 3 service dates",
  sections: [
    section(
      "Deacons",
      ["Opening Prayer", "Call to Worship", "Closing Prayer"],
      ["2026-11-29", "2026-12-06", "2026-12-13"],
      [
        [cell("Nathan Tschetter"), cell("Maria González", "confirmed"), cell(null)],
        [cell("Jim Kowalski", "declined"), cell("Sam Lee"), cell("Tony Abara")],
        [cell("Rachel Nguyen"), null, cell("Ken Okafor", "confirmed")],
      ]
    ),
    section(
      "Safety & Security",
      ["Lobby", "Parking Lot"],
      ["2026-11-29", "2026-12-06"],
      [
        [cell("Beth Ann Carpenter"), cell(null)],
        [cell("Deborah Whitfield-Baumgartner"), cell("Pastor Dave Reynolds")],
      ]
    ),
    // A name with a character outside the PDF fonts' built-in encoding, plus
    // a slash that Excel forbids in a sheet name.
    section(
      "Tech Booth / Stream",
      ["Sound (FOH)", "Slides — Lights"],
      ["2026-11-29"],
      [[cell("Renée O’Brien ✓"), cell(null)]]
    ),
  ],
};

const dayModel: ScheduleExport = {
  layout: "day",
  title: "Day Sheet",
  subtitle: "Sunday, November 29, 2026",
  fileBase: "crossbridge-day-sheet-2026-11-29",
  generatedAt: GENERATED,
  note: "5 people serving",
  sections: [
    section(
      "Deacons",
      ["Opening Prayer", "Call to Worship", "Closing Prayer"],
      ["2026-11-29"],
      [[cell("Nathan Tschetter"), cell("Maria Gonz\u00e1lez", "confirmed"), cell("Jim Kowalski", "declined")]]
    ),
    ...gridModel.sections
      .slice(1)
      .map((s) => section(s.teamName, s.roles, [s.dates[0]], [s.cells[0]])),
  ],
};

/** 20 roles across 52 Sundays — forces the PDF to chunk columns and page. */
const hugeModel: ScheduleExport = {
  ...gridModel,
  title: "Deacons Schedule",
  sections: [
    (() => {
      const roles = Array.from({ length: 20 }, (_, i) => `Role Number ${i + 1}`);
      const dates = Array.from({ length: 52 }, (_, i) => {
        const d = new Date("2026-11-29T00:00:00");
        d.setDate(d.getDate() + i * 7);
        return d.toISOString().slice(0, 10);
      });
      return section(
        "Deacons",
        roles,
        dates,
        dates.map((_, di) =>
          roles.map((_, ri) =>
            (di + ri) % 11 === 0 ? cell(null) : cell(`Volunteer ${di}-${ri}`)
          )
        )
      );
    })(),
  ],
};

const emptyGrid: ScheduleExport = { ...gridModel, sections: [], note: undefined };
const emptyDay: ScheduleExport = { ...dayModel, sections: [], note: undefined };

describe("buildScheduleXlsx", () => {
  it("writes a readable workbook with one sheet per team", async () => {
    const files = readZip(await buildScheduleXlsx(gridModel));

    for (const part of [
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/workbook.xml",
      "xl/styles.xml",
      "xl/worksheets/sheet1.xml",
    ]) {
      assert.ok(files.has(part), `missing ${part}`);
    }

    const workbook = files.get("xl/workbook.xml")!;
    assert.match(workbook, /name="Deacons"/);
    assert.match(workbook, /name="Safety &amp; Security"/);
    // "/" is illegal in a sheet name and has to be replaced, not passed through.
    assert.ok(
      !/name="[^"]*\//.test(workbook),
      `sheet name kept an illegal slash: ${workbook}`
    );
    assert.equal(
      files.get("xl/worksheets/sheet3.xml") !== undefined,
      true,
      "expected a third sheet for the third team"
    );
  });

  it("puts every person, open slot and status marker in the cells", async () => {
    const files = readZip(await buildScheduleXlsx(gridModel));
    const strings = files.get("xl/sharedStrings.xml")!;

    assert.match(strings, /Nathan Tschetter/);
    assert.match(strings, /Maria Gonz..?lez ✓/u, "confirmed gets a check");
    assert.match(strings, /Jim Kowalski ✗/u, "declined gets a cross");
    assert.match(strings, /unassigned/, "open slots are called out");
    assert.match(strings, /Opening Prayer/, "role headers are present");
    assert.match(strings, /Generated November 28, 2026 at 3:04/);
  });

  it("freezes the header, merges the title band and sizes the columns", async () => {
    const files = readZip(await buildScheduleXlsx(gridModel));
    const sheet = files.get("xl/worksheets/sheet1.xml")!;

    assert.match(sheet, /state="frozen"/, "header rows and date column freeze");
    assert.match(sheet, /xSplit="1"/);
    assert.match(sheet, /<mergeCell ref="A1:D1"\/>/, "title spans the table");
    assert.match(sheet, /orientation="landscape"/);
    assert.match(sheet, /showGridLines="false"/);
    assert.match(sheet, /<col min="1" max="1" width="\d+/, "columns are sized");

    // The teal brand fill has to survive into the styles part.
    const styles = files.get("xl/styles.xml")!;
    assert.match(styles, /1E5162/i);
    assert.match(styles, /FFD8A23C|D8A23C/i);
  });

  it("writes the day sheet as one Role / Serving / Status sheet", async () => {
    const files = readZip(await buildScheduleXlsx(dayModel));
    const workbook = files.get("xl/workbook.xml")!;
    assert.match(workbook, /name="Day Sheet"/);
    assert.equal(
      files.has("xl/worksheets/sheet2.xml"),
      false,
      "the day sheet is a single sheet"
    );

    const strings = files.get("xl/sharedStrings.xml")!;
    for (const expected of [
      "Sunday, November 29, 2026",
      "Role",
      "Serving",
      "Status",
      "Confirmed",
      "Declined",
      "Open",
      "Deacons",
      "5 people serving",
    ]) {
      assert.ok(strings.includes(expected), `day sheet is missing "${expected}"`);
    }
  });

  it("still produces a valid workbook when nothing is scheduled", async () => {
    for (const model of [emptyGrid, emptyDay]) {
      const files = readZip(await buildScheduleXlsx(model));
      assert.ok(files.has("xl/workbook.xml"));
      assert.match(files.get("xl/sharedStrings.xml")!, /Nothing|No assignments/);
    }
  });

  it("handles a year of dates and 20 roles", async () => {
    const files = readZip(await buildScheduleXlsx(hugeModel));
    const sheet = files.get("xl/worksheets/sheet1.xml")!;
    // 5 title rows + header + 52 dates + spacer + legend.
    assert.match(sheet, /<row r="59"/);
    assert.match(sheet, /<mergeCell ref="A1:U1"\/>/);
  });
});

describe("buildSchedulePdf", () => {
  const isPdf = (buf: Buffer) => buf.subarray(0, 5).toString() === "%PDF-";
  const pageCount = (buf: Buffer) =>
    (buf.toString("latin1").match(/\/Type \/Page[^s]/g) ?? []).length;

  it("writes a landscape PDF with the brand header and a footer", async () => {
    const pdf = await buildSchedulePdf(gridModel);
    assert.ok(isPdf(pdf), "not a PDF");
    assert.ok(pdf.length > 2000, "suspiciously small PDF");

    const text = pdfStreams(pdf);
    assert.match(text, /CROSSBRIDGE CHURCH/);
    assert.match(text, /Serve Schedule/);
    assert.match(text, /Page 1 of/);
    assert.match(text, /Generated November 28, 2026/);
    // Landscape letter: 792 x 612.
    assert.match(pdf.toString("latin1"), /\/MediaBox \[0 0 792 612\]/);
  });

  it("spells statuses out instead of relying on glyphs the fonts lack", async () => {
    const text = pdfStreams(await buildSchedulePdf(gridModel));
    assert.match(text, /Nathan Tschetter/);
    assert.match(text, /\(confirmed\)/);
    assert.match(text, /\(declined\)/);
    assert.match(text, /unassigned/);
    assert.ok(
      !text.includes("✓") && !text.includes("✗"),
      "check marks are not encodable in the built-in fonts"
    );
  });

  it("writes the day sheet in portrait", async () => {
    const pdf = await buildSchedulePdf(dayModel);
    assert.ok(isPdf(pdf));
    assert.match(pdf.toString("latin1"), /\/MediaBox \[0 0 612 792\]/);
    const text = pdfStreams(pdf);
    assert.match(text, /Day Sheet/);
    assert.match(text, /Sunday, November 29, 2026/);
    assert.match(text, /OPENING PRAYER/);
  });

  it("pages and chunks a year of dates across 20 roles", async () => {
    const pdf = await buildSchedulePdf(hugeModel);
    assert.ok(isPdf(pdf));
    const pages = pageCount(pdf);
    assert.ok(pages > 3, `expected several pages, got ${pages}`);
    const text = pdfStreams(pdf);
    assert.match(text, /roles 1 of/, "wide tables are split by role");
    assert.match(text, new RegExp(`Page ${pages} of ${pages}`));
  });

  it("still produces a valid PDF when nothing is scheduled", async () => {
    for (const model of [emptyGrid, emptyDay]) {
      const pdf = await buildSchedulePdf(model);
      assert.ok(isPdf(pdf));
      assert.match(pdfStreams(pdf), /Nothing|No assignments/);
    }
  });
});
