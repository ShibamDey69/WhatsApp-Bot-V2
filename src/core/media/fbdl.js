import { CommandError } from "../utils/errors.js";

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};
const PAGE_HOST = /(^|\.)(facebook\.com|fb\.com|fb\.watch)$/;
const MEDIA_HOST = /(^|\.)(fbcdn\.net|facebook\.com)$/;
const ENTITIES = { "&amp;": "&", "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">" };

const decode = (text) => text.replace(/&(amp|quot|#39|lt|gt);/g, (match) => ENTITIES[match]);

function parse(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && PAGE_HOST.test(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

export const isFacebookUrl = (value) => parse(value) !== null;

export function getMeta(html, property) {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`,
  ];
  for (const pattern of patterns) {
    const match = html.match(new RegExp(pattern, "i"));
    if (match) return decode(match[1]);
  }
  return null;
}

export function parseVideo(html) {
  const link =
    getMeta(html, "og:video:secure_url") ??
    getMeta(html, "og:video:url") ??
    getMeta(html, "og:video");
  if (!link) return null;
  try {
    const url = new URL(link);
    return url.protocol === "https:" && MEDIA_HOST.test(url.hostname) ? url.href : null;
  } catch {
    return null;
  }
}

export async function getFacebookVideo(value) {
  const source = parse(value);
  if (!source) throw new CommandError("Invalid Facebook URL.");

  let link;
  try {
    const response = await fetch(source, {
      headers: HEADERS,
      redirect: "follow",
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) throw new Error(`Facebook HTTP ${response.status}`);
    if (!PAGE_HOST.test(new URL(response.url).hostname))
      throw new Error("Redirected away from Facebook");
    link = parseVideo(await response.text());
  } catch (error) {
    throw new CommandError("The download failed. Try again later.", { cause: error });
  }

  if (!link) throw new CommandError("No video found. Make sure the video is public.");
  return link;
}
