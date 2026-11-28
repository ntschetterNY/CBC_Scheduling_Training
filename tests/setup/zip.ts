import { inflateRawSync, inflateSync } from "node:zlib";

/**
 * Minimal reader for the `.xlsx` the export writes, so the tests can assert
 * on real OOXML parts instead of opaque bytes.
 *
 * Goes through the central directory on purpose: the writer streams its
 * entries, so local headers carry zeroed sizes and a trailing data
 * descriptor, and the real sizes only exist in the central directory.
 */
export function readZip(buf: Buffer): Map<string, string> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 22 - 0xffff; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip: no end-of-central-directory record");

  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map<string, string>();

  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) {
      throw new Error(`bad central directory entry at ${p}`);
    }
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString("utf8");

    const lnlen = buf.readUInt16LE(localOffset + 26);
    const lelen = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + lnlen + lelen;
    const raw = buf.subarray(start, start + csize);
    files.set(
      name,
      (method === 8 ? inflateRawSync(raw) : raw).toString("utf8")
    );
    p += 46 + nlen + elen + clen;
  }
  return files;
}

/**
 * pdfkit writes show-text operators as hex-encoded arrays with kerning
 * offsets woven in (`[<536572> -10 <766963652064617465>] TJ`). Collapse each
 * array back into readable text so a test can simply search for a name.
 */
function decodeShowText(stream: string): string {
  return stream.replace(/\[([^\]]*)\]\s*TJ/g, (_match, inner: string) => {
    const text = [...inner.matchAll(/<([0-9a-fA-F]*)>/g)]
      .map((m) => Buffer.from(m[1], "hex").toString("latin1"))
      .join("");
    return `(${text}) Tj`;
  });
}

/**
 * Every FlateDecode stream in a PDF, inflated and with its show-text
 * operators decoded — pdfkit compresses its page content, so this is how the
 * tests read the text that was actually drawn.
 */
export function pdfStreams(buf: Buffer): string {
  const out: string[] = [];
  const open = Buffer.from("stream");
  const close = Buffer.from("endstream");
  let i = 0;
  for (;;) {
    const at = buf.indexOf(open, i);
    if (at < 0) break;
    // "endstream" contains "stream"; skip those or the scan loses a stream.
    if (at >= 3 && buf.subarray(at - 3, at).toString("latin1") === "end") {
      i = at + open.length;
      continue;
    }
    let start = at + open.length;
    if (buf[start] === 0x0d) start++;
    if (buf[start] === 0x0a) start++;
    const end = buf.indexOf(close, start);
    if (end < 0) break;
    try {
      out.push(
        decodeShowText(inflateSync(buf.subarray(start, end)).toString("latin1"))
      );
    } catch {
      // Not a deflate stream (a font program, say) — nothing to read here.
    }
    i = end + close.length;
  }
  return out.join("\n");
}
