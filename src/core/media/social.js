import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import fs from "fs-extra";
import { CommandError } from "../utils/errors.js";

const run = promisify(execFile);
const MAX_BYTES = 100 * 1024 * 1024;

const IG_HOST = /(^|\.)instagram\.com$/;
const FB_HOST = /(^|\.)(facebook\.com|fb\.com|fb\.watch)$/;
const FB_MEDIA_HOST = /(^|\.)(fbcdn\.net|facebook\.com)$/;
const IG_POST = /^\/(?:[\w.]{1,30}\/)?(p|reel|reels|tv)\/([\w-]{1,64})\/?$/;
const IG_SHARE = /^\/share\/(?:(?:p|reel|reels|tv)\/)?[\w-]{1,64}\/?$/;

const IG_HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  "Accept-Language": "en-US,en;q=0.9",
};
const FB_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};
const ENTITIES = { "&amp;": "&", "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">" };

const toUrl = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
};

async function follow(source, host, headers) {
  let url = source;
  for (let hop = 0; hop < 6; hop++) {
    if (url.protocol !== "https:" || !host.test(url.hostname))
      throw new Error(`Redirected away from ${source.hostname}`);
    const response = await fetch(url, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(25_000),
    });
    const next = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && next) {
      await response.body?.cancel();
      url = new URL(next, url);
      continue;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url.hostname}`);
    return response;
  }
  throw new Error("Too many redirects");
}

export const isInstagramUrl = (value) => {
  const url = toUrl(value);
  return !!url && IG_HOST.test(url.hostname) && (IG_POST.test(url.pathname) || IG_SHARE.test(url.pathname));
};

export const isFacebookUrl = (value) => {
  const url = toUrl(value);
  return !!url && FB_HOST.test(url.hostname);
};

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

export function parseInstagram(html, code) {
  const post = findPost(html, code);
  if (!post) return [];
  const items = post.carousel_media?.length ? post.carousel_media : [post];
  return items
    .map((item) => item.video_versions?.[0]?.url ?? item.image_versions2?.candidates?.[0]?.url)
    .filter(Boolean);
}

export async function getInstagramMedia(value) {
  let links = [];
  try {
    let url = toUrl(value);
    if (IG_SHARE.test(url.pathname)) {
      const response = await follow(url, IG_HOST, IG_HEADERS);
      await response.body?.cancel();
      url = new URL(response.url);
    }
    const [, kind, code] = IG_POST.exec(url.pathname) ?? [];
    if (code) {
      const page = `https://www.instagram.com/${kind === "reels" ? "reel" : kind}/${code}/`;
      const response = await follow(new URL(page), IG_HOST, IG_HEADERS);
      links = parseInstagram(await response.text(), code);
    }
  } catch (error) {
    throw new CommandError("The download failed. Try again later.", { cause: error });
  }
  if (!links.length) throw new CommandError("No media found. Make sure the post is public.");
  return links;
}

const decode = (text) => text.replace(/&(amp|quot|#39|lt|gt);/g, (match) => ENTITIES[match]);

export function getMeta(html, property) {
  const name = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    `<meta[^>]+(?:property|name)=["']${name}["'][^>]+content=["']([^"']+)["']`,
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${name}["']`,
  ];
  for (const pattern of patterns) {
    const match = html.match(new RegExp(pattern, "i"));
    if (match) return decode(match[1]);
  }
  return null;
}

export function parseFacebook(html) {
  const link =
    getMeta(html, "og:video:secure_url") ??
    getMeta(html, "og:video:url") ??
    getMeta(html, "og:video");
  const url = link && toUrl(link);
  return url && FB_MEDIA_HOST.test(url.hostname) ? url.href : null;
}

export async function getFacebookMedia(value) {
  let link;
  try {
    const response = await follow(toUrl(value), FB_HOST, FB_HEADERS);
    link = parseFacebook(await response.text());
  } catch (error) {
    throw new CommandError("The download failed. Try again later.", { cause: error });
  }
  if (!link) throw new CommandError("No video found. Make sure the video is public.");
  return [link];
}

const limitSize = () => {
  let size = 0;
  return new Transform({
    transform(chunk, _, done) {
      size += chunk.length;
      done(size > MAX_BYTES ? new CommandError("The file is over 100 MB.") : null, chunk);
    },
  });
};

export async function sendRemoteMedia({ sock, chat, message, link, audio = false }) {
  const path = join(tmpdir(), `social-${randomUUID()}`);
  const sound = `${path}.m4a`;

  try {
    const response = await fetch(link, { signal: AbortSignal.timeout(120_000) });
    const mime = response.headers.get("content-type") ?? "";
    if (!response.ok || mime.startsWith("text/")) {
      throw new Error(`bad media response: HTTP ${response.status} ${mime}`);
    }

    const image = mime.startsWith("image/");
    if (audio && image) {
      await response.body?.cancel();
      return false;
    }

    await pipeline(Readable.fromWeb(response.body), limitSize(), fs.createWriteStream(path));

    if (!audio) {
      await sock.sendMessage(chat, { [image ? "image" : "video"]: { url: path } }, { quoted: message });
      return true;
    }

    try {
      await run(process.env.FFMPEG_PATH ?? "ffmpeg", [
        "-y", "-loglevel", "error", "-i", path, "-vn", "-c:a", "aac", "-b:a", "128k", sound,
      ]);
    } catch (error) {
      if (/matches no streams|does not contain any stream/i.test(error.stderr ?? ""))
        throw new CommandError("This video has no sound.");
      throw error;
    }
    await sock.sendMessage(chat, { audio: { url: sound }, mimetype: "audio/ogg" }, { quoted: message });
    return true;
  } catch (error) {
    if (error instanceof CommandError) throw error;
    throw new CommandError("Failed to download the media.", { cause: error });
  } finally {
    await Promise.all([fs.remove(path), fs.remove(sound)]).catch(() => {});
  }
}
