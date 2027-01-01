import { join } from "node:path";
import fs from "fs-extra";
import { hasTool, run, withDir } from "./tools.js";

const DPI = [200, 150, 120, 96, 72, 50, 36];

const ghostscript = (input, output, extra) => [
  "-q", "-dNOPAUSE", "-dBATCH", "-dSAFER", "-sDEVICE=pdfwrite",
  "-dCompatibilityLevel=1.6", "-dDetectDuplicateImages=true",
  "-dCompressFonts=true", "-dSubsetFonts=true",
  ...extra, `-sOutputFile=${output}`, input,
];

const downsample = (dpi) => [
  "-dDownsampleColorImages=true", "-dColorImageDownsampleType=/Bicubic", `-dColorImageResolution=${dpi}`,
  "-dDownsampleGrayImages=true", "-dGrayImageDownsampleType=/Bicubic", `-dGrayImageResolution=${dpi}`,
  "-dDownsampleMonoImages=true", "-dMonoImageDownsampleType=/Subsample", `-dMonoImageResolution=${Math.min(dpi * 2, 600)}`,
];

export const canReadPdf = async () => (await hasTool("qpdf")) || (await hasTool("gs"));

export function compressPdf(buffer, best) {
  return withDir(async (dir) => {
    const input = join(dir, "input.pdf");
    let count = 0;
    await fs.writeFile(input, buffer);

    const produce = async (file, args, okCodes = [0]) => {
      const output = join(dir, `out-${++count}.pdf`);
      const finalArgs = args(output);
      try {
        await run(file, finalArgs);
      } catch (error) {
        if (!okCodes.includes(error.code) || !(await fs.pathExists(output))) throw error;
      }
      return fs.readFile(output);
    };

    let lastError;
    const attempt = async (file, args, note, okCodes) => {
      try {
        return best.offer(await produce(file, args, okCodes), { ext: "pdf", note });
      } catch (error) {
        lastError = error;
        return false;
      }
    };

    if (await hasTool("qpdf")) {
      const fits = await attempt(
        "qpdf",
        (out) => ["--object-streams=generate", "--recompress-flate", "--compression-level=9", input, out],
        "Lossless PDF optimization",
        [0, 3],
      );
      if (fits) return;
    }

    if (await hasTool("gs")) {
      const steps = [
        [["-dPDFSETTINGS=/prepress"], "PDF re-optimized, images kept near full quality"],
        ...DPI.map((dpi) => [downsample(dpi), `PDF images downsampled to ${dpi} dpi`]),
      ];
      for (const [extra, note] of steps) {
        if (await attempt("gs", (out) => ghostscript(input, out, extra), note)) return;
      }
    }

    if (!best.fit && !best.smallest && lastError) throw lastError;
  });
}
