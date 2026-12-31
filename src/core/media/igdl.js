
import { CommandError } from "../utils/errors.js";

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  "Accept-Language": "en-US,en;q=0.9",
};
const HOSTS = ["instagram.com", "www.instagram.com", "m.instagram.com"];
const PATH = /^\/(?:[\w.]{1,30}\/)?(p|reel|reels|tv)\/([\w-]{1,64})\/?$/;

function parseUrl(value) {
  try {
    const url = new URL(value);
    const match = PATH.exec(url.pathname);
    if (!HOSTS.includes(url.hostname) || !match) return null;
    const kind = match[1] === "reels" ? "reel" : match[1];
    return { source: `https://www.instagram.com/${kind}/${match[2]}/`, code: match[2] };
  } catch {
    return null;
  }
}

export const isSocialUrl = (value) => parseUrl(value) !== null;

async function fetchPage(source) {
  let url = new URL(source);
  for (let hop = 0; hop < 6; hop++) {
    const response = await fetch(url, {
      headers: HEADERS,
      redirect: "manual",
      signal: AbortSignal.timeout(25_000),
    });
    const next = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && next) {
      await response.body?.cancel();
      url = new URL(next, url);
      if (url.protocol !== "https:" || !/(^|\.)instagram\.com$/.test(url.hostname))
        throw new Error("Redirected away from Instagram");
      continue;
    }
    if (!response.ok) throw new Error(`Instagram HTTP ${response.status}`);
    return response.text();
  }
  throw new Error("Too many redirects");
}

function findPost(html, code) {
  const scripts = html.matchAll(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/g);
  for (const [, json] of scripts) {
    if (!json.includes(code)) continue;
    let data;
    try { data = JSON.parse(json); } catch { continue; }

    const waiting = [data];
    while (waiting.length) {
      const item = waiting.pop();
      if (!item || typeof item !== "object") continue;
      if (item.code === code &&
          (item.carousel_media?.length || item.video_versions?.length ||
           item.image_versions2?.candidates?.length))
        return item;
      waiting.push(...Object.values(item).reverse());
    }
  }
  return null;
}

export function parseMedia(html, code) {
  const post = findPost(html, code);
  if (!post) return [];
  const items = post.carousel_media?.length ? post.carousel_media : [post];
  return items
    .map((item) => item.video_versions?.[0]?.url ?? item.image_versions2?.candidates?.[0]?.url)
    .filter(Boolean);
}

export async function getSocialMedia(url) {
  const post = parseUrl(url);
  if (!post) throw new CommandError("Not an Instagram post or reel URL.");

  let links;
  try {
    links = parseMedia(await fetchPage(post.source), post.code);
  } catch (error) {
    throw new CommandError("The download failed. Try again later.", { cause: error });
  }

  if (!links.length) throw new CommandError("No media found. Make sure the post is public.");
  return links;
}
