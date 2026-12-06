const { addonBuilder, getRouter } = require("stremio-addon-sdk");

const SUBDL_API_KEY = (process.env.SUBDL_API_KEY || "").trim();
const LANGUAGES = (process.env.SUB_LANGUAGES || "eng").trim().toLowerCase();

const manifest = {
  id: "com.sxizor.smartsync.subtitles",
  version: "1.0.0",
  name: "SXIZOR Smart Sync Subtitles",
  description: "Ranks subtitles by exact video hash and release-group match for frame-accurate sync",
  resources: ["subtitles"],
  types: ["movie", "series"],
  idPrefixes: ["tt"],
  catalogs: []
};

const builder = new addonBuilder(manifest);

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

async function fetchOpenSubtitles(type, id, extra) {
  const results = [];
  const params = new URLSearchParams();
  if (extra?.videoHash) params.set("videoHash", extra.videoHash);
  if (extra?.videoSize) params.set("videoSize", String(extra.videoSize));
  if (extra?.filename) params.set("filename", extra.filename);

  const queryStr = params.toString() ? `?${params.toString()}` : "";
  const url = `https://opensubtitles-v3.strem.io/subtitles/${type}/${encodeURIComponent(id)}${queryStr}.json`;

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
        url: sub.url,
        score,
        badge: isHashMatch ? "HASH SYNC" : `${score}% SYNC`,
        release: releaseName || "OpenSubtitles"
      });
    }
  } catch {}

  return results;
}

async function fetchSubDL(type, id, extra) {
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
      const zipUrl = sub.url.startsWith("http") ? sub.url : `https://dl.subdl.com${sub.url}`;

      results.push({
        id: `sxizor-subdl-${i}-${sub.sd_id || i}`,
        lang: lang3,
        url: zipUrl,
        score,
        badge: `${score}% SYNC`,
        release: releaseName || "SubDL"
      });
    }
  } catch {}

  return results;
}

builder.defineSubtitlesHandler(async ({ type, id, extra }) => {
  const [osSubs, subdlSubs] = await Promise.all([
    fetchOpenSubtitles(type, id, extra || {}),
    fetchSubDL(type, id, extra || {})
  ]);

  const combined = [...osSubs, ...subdlSubs].sort((a, b) => b.score - a.score);

  const subtitles = combined.slice(0, 15).map((item, idx) => ({
    id: item.id,
    lang: item.lang,
    url: item.url,
    label: `SXIZOR #${idx + 1} [${item.badge}] ${item.release.slice(0, 42)}`
  }));

  return { subtitles };
});

const addonRouter = getRouter(builder.getInterface());

module.exports = (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  addonRouter(req, res, () => {
    res.statusCode = 404;
    res.end("Not Found");
  });
};
    
