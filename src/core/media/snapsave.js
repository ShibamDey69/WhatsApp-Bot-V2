import * as cheerio from "cheerio";
import { CommandError } from "../utils/errors.js";

const ORIGIN = "https://snapsave.app";
const HOSTS = ["instagram.com", "facebook.com", "fb.com", "fb.watch"];
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/103.0.0.0 Safari/537.36";

export function isSocialUrl(value) {
  try {
    const { protocol, hostname } = new URL(value);
    return (
      /^https?:$/.test(protocol) &&
      HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`))
    );
  } catch {
    return false;
  }
}

// snapsave answers with obfuscated JavaScript; this unpacks it without eval.
function decode(response) {
  const packed = response.split("decodeURIComponent(escape(r))}(")[1];
  if (!packed) return response;

  const [encoded, , mapping, offset, radix] = packed
    .split("))")[0]
    .split(",")
    .map((item) => item.replace(/"/g, "").trim());
  const base = Number(radix);

  const bytes = encoded
    .split(mapping[base])
    .filter(Boolean)
    .map((chunk) => {
      const digits = [...chunk].map((char) => mapping.indexOf(char)).join("");
      return parseInt(digits, base) - Number(offset);
    });

  return Buffer.from(bytes).toString("utf8");
}

function extractHtml(script) {
  const html = script.split(
    'getElementById("download-section").innerHTML = "',
  )[1];
  if (!html) return script;

  return html
    .split('"; document.getElementById("inputData").remove(); ')[0]
    .replace(/\\(\\)?/g, "");
}

const absolute = (link) => new URL(link, ORIGIN).href;

export function parseMedia(response) {
  const $ = cheerio.load(extractHtml(decode(response)));

  // Table layout: one video in several qualities, best first. Rows that only
  // have a render button have no direct link and are skipped.
  const [best] = $("tbody > tr")
    .map((_, row) => $(row).find("td").eq(2).find("a").attr("href"))
    .get();
  if (best) return [absolute(best)];

  // Card layout: one button per item (carousel posts have several).
  const links = $(".download-items__btn a")
    .map((_, anchor) => $(anchor).attr("href"))
    .get()
    .map(absolute);

  return [...new Set(links)];
}

export async function getSocialMedia(url) {
  let links;

  try {
    const response = await fetch(`${ORIGIN}/action.php?lang=id`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        referer: `${ORIGIN}/id`,
        "user-agent": USER_AGENT,
      },
      body: new URLSearchParams({ url }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`snapsave HTTP ${response.status}`);

    links = parseMedia(await response.text());
  } catch (error) {
    throw new CommandError("The download service failed. Try again later.", {
      cause: error,
    });
  }

  if (!links.length) {
    throw new CommandError("No media found. Make sure the post is public.");
  }

  return links;
}
