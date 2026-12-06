const AdmZip = require("adm-zip");

const SUBDL_API_KEY = (process.env.SUBDL_API_KEY || "").trim();
const LANGUAGES = (process.env.SUB_LANGUAGES || "eng").trim().toLowerCase();

const manifest = {
  id: "com.sxizor.smartsync.subtitles",
  version: "1.0.1",
  name: "SXIZOR Smart Sync Subtitles",
  description: "Ranks subtitles by exact video hash and release-group match for frame-accurate sync",
  resources: ["subtitles"],
  types: ["movie", "series"],
  idPrefixes: ["tt"],
  catalogs: []
};

const LANG_MAP = {
  eng: { iso2: "en", label: "English" },
  hin: { iso2: "hi", label: "Hindi" },
  ben: { iso2: "bn", label: "Bengali" },
  jpn: { iso2: "ja", label: "Japanese" },
  kor: { iso2: "ko", label: "Korean" },
  spa: { iso2: "es", label: "Spanish" }
};

function extractReleaseTokens(name) {
  if (!name) return { tokens: new Set(), group: "" };
  const clean = name.replace(/\.[a-z0-9]{2,4}$/i, "");
  const rawTokens = clean
    .toLowerCase()
    .split(/[\s._\-\[\]\(\)]+/)
    .filter((t) => t.length >= 2);

  const tokens = new Set(rawTokens);
  const groupMatch = clean.match(/-([a-zA-Z0-9]+)(?:\[.*\])?$/);
  const group = groupMatch ? groupMatch[1].toLowerCase() : "";

  if (tokens.has("webdl") || (tokens.has("web") && tokens.has("dl"))) tokens.add("web-dl");
  if (tokens.has("h265") || tokens.has("hevc")) tokens.add("x265");
  if (tokens.has("h264") || tokens.has("avc")) tokens.add("x264");

  return { tokens, group };
}

function scoreReleaseMatch(streamFilename, subReleaseName, isHashMatch) {
  if (isHashMatch) return 100;
  if (!streamFilename || !subReleaseName) return 10;

  const stream = extractReleaseTokens(streamFilename);
  const sub = extractReleaseTokens(subReleaseName);

  let score = 20;

  if (stream.group && sub.group && stream.group === sub.group) {
    score += 45;
  }

  const sources = ["web-dl", "webrip", "bluray", "bdrip", "brrip", "hdrip", "hdtv", "cam", "ts"];
  for (const src of sources) {
    if (stream.tokens.has(src) && sub.tokens.has(src)) {
      score += 25;
    } else if (stream.tokens.has(src) && !sub.tokens.has(src)) {
      score -= 10;
    }
  }

  const extras = ["amzn", "nf", "dsnp", "hmax", "atvp", "1080p", "720p", "2160p", "x264", "x265", "10bit", "remux"];
  for (const tag of extras) {
    if (stream.tokens.has(tag) && sub.tokens.has(tag)) {
      score += 5;
    }
  }

  return Math.max(5, Math.min(99, score));
}

async function fetchOpenSubtitles(type, id, extra, baseUrl) {
  const results = [];
  const extraParts = [];
  if (extra?.videoHash) extraParts.push(`videoHash=${encodeURIComponent(extra.videoHash)}`);
  if (extra?.videoSize) extraParts.push(`videoSize=${encodeURIComponent(extra.videoSize)}`);
  if (extra?.filename) extraParts.push(`filename=${encodeURIComponent(extra.filename)}`);

  const extraSegment = extraParts.length ? `/${extraParts.join("&")}` : "";
  const url = `https://opensubtitles-v3.strem.io/subtitles/${type}/${encodeURIComponent(id)}${extraSegment}.json`;

  try {
    const res = await fetch(url);
    if (!res.ok) return results;
    const data = await res.json();
    if (!Array.isArray(data.subtitles)) return results;

    const allowedLangs = new Set(LANGUAGES.split(",").map((l) => l.trim()));

    for (let i = 0; i < data.subtitles.length; i++) {
      const sub = data.subtitles[i];
      if (!sub.url || !sub.lang) continue;
      if (!allowedLangs.has(sub.lang.toLowerCase())) continue;

      const releaseName = sub.release || sub.title || "";
      const isHashMatch = Boolean(extra?.videoHash && i === 0 && sub.id?.includes("hash"));
      const score = scoreReleaseMatch(extra?.filename, releaseName, isHashMatch);

      results.push({
        id: `sxizor-os-${sub.id || i}`,
        lang: sub.lang,
        url: `${baseUrl}/sub.srt?u=${encodeURIComponent(sub.url)}`,
        score,
        badge: isHashMatch ? "HASH SYNC" : `${score}% SYNC`,
        release: releaseName || "OpenSubtitles"
      });
    }
  } catch {}

  return results;
}

async function fetchSubDL(type, id, extra, baseUrl) {
  const results = [];
  if (!SUBDL_API_KEY) return results;

  const [imdbId, season, episode] = id.split(":");
  const allowedLangs = LANGUAGES.split(",")
    .map((l) => LANG_MAP[l.trim()]?.iso2)
    .filter(Boolean)
    .join(",");

  const params = new URLSearchParams({
    api_key: SUBDL_API_KEY,
    imdb_id: imdbId,
    type: type === "series" ? "tv" : "movie",
    languages: allowedLangs || "en",
    subs_per_page: "15"
  });

  if (type === "series" && season && episode) {
    params.set("season_number", season);
    params.set("episode_number", episode);
  }

  try {
    const res = await fetch(`https://api.subdl.com/api/v1/subtitles?${params.toString()}`);
    if (!res.ok) return results;
    const data = await res.json();
    if (!data.status || !Array.isArray(data.subtitles)) return results;

    for (let i = 0; i < data.subtitles.length; i++) {
      const sub = data.subtitles[i];
      if (!sub.url) continue;

      const lang3 =
        Object.keys(LANG_MAP).find((k) => LANG_MAP[k].iso2 === (sub.lang || "").toLowerCase()) ||
        "eng";
      const releaseName = sub.release_name || sub.name || "";
      const score = scoreReleaseMatch(extra?.filename, releaseName, false);
      const rawUrl = sub.url.startsWith("http") ? sub.url : `https://dl.subdl.com${sub.url}`;

      results.push({
        id: `sxizor-subdl-${i}-${sub.sd_id || i}`,
        lang: lang3,
        url: `${baseUrl}/sub.srt?u=${encodeURIComponent(rawUrl)}`,
        score,
        badge: `${score}% SYNC`,
        release: releaseName || "SubDL"
      });
    }
  } catch {}

  return results;
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");

  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const proto = req.headers["x-forwarded-proto"] || "https";
  const baseUrl = `${proto}://${host}`;
  const reqUrl = new URL(req.url, baseUrl);

  if (reqUrl.pathname === "/manifest.json") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.statusCode = 200;
    return res.end(JSON.stringify(manifest));
  }

  if (reqUrl.pathname === "/sub.srt") {
    const targetUrl = reqUrl.searchParams.get("u");
    if (!targetUrl) {
      res.statusCode = 400;
      return res.end("Missing URL");
    }

    try {
      const subRes = await fetch(targetUrl, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; StremioAddon/1.0)" }
      });
      if (!subRes.ok) {
        res.statusCode = 502;
        return res.end("Upstream error");
      }

      const buf = Buffer.from(await subRes.arrayBuffer());
      let subtitleText = "";

      if (buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b) {
        const zip = new AdmZip(buf);
        const entry = zip
          .getEntries()
          .find((e) => !e.isDirectory && /\.(srt|vtt)$/i.test(e.entryName));
        if (!entry) {
          res.statusCode = 404;
          return res.end("No SRT/VTT inside zip");
        }
        subtitleText = entry.getData().toString("utf8");
      } else {
        subtitleText = buf.toString("utf8");
      }

      const cleanText = subtitleText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
      res.setHeader("Content-Type", "application/x-subrip; charset=utf-8");
      res.statusCode = 200;
      return res.end(cleanText);
    } catch {
      res.statusCode = 500;
      return res.end("Subtitle fetch failed");
    }
  }

  if (reqUrl.pathname.startsWith("/subtitles/")) {
    try {
      const cleanPath = reqUrl.pathname.replace(/^\/subtitles\//, "").replace(/\.json$/, "");
      const parts = cleanPath.split("/");
      const type = parts[0];
      const id = decodeURIComponent(parts[1] || "");

      const extra = {};
      if (parts[2]) {
        for (const pair of parts[2].split("&")) {
          const [k, v] = pair.split("=");
          if (k && v) extra[decodeURIComponent(k)] = decodeURIComponent(v);
        }
      }
      for (const [k, v] of reqUrl.searchParams.entries()) {
        extra[k] = v;
      }

      const [osSubs, subdlSubs] = await Promise.all([
        fetchOpenSubtitles(type, id, extra, baseUrl),
        fetchSubDL(type, id, extra, baseUrl)
      ]);

      const combined = [...osSubs, ...subdlSubs].sort((a, b) => b.score - a.score);
      const subtitles = combined.slice(0, 15).map((item, idx) => ({
        id: item.id,
        lang: item.lang,
        url: item.url,
        label: `SXIZOR #${idx + 1} [${item.badge}] ${item.release.slice(0, 42)}`
      }));

      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.statusCode = 200;
      return res.end(JSON.stringify({ subtitles }));
    } catch {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.statusCode = 200;
      return res.end(JSON.stringify({ subtitles: [] }));
    }
  }

  res.statusCode = 404;
  res.end("Not Found");
};
