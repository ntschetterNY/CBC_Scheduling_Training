import PDFDocument from "pdfkit";
import {
  fmtShortDate,
  fmtStamp,
  type ExportCell,
  type ScheduleExport,
} from "@/lib/schedule-export/model";
import { C } from "@/lib/schedule-export/theme";

/**
 * Builds the `.pdf`.
 *
 * Laid out by hand with pdfkit rather than printed from the page, so the file
 * is identical whoever downloads it and whatever browser they use: a teal
 * header band on every page, tables that repeat their header when they break,
 * open slots tinted red, and "Page 1 of 3" in the footer.
 *
 * Only the built-in Helvetica faces are used, which keeps the file small and
 * needs no font bundling. They stop at Latin-1, though, so statuses are spelled
 * out rather than ticked, and `pdfSafe()` folds anything a volunteer's name
 * might carry (smart quotes, an em dash, an emoji) down to characters the
 * fonts can actually encode.
 */

const FONT = "Helvetica";
const BOLD = "Helvetica-Bold";
const OBLIQUE = "Helvetica-Oblique";

const BAND_H = 62;
const FOOTER_H = 34;
const PAD = 6;

/**
 * Fold a string down to what the built-in fonts can encode (WinAnsi, which is
 * Latin-1 plus a little). Typographic punctuation becomes its ASCII twin;
 * anything still out of range is dropped rather than drawn as garbage.
 */
function pdfSafe(s: string) {
  return s
    .replace(/[\u2018\u2019\u201b]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2022/g, "\u00b7")
    .replace(/\u2026/g, "...")
    .replace(/[^\t\n\r\u0020-\u007e\u00a0-\u00ff]/g, "");
}

type Doc = PDFKit.PDFDocument;

/** A table cell, already resolved to text plus the colors it draws in. */
type Box = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  fill?: string;
  align?: "left" | "center";
  /** Overrides the row's font size — the day sheet sets its labels smaller. */
  size?: number;
};

/** The one place that decides how a filled, open, or missing slot reads. */
function personBox(cell: ExportCell | null): Box {
  if (!cell) return { text: "" };
  if (!cell.name)
    return { text: "unassigned", italic: true, color: C.danger, fill: C.openSlot };
  if (cell.status === "confirmed")
    return { text: `${cell.name} (confirmed)`, color: C.success };
  if (cell.status === "declined")
    return { text: `${cell.name} (declined)`, color: C.danger, bold: true };
  return { text: cell.name, color: C.text };
}

/** Teal band with the eyebrow, title, and the covered dates on the right. */
function drawBand(doc: Doc, model: ScheduleExport, heading: string) {
  const w = doc.page.width;
  doc.save();
  doc.rect(0, 0, w, BAND_H).fill(C.teal);
  doc.rect(0, BAND_H - 3, w, 3).fill(C.gold);

  const left = doc.page.margins.left;
  doc
    .font(BOLD)
    .fontSize(7.5)
    .fillColor(C.gold)
    .text(pdfSafe("CROSSBRIDGE CHURCH · SERVE TEAMS"), left, 14, {
      characterSpacing: 1.6,
    });
  doc
    .font(FONT)
    .fontSize(19)
    .fillColor(C.white)
    .text(pdfSafe(heading), left, 28, { lineBreak: false });

  const right = w - doc.page.margins.right;
  doc
    .font(FONT)
    .fontSize(9.5)
    .fillColor(C.onTeal)
    .text(pdfSafe(model.subtitle), left, 34, {
      width: right - left,
      align: "right",
      lineBreak: false,
    });
  if (model.note)
    doc
      .fontSize(8)
      .text(pdfSafe(model.note), left, 47, {
        width: right - left,
        align: "right",
        lineBreak: false,
      });
  doc.restore();
}

/** Hairline, generated-on stamp, legend, and the page number. */
function drawFooter(doc: Doc, model: ScheduleExport, page: number, pages: number) {
  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const y = doc.page.height - FOOTER_H;
  // The footer sits below the bottom margin, and pdfkit starts a new page for
  // any text past it — so drop the margin for the duration of the draw.
  const bottomMargin = doc.page.margins.bottom;
  doc.page.margins.bottom = 0;
  doc.save();
  doc
    .moveTo(left, y)
    .lineTo(right, y)
    .lineWidth(0.5)
    .strokeColor(C.border)
    .stroke();
  doc
    .font(FONT)
    .fontSize(7.5)
    .fillColor(C.muted)
    .text(
      pdfSafe(
        `Generated ${fmtStamp(model.generatedAt)}  ·  (confirmed) replied yes  ·  (declined) replied no  ·  unassigned = slot still open`
      ),
      left,
      y + 8,
      { width: right - left - 70, lineBreak: false }
    );
  doc.text(`Page ${page} of ${pages}`, left, y + 8, {
    width: right - left,
    align: "right",
    lineBreak: false,
  });
  doc.restore();
  doc.page.margins.bottom = bottomMargin;
}

/** First and last y a table row may occupy, between band and footer. */
const CONTENT_TOP = BAND_H + 18;
const contentBottom = (doc: Doc) => doc.page.height - FOOTER_H - 10;

/**
 * Column widths that fit the page: start from what each column needs, then
 * share any slack out proportionally so the table spans the full width.
 * Returns null when even the minimums don't fit, which tells the caller to
 * split the roles across several tables.
 */
function fitColumns(
  doc: Doc,
  headers: string[],
  columnTexts: string[][],
  avail: number,
  minWidth: number
) {
  const want = headers.map((header, i) => {
    const headerW = doc.font(BOLD).fontSize(8.5).widthOfString(pdfSafe(header));
    const bodyW = Math.max(
      0,
      ...columnTexts[i].map((t) =>
        doc.font(FONT).fontSize(9).widthOfString(pdfSafe(t))
      )
    );
    return Math.max(minWidth, Math.ceil(Math.max(headerW, bodyW)) + PAD * 2);
  });

  const total = want.reduce((a, b) => a + b, 0);
  if (total <= avail) {
    const slack = (avail - total) / want.length;
    return want.map((w) => w + slack);
  }
  if (minWidth * want.length > avail) return null;

  // Shrink the roomiest columns first so short ones stay readable.
  const scaled = [...want];
  let over = total - avail;
  while (over > 0.5) {
    const shrinkable = scaled
      .map((w, i) => ({ w, i }))
      .filter((c) => c.w > minWidth);
    if (shrinkable.length === 0) return null;
    const take = Math.min(
      over / shrinkable.length,
      Math.max(...shrinkable.map((c) => c.w)) - minWidth
    );
    if (take <= 0) return null;
    for (const c of shrinkable) {
      const amount = Math.min(take, c.w - minWidth);
      scaled[c.i] -= amount;
      over -= amount;
    }
  }
  return scaled;
}

/** Row height needed for the tallest wrapped cell in it. */
function rowHeight(doc: Doc, boxes: Box[], widths: number[], size: number) {
  let h = 0;
  boxes.forEach((box, i) => {
    if (!box.text) return;
    doc
      .font(box.bold ? BOLD : box.italic ? OBLIQUE : FONT)
      .fontSize(box.size ?? size);
    h = Math.max(
      h,
      doc.heightOfString(pdfSafe(box.text), { width: widths[i] - PAD * 2 })
    );
  });
  return Math.max(18, Math.ceil(h) + 9);
}

function drawRow(
  doc: Doc,
  boxes: Box[],
  widths: number[],
  x: number,
  y: number,
  h: number,
  size: number,
  opts: { rowFill?: string; grid?: boolean } = {}
) {
  let cx = x;
  boxes.forEach((box, i) => {
    const w = widths[i];
    const fill = box.fill ?? opts.rowFill;
    if (fill) doc.rect(cx, y, w, h).fill(fill);
    if (opts.grid)
      doc.rect(cx, y, w, h).lineWidth(0.5).strokeColor(C.border).stroke();
    if (box.text) {
      doc
        .font(box.bold ? BOLD : box.italic ? OBLIQUE : FONT)
        .fontSize(box.size ?? size)
        .fillColor(box.color ?? C.text)
        .text(pdfSafe(box.text), cx + PAD, y + 5.5, {
          width: w - PAD * 2,
          align: box.align ?? "left",
          ellipsis: true,
          height: h - 8,
        });
    }
    cx += w;
  });
}

/** `grid` layout: for each team, service dates down and roles across. */
function renderGrid(doc: Doc, model: ScheduleExport) {
  const left = doc.page.margins.left;
  const avail = doc.page.width - left - doc.page.margins.right;
  let y = CONTENT_TOP;
  let first = true;

  for (const section of model.sections) {
    // Roles are chunked only if there are too many to fit across the page.
    const chunks: number[][] = [];
    const indices = section.roles.map((_, i) => i);
    const fitted = fitColumns(
      doc,
      ["Service date", ...section.roles],
      [
        section.dates.map(fmtShortDate),
        ...section.roles.map((_, r) =>
          section.cells.map((row) => personBox(row[r]).text)
        ),
      ],
      avail,
      70
    );
    if (fitted) {
      chunks.push(indices);
    } else {
      // Too many roles for one page: give each role ~110pt (enough for a full
      // name on two lines) and split the table across as many passes as that
      // takes, each repeating the date column.
      const per = Math.max(1, Math.floor((avail - 90) / 110));
      for (let i = 0; i < indices.length; i += per)
        chunks.push(indices.slice(i, i + per));
    }

    chunks.forEach((chunk, chunkIndex) => {
      const roles = chunk.map((i) => section.roles[i]);
      const chunkWidths =
        chunks.length === 1 && fitted
          ? fitted
          : fitColumns(
              doc,
              ["Service date", ...roles],
              [
                section.dates.map(fmtShortDate),
                ...chunk.map((i) =>
                  section.cells.map((row) => personBox(row[i]).text)
                ),
              ],
              avail,
              64
            );
      // Chunks are sized to fit, but never crash an export over a column
      // measurement: fall back to equal shares of the page.
      const widths =
        chunkWidths ?? Array(roles.length + 1).fill(avail / (roles.length + 1));

      const heading =
        chunks.length === 1
          ? section.teamName
          : `${section.teamName} (roles ${chunkIndex + 1} of ${chunks.length})`;

      const headerBoxes: Box[] = [
        { text: "Service date", bold: true, color: C.white },
        ...roles.map((r) => ({
          text: r,
          bold: true,
          color: C.white,
          align: "center" as const,
        })),
      ];
      const headerH = rowHeight(doc, headerBoxes, widths, 8.5);

      const newPage = () => {
        doc.addPage();
        y = CONTENT_TOP;
      };

      // Team heading + its table header must not be stranded at a page end.
      if (!first && y + 26 + headerH + 24 > contentBottom(doc)) newPage();
      first = false;

      doc
        .font(BOLD)
        .fontSize(12)
        .fillColor(C.teal)
        .text(pdfSafe(heading), left, y);
      y += 18;

      const drawHeader = () => {
        drawRow(doc, headerBoxes, widths, left, y, headerH, 8.5, {
          rowFill: C.tealLight,
          grid: true,
        });
        y += headerH;
      };
      drawHeader();

      section.dates.forEach((date, i) => {
        const boxes: Box[] = [
          { text: fmtShortDate(date), bold: true, color: C.teal },
          ...chunk.map((r) => personBox(section.cells[i][r])),
        ];
        const h = rowHeight(doc, boxes, widths, 9);
        if (y + h > contentBottom(doc)) {
          newPage();
          doc
            .font(BOLD)
            .fontSize(12)
            .fillColor(C.teal)
            .text(pdfSafe(`${heading} (continued)`), left, y);
          y += 18;
          drawHeader();
        }
        drawRow(doc, boxes, widths, left, y, h, 9, {
          rowFill: i % 2 === 1 ? C.zebra : C.white,
          grid: true,
        });
        y += h;
      });

      y += 22;
    });
  }

  if (model.sections.length === 0) {
    doc
      .font(OBLIQUE)
      .fontSize(11)
      .fillColor(C.muted)
      .text("No assignments in this window yet.", left, y);
  }
}

/**
 * `day` layout: one card per team, two columns, each new card going into
 * whichever column is currently shorter — the printed sheet volunteers tape
 * to the booth wall.
 */
function renderDay(doc: Doc, model: ScheduleExport) {
  const left = doc.page.margins.left;
  const avail = doc.page.width - left - doc.page.margins.right;
  const gutter = 18;
  const CARD_HEADER_H = 28;
  const colW = (avail - gutter) / 2;
  const colX = [left, left + colW + gutter];
  let colY = [CONTENT_TOP, CONTENT_TOP];

  const ROLE_W = colW * 0.44;
  const NAME_W = colW - ROLE_W;

  for (const section of model.sections) {
    // Boxes are built once and both measured and drawn, so a row is never
    // sized for one string and then painted with a wider one.
    const rows = section.roles.map((role, r) => {
      const person = personBox(section.cells[0]?.[r] ?? null);
      const boxes: Box[] = [
        { text: role.toUpperCase(), color: C.muted, bold: true, size: 8 },
        { ...person, bold: person.bold ?? !!person.text, size: 11 },
      ];
      return boxes;
    });
    const heights = rows.map((boxes) =>
      rowHeight(doc, boxes, [ROLE_W, NAME_W], 11)
    );
    const cardH = CARD_HEADER_H + heights.reduce((a, b) => a + b, 0);

    let c = colY[0] <= colY[1] ? 0 : 1;
    if (colY[c] + cardH > contentBottom(doc)) {
      // Try the other column before spending a page on it.
      const other = c === 0 ? 1 : 0;
      if (colY[other] + cardH <= contentBottom(doc)) {
        c = other;
      } else {
        doc.addPage();
        colY = [CONTENT_TOP, CONTENT_TOP];
        c = 0;
      }
    }

    const x = colX[c];
    let y = colY[c];

    // Card frame, so each team reads as its own block on the page.
    doc
      .roundedRect(x, y, colW, cardH, 6)
      .lineWidth(0.5)
      .strokeColor(C.border)
      .stroke();
    doc.save();
    doc.roundedRect(x, y, colW, CARD_HEADER_H, 6).clip();
    doc.rect(x, y, colW, CARD_HEADER_H).fill(C.teal);
    doc.restore();
    doc
      .font(BOLD)
      .fontSize(11)
      .fillColor(C.white)
      .text(pdfSafe(section.teamName), x + PAD + 2, y + 9, {
        width: colW - PAD * 2 - 4,
        ellipsis: true,
        lineBreak: false,
      });
    y += CARD_HEADER_H;

    rows.forEach((boxes, i) => {
      const h = heights[i];
      drawRow(doc, boxes, [ROLE_W, NAME_W], x, y, h, 11, {
        rowFill: boxes[1].fill ?? (i % 2 === 1 ? C.zebra : undefined),
      });
      if (i > 0)
        doc
          .moveTo(x + PAD, y)
          .lineTo(x + colW - PAD, y)
          .lineWidth(0.4)
          .strokeColor(C.border)
          .stroke();
      y += h;
    });

    colY[c] = y + 16;
  }

  if (model.sections.length === 0) {
    doc
      .font(OBLIQUE)
      .fontSize(11)
      .fillColor(C.muted)
      .text("Nothing is scheduled for this date yet.", left, CONTENT_TOP);
  }
}

export function buildSchedulePdf(model: ScheduleExport): Promise<Buffer> {
  const doc = new PDFDocument({
    size: "letter",
    layout: model.layout === "grid" ? "landscape" : "portrait",
    margins: { top: BAND_H + 18, bottom: FOOTER_H + 10, left: 40, right: 40 },
    bufferPages: true,
    info: {
      Title: `${model.title} — ${model.subtitle}`,
      Author: "CrossBridge Church",
      Subject: "Serve team schedule",
      CreationDate: model.generatedAt,
    },
  });

  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  if (model.layout === "day") renderDay(doc, model);
  else renderGrid(doc, model);

  // The band and footer go on last, once the page count is known.
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    drawBand(doc, model, model.title);
    drawFooter(doc, model, i + 1, range.count);
  }

  doc.end();
  return done;
}
