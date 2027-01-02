import { deflateSync, inflateSync } from "node:zlib";
import { bestLevel } from "./best.js";
import { pool, shrinkImage, STEPS } from "./archive.js";

const MIN_IMAGE_BYTES = 20 * 1024;
const NEWLINE = Buffer.from("\n");

const latin1 = (buffer, start, end) => buffer.toString("latin1", start, end);
const number = (text, key) => {
  const match = new RegExp(`/${key}\\s+(\\d+)(?!\\s+\\d+\\s+R)`).exec(text);
  return match ? Number(match[1]) : null;
};

function findEnd(buffer, from, length) {
  if (length !== null) {
    const end = from + length;
    if (latin1(buffer, end, end + 12).replace(/^\s+/, "").startsWith("endstream")) return end;
  }
  let end = buffer.indexOf("endstream", from);
  if (end === -1) return -1;
  if (buffer[end - 1] === 0x0a) end -= buffer[end - 2] === 0x0d ? 2 : 1;
  else if (buffer[end - 1] === 0x0d) end -= 1;
  return end;
}

function scan(buffer) {
  const defs = new Map();
  let at = 0;

  while ((at = buffer.indexOf("obj", at)) !== -1) {
    const word = at;
    at += 3;
    if (word >= 3 && latin1(buffer, word - 3, word) === "end") continue;

    const head = /(\d+)\s+(\d+)\s*$/.exec(latin1(buffer, Math.max(0, word - 24), word));
    if (!head) continue;

    const body = word + 3;
    const endobj = buffer.indexOf("endobj", body);
    if (endobj === -1) break;
    const keyword = buffer.indexOf("stream", body);
    const isStream = keyword !== -1 && keyword < endobj;
    const def = { num: Number(head[1]), gen: Number(head[2]), start: word - head[0].length, pos: word };

    if (isStream) {
      def.dict = latin1(buffer, body, keyword);
      let from = keyword + 6;
      if (buffer[from] === 0x0d) from += buffer[from + 1] === 0x0a ? 2 : 1;
      else if (buffer[from] === 0x0a) from += 1;
      const end = findEnd(buffer, from, number(def.dict, "Length"));
      if (end === -1) break;
      def.data = [from, end];
      const close = buffer.indexOf("endobj", end);
      if (close === -1) break;
      def.end = close + 6;
    } else {
      def.end = endobj + 6;
    }
    defs.set(def.num, def);
    at = def.end;
  }
  return defs;
}

function trailerOf(buffer, defs) {
  const sections = [];
  for (let at = buffer.indexOf("trailer"); at !== -1; at = buffer.indexOf("trailer", at + 7)) {
    const end = buffer.indexOf(">>", at);
    const stop = buffer.indexOf("startxref", at);
    sections.push({ pos: at, text: latin1(buffer, at, stop === -1 ? end : Math.max(end, stop)) });
  }
  for (const def of defs.values()) {
    if (def.dict && /\/Type\s*\/XRef/.test(def.dict)) sections.push({ pos: def.pos, text: def.dict });
  }
  if (sections.some(({ text }) => /\/Encrypt/.test(text))) throw new Error("encrypted PDF");

  const main = sections.filter(({ text }) => /\/Root\s+\d+/.test(text)).sort((a, b) => b.pos - a.pos)[0];
  if (!main) throw new Error("no catalog found");
  const { text } = main;
  return {
    root: /\/Root\s+(\d+\s+\d+\s+R)/.exec(text)[1],
    info: /\/Info\s+(\d+\s+\d+\s+R)/.exec(text)?.[1],
    id: /\/ID\s*\[[^\]]*\]/.exec(text)?.[0],
  };
}

function objectStreams(buffer, defs) {
  const inside = new Map();
  for (const def of defs.values()) {
    if (!def.data || !/\/Type\s*\/ObjStm/.test(def.dict)) continue;
    if (/\/DecodeParms/.test(def.dict) || !/\/FlateDecode/.test(def.dict)) throw new Error("unsupported object stream");
    const count = number(def.dict, "N");
    const words = latin1(inflateSync(buffer.subarray(...def.data)), 0, count * 24 + 64)
      .trim().split(/\s+/).slice(0, count * 2);
    for (let index = 0; index < count; index++) {
      const num = Number(words[index * 2]);
      if (!Number.isInteger(num)) throw new Error("bad object stream");
      const known = inside.get(num);
      if (!known || known.pos < def.pos) inside.set(num, { stm: def.num, index, pos: def.pos });
    }
  }
  return inside;
}

export function parsePdf(buffer) {
  const defs = scan(buffer);
  if (!defs.size) throw new Error("no objects found");
  const trailer = trailerOf(buffer, defs);
  const inside = objectStreams(buffer, defs);

  const direct = [...defs.values()].filter(
    (def) => !(def.dict && (/\/Type\s*\/XRef/.test(def.dict) || /\/Linearized/.test(def.dict))),
  );
  const top = new Map(direct.map((def) => [def.num, def]));
  const compressed = new Map();
  for (const [num, entry] of inside) {
    const def = top.get(num);
    if (!def || def.pos < entry.pos) {
      top.delete(num);
      compressed.set(num, entry);
    }
  }

  const used = new Set([...compressed.values()].map((entry) => entry.stm));
  const kept = [...top.values()]
    .filter((def) => !(def.dict && /\/Type\s*\/ObjStm/.test(def.dict) && !used.has(def.num)))
    .sort((a, b) => a.start - b.start);

  return { kept, compressed, trailer };
}

function xref(entries, offset, trailer, useStream) {
  const max = Math.max(...entries.keys());
  const extra = `/Root ${trailer.root}${trailer.info ? ` /Info ${trailer.info}` : ""}${trailer.id ? ` ${trailer.id}` : ""}`;

  if (!useStream) {
    const lines = ["xref", `0 ${max + 1}`];
    for (let num = 0; num <= max; num++) {
      const entry = entries.get(num);
      lines.push(
        entry
          ? `${String(entry[1]).padStart(10, "0")} ${String(entry[2]).padStart(5, "0")} n `
          : `0000000000 ${num === 0 ? "65535" : "00000"} f `,
      );
    }
    return Buffer.from(`${lines.join("\n")}\ntrailer\n<< /Size ${max + 1} ${extra} >>\nstartxref\n${offset}\n%%EOF\n`, "latin1");
  }

  const num = max + 1;
  const table = Buffer.alloc((num + 1) * 7);
  for (let index = 0; index <= num; index++) {
    const entry = index === num ? [1, offset, 0] : entries.get(index);
    if (!entry) continue;
    table[index * 7] = entry[0];
    table.writeUInt32BE(entry[1], index * 7 + 1);
    table.writeUInt16BE(entry[2], index * 7 + 5);
  }
  const body = deflateSync(table, { level: 9 });
  const head = `${num} 0 obj\n<< /Type /XRef /Size ${num + 1} /W [1 4 2] ${extra} /Filter /FlateDecode /Length ${body.length} >>\nstream\n`;
  return Buffer.concat([
    Buffer.from(head, "latin1"), body,
    Buffer.from(`\nendstream\nendobj\nstartxref\n${offset}\n%%EOF\n`, "latin1"),
  ]);
}

export function build(buffer, model, replacements = new Map()) {
  const first = model.kept[0]?.start ?? 0;
  const header = buffer.subarray(0, first).toString("latin1").startsWith("%PDF")
    ? buffer.subarray(0, first)
    : Buffer.from("%PDF-1.7\n%\xff\xff\xff\xff\n", "latin1");
  const parts = [header];
  let offset = header.length;
  const entries = new Map();

  for (const def of model.kept) {
    const bytes = replacements.get(def.num) ?? buffer.subarray(def.start, def.end);
    entries.set(def.num, [1, offset, def.gen]);
    parts.push(bytes, NEWLINE);
    offset += bytes.length + 1;
  }
  for (const [num, entry] of model.compressed) entries.set(num, [2, entry.stm, entry.index]);

  parts.push(xref(entries, offset, model.trailer, model.compressed.size > 0));
  return Buffer.concat(parts);
}

function jpegInfo(data) {
  if (data[0] !== 0xff || data[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 < data.length) {
    if (data[at] !== 0xff) { at++; continue; }
    const marker = data[at + 1];
    if (marker === 0xff) { at++; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return {
        precision: data[at + 4],
        height: data.readUInt16BE(at + 5),
        width: data.readUInt16BE(at + 7),
        components: data[at + 9],
      };
    }
    at += 2 + data.readUInt16BE(at + 2);
  }
  return null;
}

function singleFilter(dict) {
  const match = /\/Filter\s*(?:\[([^\]]*)\]|(\/\w+))/.exec(dict);
  return (match?.[1] ?? match?.[2] ?? "").trim() === "/DCTDecode";
}

function jpegImages(buffer, model) {
  const found = [];
  for (const def of model.kept) {
    const { dict, data } = def;
    if (
      !data || data[1] - data[0] < MIN_IMAGE_BYTES ||
      !/\/Subtype\s*\/Image\b/.test(dict) || !singleFilter(dict) ||
      /\/Decode\b|\/ColorTransform|\/Mask\b|\/ImageMask\s+true/.test(dict)
    ) continue;

    const bits = number(dict, "BitsPerComponent");
    const info = jpegInfo(buffer.subarray(data[0], Math.min(data[1], data[0] + 65536)));
    if ((bits && bits !== 8) || !info || info.components !== 3 || info.precision !== 8) continue;
    found.push(def);
  }
  return found;
}

function imageObject(def, data, info) {
  let dict = def.dict.trim();
  dict = dict
    .replace(/\/Width\s+\d+/, `/Width ${info.width}`)
    .replace(/\/Height\s+\d+/, `/Height ${info.height}`);
  dict = /\/Length\s+\d+(?:\s+\d+\s+R)?/.test(dict)
    ? dict.replace(/\/Length\s+\d+(?:\s+\d+\s+R)?/, `/Length ${data.length}`)
    : dict.replace(/>>\s*$/, `/Length ${data.length} >>`);
  return Buffer.concat([
    Buffer.from(`${def.num} ${def.gen} obj\n${dict}\nstream\n`, "latin1"),
    data,
    Buffer.from("\nendstream\nendobj", "latin1"),
  ]);
}

const cleanedSize = (buffer, model) =>
  model.kept.reduce((total, def) => total + def.end - def.start + 1, 0) +
  model.kept[0]?.start + (model.kept.length + model.compressed.size) * 20;

export async function compressPdfJpegs(buffer, best) {
  const model = parsePdf(buffer);
  const note = "PDF structure cleaned up, nothing lost";
  if (cleanedSize(buffer, model) <= best.target && best.offer(build(buffer, model), { ext: "pdf", note })) return;

  const images = jpegImages(buffer, model);
  if (!images.length) {
    best.offer(build(buffer, model), { ext: "pdf", note });
    return;
  }

  const attempt = async (step) => {
    const replacements = new Map();
    await pool(images, async (def) => {
      const original = buffer.subarray(def.data[0], def.data[1]);
      const shrunk = await shrinkImage("image.jpg", original, step);
      if (shrunk === original) return;
      const data = Buffer.from(shrunk.buffer, shrunk.byteOffset, shrunk.byteLength);
      const info = jpegInfo(data);
      if (info?.components === 3) replacements.set(def.num, imageObject(def, data, info));
    }, 2);

    const note =
      step.scale === 1
        ? `PDF photos re-encoded at high quality (q${step.jpg})`
        : `PDF photos re-encoded (q${step.jpg}) and resized to ${Math.round(step.scale * 100)}%`;
    return [build(buffer, model, replacements), { ext: "pdf", note }];
  };

  await bestLevel(STEPS, attempt, best);
}
