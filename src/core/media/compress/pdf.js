import { pool, shrinkImage, STEPS } from "./archive.js";
import { CommandError } from "../../utils/errors.js";

const SAVE = "garbage=deduplicate,compress=yes,compress-fonts=yes,objstms=yes";
const MIN_IMAGE_BYTES = 20 * 1024;
const MIN_SIDE = 64;

const jpegQuality = (q) => Math.max(30, Math.round(100 - q * 2.7));
const even = (size, scale) => Math.max(2, Math.trunc((size * scale) / 2) * 2);

const rawSize = (object) => {
  const length = object.get("Length");
  return length.isNumber() ? length.asNumber() : object.readRawStream().length;
};

function open(mupdf, buffer) {
  const doc = new mupdf.PDFDocument(buffer);
  if (doc.needsPassword()) throw new CommandError("That PDF is password protected.");
  return doc;
}

function save(doc) {
  const saved = doc.saveToBuffer(SAVE);
  const copy = Buffer.from(saved.asUint8Array());
  saved.destroy();
  doc.destroy();
  return copy;
}

function images(mupdf, doc) {
  const found = [];
  const masks = new Set();

  for (let num = 1; num < doc.countObjects(); num++) {
    const object = doc.newIndirect(num);
    const subtype = object.isStream() ? object.get("Subtype") : null;
    if (!subtype?.isName() || subtype.asName() !== "Image") continue;

    const mask = object.get("SMask");
    if (!mask.isNull()) masks.add(mask.asIndirect());
    found.push({ num, object, keyed: !object.get("Mask").isNull() });
  }

  return found.filter(
    ({ num, object, keyed }) =>
      !keyed &&
      !masks.has(num) &&
      !(object.get("ImageMask").isBoolean() && object.get("ImageMask").asBoolean()) &&
      rawSize(object) >= MIN_IMAGE_BYTES,
  );
}

async function encode(mupdf, image, step) {
  const width = image.getWidth();
  const height = image.getHeight();
  if (image.getBitsPerComponent() === 1 || Math.min(width, height) < MIN_SIDE) return null;

  const source = image.toPixmap();
  let pixmap = source;
  const space = pixmap.getColorSpace();
  const gray = space?.isGray();
  if (pixmap.getAlpha() || (!gray && !space?.isRGB())) {
    pixmap = pixmap.convertToColorSpace(gray ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB, false);
  }

  const size = { width: even(width, step.scale), height: even(height, step.scale) };
  if (step.scale === 1) {
    size.width = width;
    size.height = height;
  }
  const quality = jpegQuality(step.jpg);

  try {
    if (!gray) {
      try {
        const data = await shrinkImage("image.png", pixmap.asPNG(), step, "image.jpg");
        return { data, gray, ...size };
      } catch {}
    }

    const scaled =
      step.scale === 1
        ? pixmap
        : pixmap.warp([[0, 0], [width, 0], [width, height], [0, height]], size.width, size.height);
    const data = scaled.asJPEG(quality);
    if (scaled !== pixmap) scaled.destroy();
    return { data, gray, ...size };
  } finally {
    if (pixmap !== source) pixmap.destroy();
    source.destroy();
  }
}

async function render(mupdf, buffer, step) {
  const doc = open(mupdf, buffer);
  await pool(images(mupdf, doc), async ({ num, object }) => {
    try {
      const image = doc.loadImage(doc.newIndirect(num));
      const result = await encode(mupdf, image, step).finally(() => image.destroy());
      if (!result || result.data.length >= rawSize(object)) return;

      object.writeRawStream(result.data);
      object.put("Filter", doc.newName("DCTDecode"));
      object.put("ColorSpace", doc.newName(result.gray ? "DeviceGray" : "DeviceRGB"));
      object.put("BitsPerComponent", 8);
      object.put("Width", result.width);
      object.put("Height", result.height);
      object.delete("DecodeParms");
      object.delete("Decode");
    } catch {}
  }, 1);
  return save(doc);
}

export async function compressPdf(buffer, best) {
  const mupdf = await import("mupdf");
  const lossless = save(open(mupdf, buffer));
  if (best.offer(lossless, { ext: "pdf", note: "Lossless PDF optimization" })) return;

  for (const step of STEPS) {
    const note =
      step.scale === 1
        ? `PDF images re-encoded at high quality (q${step.jpg})`
        : `PDF images re-encoded (q${step.jpg}) and resized to ${Math.round(step.scale * 100)}%`;
    if (best.offer(await render(mupdf, buffer, step), { ext: "pdf", note })) return;
  }
}
