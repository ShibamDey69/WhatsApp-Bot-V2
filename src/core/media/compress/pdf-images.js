import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from "pdf-lib";
import { pool, shrinkImage, STEPS } from "./archive.js";

const MIN_IMAGE_BYTES = 20 * 1024;
const name = PDFName.of;

function jpegImages(doc) {
  const found = [];
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream) || object.contents.length < MIN_IMAGE_BYTES) continue;
    const { dict } = object;
    if (
      dict.get(name("Subtype")) === name("Image") &&
      dict.get(name("Filter")) === name("DCTDecode") &&
      dict.get(name("ColorSpace")) === name("DeviceRGB") &&
      !dict.has(name("Decode"))
    ) {
      found.push({ ref, object });
    }
  }
  return found;
}

export async function recompressPdfImages(buffer, best) {
  const base = await PDFDocument.load(buffer, { updateMetadata: false });
  const total = jpegImages(base).length;

  const render = async (step) => {
    const doc = await PDFDocument.load(buffer, { updateMetadata: false });
    await pool(jpegImages(doc), async ({ ref, object }) => {
      const data = await shrinkImage("image.jpg", new Uint8Array(object.contents), step);
      if (data.length >= object.contents.length) return;

      const dict = object.dict.clone(doc.context);
      if (step.scale !== 1) {
        for (const key of ["Width", "Height"]) {
          const size = dict.get(name(key)).asNumber();
          dict.set(name(key), PDFNumber.of(Math.trunc((size * step.scale) / 2) * 2));
        }
      }
      doc.context.assign(ref, PDFRawStream.of(dict, data));
    });
    return Buffer.from(await doc.save({ useObjectStreams: true }));
  };

  if (!total) return;
  for (const step of STEPS) {
    const text = step.scale === 1
      ? `PDF images re-encoded at high quality (q${step.jpg})`
      : `PDF images re-encoded (q${step.jpg}) and resized to ${Math.round(step.scale * 100)}%`;
    if (best.offer(await render(step), { ext: "pdf", note: text })) return;
  }
}
