// npm packages every music block needs (the list in Music Player Ready).
const MUSIC = {
  "discord-player": "^7.2.0",
  "@discord-player/extractor": "^7.2.0",
  mediaplex: "^1.0.0",
  "@snazzah/davey": "^0.2.1",
  "ffmpeg-static": "^5.3.0",
  "discord-player-youtubei": "^3.1.4",
  "simple-ytdl-core": "^1.3.4",
  "bgutils-js": "^4.0.3",
  googlevideo: "^5.2.0",
  undici: "^7.30.5",
  "discord-player-spotify": "^1.1.10",
  "discord-player-soundcloud": "^1.1.2",
  "discord-player-deezer": "^2.6.0",
  "discord-player-applemusic": "^1.0.4",
  "discord-player-tts": "^1.0.10",
};
const SOURCES = { auto: "Find it anywhere", youtube: "YouTube", spotify: "Spotify", soundcloud: "SoundCloud", deezer: "Deezer", appleMusic: "Apple Music" };

function choiceValue(t) {
  const url = String(t.url || "").trim();
  if (url && url.length <= 100) return url;
  if (url) {
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.toLowerCase().replace(/^www\.|^m\./, "");
      if (host === "youtube.com" && parsed.searchParams.get("v")) {
        const short = `https://youtu.be/${parsed.searchParams.get("v")}`;
        if (short.length <= 100) return short;
      }
      const clean = `${parsed.origin}${parsed.pathname}`;
      if (parsed.pathname && parsed.pathname !== "/" && parsed.pathname !== "/watch" && clean.length <= 100) return clean;
    } catch {}
  }
  return `${t.title || ""} ${t.author || ""}`.trim().slice(0, 100);
}

module.exports = {
  id: "discord.search_music",
  kind: "action",
  info: {
    name: "Search Music",
    description: "Searches for songs without playing them: for a pick-a-song menu, or the choices of an Autocomplete (each result's url plays it with Play Music).",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "voice",
    aliases: ["Find song", "Song search", "Music autocomplete"],
    tags: ["music", "audio", "search", "song", "autocomplete", "youtube", "spotify", "soundcloud"],
  },
  look: {
    icon: "zoom-in",
  },
  requires: {
    intents: ["Guilds", "GuildVoiceStates"],
    dependencies: MUSIC,
  },
  fields: {
    query: { type: "text", default: "", label: "Search for", description: "Words or a link." },
    source: { type: "select", pin: false, default: "auto", choices: SOURCES, description: "Where to search." },
    limit: { type: "number", default: 10, min: 1, max: 25, description: "How many results at most (25 fit in a menu or autocomplete)." },
  },
  outputs: {
    results: { type: "list<object>", description: "Each result: title, author, url, duration, thumbnail, source." },
    choices: { type: "list<object>", description: "The results as Autocomplete choices: name (title · duration) and value (url)." },
    first: { type: "object", description: "The best result." },
    count: { type: "number", description: "How many were found." },
  },
  async run({ fields: f, ctx }) {
    const music = ctx?.discord?.music;
    if (!music) throw new Error("The music player isn't ready yet");
    if (!String(f.query || "").trim()) return { results: [], choices: [], first: null, count: 0 };
    const h = ctx?.discord?.helpers;
    const clampInt = h?.clampInt || ((v, min, max, fb) => {
      const n = v === "" || v == null || typeof v === "boolean" ? NaN : Number(v);
      return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fb;
    });
    const query = music.query(f.query);
    const player = await music.get();
    const result = await player.search(query, { searchEngine: music.engine(f.source) });
    const results = result.tracks.slice(0, clampInt(f.limit, 1, 25, 10)).map(music.info);
    return {
      results,
      choices: results.map((t) => ({ name: `${t.title} · ${t.duration}`.slice(0, 100), value: choiceValue(t) })),
      first: results[0] ?? null,
      count: results.length,
    };
  },
};
