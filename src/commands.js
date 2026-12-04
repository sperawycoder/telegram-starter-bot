import { readFile, writeFile, rename, mkdir, copyFile } from "node:fs/promises"
import path from "node:path"
import { randomBytes } from "node:crypto"

const BOT_USERNAME = "stark7282_bot"
const MOVIE_CHANNEL_ID = "-1005845095796"
const DATA_FILE = "/data/movies_new.json"
const ADMIN_USER_ID = "5430177220"
const pendingCatalogDeletions = new Map()
const SEED_FILE = new URL("./movies.json", import.meta.url)
const DELETE_AFTER_MS = 5 * 60 * 1000
const DELETE_INTERVAL_MS = 15 * 1000
const MAX_MOVIE_RESULTS = 5
const MAX_SEASONS_PER_GROUP = 5
const FOOTER = "⚠️ NOTE - Aagar apki Requested Movie or Series Group mein nahi hai to Contact - @smit_7282"
const NOT_FOUND = "Sorry ! i can't found\n🔎 Please double-check the spelling or try another keyword.\n" + FOOTER
const LANGUAGE_PATTERN = String.raw`Hindi|Hin|English|Tamil|Telugu|Malayalam|Kannada|Bengali|Marathi|Gujarati|Punjabi|Korean|Japanese|Spanish|French`
const EXTENSION_RE = /\.(mkv|mp4|avi|mov|wmv|webm|m4v)$/i

let store
let loading
let saveQueue = Promise.resolve()
let deletionWorkerRunning = false
let deletionTimerStarted = false

function normalize(value = "") {
  return String(value)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ")
}

function stripLeadingArticle(value) {
  return String(value).replace(/^(?:the|a|an)\s+/i, "").trim()
}

function slugify(value) {
  return normalize(value).replace(/\s+/g, "-").slice(0, 42) || "item"
}

function uniqueId(prefix = "g") {
  return `${prefix}-${randomBytes(6).toString("hex")}`
}

function cleanSource(source) {
  const lines = String(source || "")
    .replace(/[\u200B-\u200D\uFE0F]/gu, "")
    .split(/\r?\n/)
    .map((line) => line.trim().replace(EXTENSION_RE, ""))
    .filter(Boolean)
    .filter((line) => !/^@\w+/i.test(line))
    .filter((line) => !/^https?:\/\//i.test(line))
    .filter((line) => !/^[\W_]+$/u.test(line))
    .slice(0, 3)

  return lines.join(" ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/@[\w.]+/g, " ")
    .replace(/[🎬🎞️]/gu, " ")
    .replace(/^\s*(?:Title|File\s*Name)\s*:\s*/i, "")
    // Remove uploader/channel tags only at the beginning of a filename.
    .replace(/^\s*@[^\s_]+[._-]*/i, " ")
    .replace(/^\s*\[(?:TIF|NF|ORG|HDHUB|HDHUB4U|MKVCINEMAS)[^\]]*\]\s*/i, " ")
    .replace(/^\s*(?:TIF|HDHUB4U|HDHUB|MKVCINEMAS)(?=\s|[._-]|$)[\s._-]*/i, " ")
    .replace(/_/g, " ")
    .replace(/\b(?:ABHDMovies|SkymoviesHD|CineVood|Filmyzilla|Vegamovies|Bolly4u)\b/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s:|,-]+/, "")
    .trim()
}

function parseDetails(source) {
  const text = String(source || "")
  const details = {}
  const resolution = text.match(/\b(2160p|1080p|720p|480p|360p|4k|uhd)\b/i)
  const quality = text.match(/\b(WEB[\s._-]?DL|WEB[\s._-]?RIP|BLU[\s._-]?RAY|BR[\s._-]?RIP|HDRIP|DVDRIP|HDTV|CAM|PRE[\s._-]?DVD)\b/i)
  const audio = text.match(/\b(DDP?|EAC3|AC3|AAC|DTS(?:[\s._-]?HD)?|ATMOS|TRUEHD|MP3)(?:[\s._-]*(2\.0|5\.1|7\.1))?\b/i)
  const codecs = [...text.matchAll(/\b(X264|X265|H\.?264|H\.?265|HEVC|AVC|AV1)\b/ig)]
  const languages = [...text.matchAll(new RegExp(`\\b(${LANGUAGE_PATTERN})\\b`, "ig"))]
  const year = text.match(/\b(19\d{2}|20\d{2})\b/)

  if (resolution) {
    const value = resolution[1].toLowerCase()
    details.resolution = value === "4k" ? "4K" : value === "uhd" ? "UHD" : value
  }
  if (quality) {
    const q = quality[1].replace(/[\s._]+/g, "-").toUpperCase()
    const names = { "WEB-DL": "WEB-DL", WEBDL: "WEB-DL", "WEB-RIP": "WEBRip", WEBRIP: "WEBRip", "BLU-RAY": "BluRay", BLURAY: "BluRay", "BR-RIP": "BRRip", BRRIP: "BRRip", HDRIP: "HDRip", DVDRIP: "DVDRip", HDTV: "HDTV", CAM: "CAM", "PRE-DVD": "PreDVD", PREDVD: "PreDVD" }
    details.quality = names[q] || q
  }
  if (audio) {
    const name = audio[1].toUpperCase().replace(/[._-]/g, "")
    details.audio = name + (audio[2] ? ` ${audio[2]}` : "")
  }
  if (codecs.length) {
    details.codec = [...new Set(codecs.map((m) => {
      const v = m[1].toUpperCase().replace(/\./g, "")
      if (v === "X265") return "x265"
      if (v === "X264") return "x264"
      if (v === "H264") return "H.264"
      if (v === "H265") return "H.265"
      return v
    }))].join(" / ")
  }
  if (languages.length) {
    details.language = [...new Set(languages.map((m) => m[1][0].toUpperCase() + m[1].slice(1).toLowerCase()))].join(" / ")
  }
  if (year) details.year = year[1]
  return details
}

function parseSeasonEpisode(name) {
  const text = String(name || "").replace(/_/g, " ")
  const patterns = [
    /\bS(\d{1,2})(?:\s+(?:(?:19|20)\d{2}|COMBINED|COMPLETE|FULL|PACK|ALL))*\s*[\[({]?\s*E(?:P|PISODE)?\s*[\[({]?\s*(\d{1,3})(?:\s*(?:-|to|t)\s*(?:E(?:P|PISODE)?\s*)?(\d{1,3})[\])}]?)?\b/i,
    /\bS(\d{1,2})\s*Ep\s*(\d{1,3})(?:\s*(?:-|to)\s*(?:Ep\s*)?(\d{1,3}))?\b/i,
    /\bSeason\s*(\d{1,2})(?:\s+(?:(?:19|20)\d{2}|COMBINED|COMPLETE|FULL|PACK|ALL))*\s*[\[({]?\s*(?:Episode|Ep|E)\s*[\[({]?\s*(\d{1,3})(?:\s*(?:-|to|t)\s*(?:(?:Episode|Ep|E)\s*)?(\d{1,3})[\])}]?)?\b/i,
    /\b(\d{1,2})x(\d{1,3})(?:\s*(?:-|to)\s*(\d{1,3}))?\b/i,
  ]
  for (const regex of patterns) {
    const match = regex.exec(text)
    if (match) return { season: Number(match[1]), episodeStart: Number(match[2]), episodeEnd: match[3] ? Number(match[3]) : Number(match[2]), episodePrefix: "E", index: match.index, length: match[0].length, raw: match[0] }
  }
  const partPatterns = [
    /\bS(\d{1,2})\s*P(\d{1,3})(?:\s*(?:-|to)\s*(?:P)?(\d{1,3}))?\b/i,
    /\bS(\d{1,2})\s*Part\s*(\d{1,3})(?:\s*(?:-|to)\s*(?:Part\s*)?(\d{1,3}))?\b/i,
    /\bSeason\s*(\d{1,2})\s*Part\s*(\d{1,3})(?:\s*(?:-|to)\s*(?:Part\s*)?(\d{1,3}))?\b/i,
  ]
  for (const regex of partPatterns) {
    const match = regex.exec(text)
    if (match) return { season: Number(match[1]), episodeStart: Number(match[2]), episodeEnd: match[3] ? Number(match[3]) : Number(match[2]), episodePrefix: "P", index: match.index, length: match[0].length, raw: match[0] }
  }
  const seasonOnly = /\b(?:S(\d{1,2})|Season\s*(\d{1,2}))(?:\s*(?:Complete|Full|Pack|All\s*Episodes))?\b/i.exec(text)
  if (seasonOnly) return { season: Number(seasonOnly[1] || seasonOnly[2]), episodeStart: null, episodeEnd: null, index: seasonOnly.index, length: seasonOnly[0].length, raw: seasonOnly[0] }
  return null
}

function extractTitle(source) {
  const name = cleanSource(source)
  if (!name) return null
  const details = parseDetails(name)
  const seasonInfo = parseSeasonEpisode(name)

  if (seasonInfo) {
    const cleanSeriesTitle = (value) => value
      .replace(/\b(?:19\d{2}|20\d{2})\b/g, " ")
      .replace(/[()\[\]{}]+/g, " ")
      .replace(/[\s._-]+$/g, "")
      .replace(/[._-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()

    let seriesName = cleanSeriesTitle(name.slice(0, seasonInfo.index))

    // Some uploaders put the season marker before the series name, e.g. S02_E01-E08_Panchayat.
    if (!seriesName) {
      const suffix = name.slice(seasonInfo.index + seasonInfo.length)
        .replace(/^[\s\[\]{}()._-]+/, "")
      const suffixDetails = parseDetails(suffix)
      const suffixMarkers = [
        /\b(?:2160p|1080p|720p|480p|360p|4k|uhd)\b/i,
        /\b(?:WEB[\s._-]?DL|WEB[\s._-]?RIP|BLU[\s._-]?RAY|BR[\s._-]?RIP|HDRIP|DVDRIP|HDTV|CAM|PRE[\s._-]?DVD)\b/i,
        new RegExp(`\\b(?:${LANGUAGE_PATTERN})\\b`, "i"),
      ]
      const markerPositions = suffixMarkers.map((re) => re.exec(suffix)?.index).filter((v) => v !== undefined)
      const suffixTitle = markerPositions.length ? suffix.slice(0, Math.min(...markerPositions)) : suffix
      seriesName = cleanSeriesTitle(suffixTitle)
      // Avoid retaining a year that appears after the season marker.
      if (suffixDetails.year) seriesName = cleanSeriesTitle(seriesName.replace(suffixDetails.year, " "))
    }

    if (seriesName) {
      return {
        kind: "series",
        title: seriesName,
        season: seasonInfo.season,
        episodeStart: seasonInfo.episodeStart,
        episodeEnd: seasonInfo.episodeEnd,
        episode: seasonInfo.episodeStart == null ? null : `S${String(seasonInfo.season).padStart(2, "0")}${seasonInfo.episodePrefix || "E"}${String(seasonInfo.episodeStart).padStart(2, "0")}${seasonInfo.episodeEnd !== seasonInfo.episodeStart ? `-${seasonInfo.episodePrefix || "E"}${String(seasonInfo.episodeEnd).padStart(2, "0")}` : ""}`,
        details,
      }
    }
    // A recognized season marker without a recoverable series title is not a movie.
    // Let channel_post use the caption as the title fallback instead.
    return null
  }

  const markerPatterns = [
    /\b(?:2160p|1080p|720p|480p|360p|4k|uhd)\b/i,
    /\b(?:WEB[\s._-]?DL|WEB[\s._-]?RIP|BLU[\s._-]?RAY|BR[\s._-]?RIP|HDRIP|DVDRIP|HDTV|CAM|PRE[\s._-]?DVD)\b/i,
    /\b(?:DDP?|EAC3|AC3|AAC|DTS(?:[\s._-]?HD)?|ATMOS|TRUEHD|MP3)\b/i,
    /\b(?:X264|X265|H\.?264|H\.?265|HEVC|AVC|AV1)\b/i,
    new RegExp(`\\b(?:${LANGUAGE_PATTERN})\\b`, "i"),
    /\b(?:ESubs?|ORG|NF|AMZN|DSNP|HDR|DV|UNCUT|PROPER|REPACK)\b/i,
  ]
  const positions = markerPatterns.map((re) => re.exec(name)?.index).filter((v) => v !== undefined)
  const metadataBoundary = positions.length ? Math.min(...positions) : name.length
  const titleAndYear = name.slice(0, metadataBoundary).trim()
  // Only treat a year at the end of the title portion as the release year.
  // Earlier years remain part of titles such as "23rd March 1931: Shaheed".
  const releaseYearMatch = /\s*\(?((?:19|20)\d{2})\)?\s*$/.exec(titleAndYear)
  let titlePart = releaseYearMatch
    ? titleAndYear.slice(0, releaseYearMatch.index)
    : titleAndYear
  titlePart = titlePart.replace(/[\s._-]+$/g, "").replace(/[\[\]{}()]+/g, " ").replace(/[._-]+/g, " ").replace(/\s+/g, " ").trim()
  if (!titlePart) return null
  if (releaseYearMatch) details.year = releaseYearMatch[1]
  else delete details.year
  return { kind: "movie", title: releaseYearMatch ? `${titlePart} (${releaseYearMatch[1]})` : titlePart, season: null, episodeStart: null, episodeEnd: null, episode: null, details }
}

function makeCaption(item, file) {
  const details = file.details || {}
  const episodeLabel = file.episode || (file.season != null ? `S${String(file.season).padStart(2, "0")}` : null)
  const title = episodeLabel && !String(item.title).includes(episodeLabel) ? `${item.title} ${episodeLabel}` : item.title
  const fields = [title]
  for (const key of ["resolution", "quality", "audio", "codec", "language"]) if (details[key]) fields.push(details[key])
  const heading = fields.join(" | ")
  const footer = "\n\nNOTE - If You have Audio Problem in Movie Than Use VLC MEDIA PLAYER\n\n👇Must join Group 👇\nhttps://t.me/Sperawy\n\n⚠️ This file will be automatically deleted after 5 minutes."
  const maxHeading = Math.max(0, 1024 - footer.length)
  return heading.slice(0, maxHeading) + footer
}

function ensureStoreShape(value) {
  if (Array.isArray(value)) return { version: 2, movies: value, series: [], groups: [], legacyLinks: {}, pendingDeletions: [] }
  const source = value && typeof value === "object" ? value : {}
  return {
    version: 2,
    movies: Array.isArray(source.movies) ? source.movies : [],
    series: Array.isArray(source.series) ? source.series : [],
    groups: Array.isArray(source.groups) ? source.groups : [],
    legacyLinks: source.legacyLinks && typeof source.legacyLinks === "object" ? source.legacyLinks : {},
    pendingDeletions: Array.isArray(source.pendingDeletions) ? source.pendingDeletions : [],
  }
}

async function saveStore() {
  const operation = async () => {
    await mkdir(path.dirname(DATA_FILE), { recursive: true })
    const snapshot = JSON.stringify(store, null, 2)
    const tempFile = `${DATA_FILE}.tmp`
    await writeFile(tempFile, snapshot, "utf8")
    await rename(tempFile, DATA_FILE)
  }
  saveQueue = saveQueue.catch((error) => {
    console.error("[bot] Previous database save failed:", error.message)
  }).then(operation)
  return saveQueue
}

function sameFile(a, b) {
  if (a.file_unique_id && b.file_unique_id && a.file_unique_id === b.file_unique_id) return true
  return Boolean(a.file_id && b.file_id && a.file_id === b.file_id)
}

function mergeFile(files, file) {
  const existing = files.find((saved) => sameFile(saved, file))
  if (existing) {
    existing.details = { ...(existing.details || {}), ...(file.details || {}) }
    for (const key of ["season", "episodeStart", "episodeEnd", "episode"]) if (file[key] != null) existing[key] = file[key]
    if (file.file_unique_id) existing.file_unique_id = file.file_unique_id
    return false
  }
  files.push(file)
  return true
}

function findMovie(title) {
  const key = normalize(title)
  return store.movies.find((m) => normalize(m.title) === key)
}

function addMovieFile(title, file) {
  let movie = findMovie(title)
  if (!movie) {
    const base = slugify(title)
    let id = base
    let suffix = 2
    while (store.movies.some((m) => m.id === id)) id = `${base}-${suffix++}`
    movie = { id, title, files: [] }
    store.movies.push(movie)
  }
  return mergeFile(movie.files, file)
}

function findSeries(title) {
  const key = normalize(title)
  return store.series.find((s) => normalize(s.title) === key)
}

function addSeriesFile(title, file) {
  let series = findSeries(title)
  if (!series) {
    series = { id: `s-${slugify(title)}-${randomBytes(3).toString("hex")}`, title, seasons: [] }
    store.series.push(series)
  }
  let season = series.seasons.find((s) => s.number === file.season)
  if (!season) {
    season = { number: file.season, files: [] }
    series.seasons.push(season)
    series.seasons.sort((a, b) => a.number - b.number)
  }
  return mergeFile(season.files, file)
}

function migrateLegacyMovies() {
  const oldMovies = store.movies
  store.movies = []
  store.legacyLinks = { ...store.legacyLinks }

  for (const old of oldMovies) {
    if (!old || !old.title) continue
    const parsedTitle = extractTitle(old.title)
    const files = Array.isArray(old.files) ? old.files : old.file_id ? [old] : []
    let canonicalMovie = null
    let migratedSeriesRecord = null

    for (const oldFile of files) {
      const fileName = oldFile.file_name || oldFile.filename
      const parsed = fileName ? extractTitle(fileName) : null
      const inferred = parsed?.kind === "series" ? parsed : parsedTitle
      const file = {
        ...oldFile,
        details: { ...(inferred?.details || {}), ...(oldFile.details || {}) },
        episode: oldFile.episode || inferred?.episode || null,
        season: oldFile.season ?? inferred?.season ?? null,
        episodeStart: oldFile.episodeStart ?? inferred?.episodeStart ?? null,
        episodeEnd: oldFile.episodeEnd ?? inferred?.episodeEnd ?? null,
      }

      if (inferred?.kind === "series" || file.season != null) {
        const seriesTitle = parsedTitle?.title || inferred?.title
        if (!seriesTitle) continue
        addSeriesFile(seriesTitle, file)
        migratedSeriesRecord = findSeries(seriesTitle)
      } else {
        const movieTitle = parsedTitle?.title || old.title
        const existedBefore = Boolean(findMovie(movieTitle))
        addMovieFile(movieTitle, file)
        canonicalMovie = findMovie(movieTitle)
        if (old.id && canonicalMovie && !existedBefore) {
          const conflicting = store.movies.find((other) => other !== canonicalMovie && other.id === old.id)
          if (!conflicting && !store.groups.some((g) => g.id === old.id)) canonicalMovie.id = old.id
        }
      }
    }

    // Preserve every previous movie_<id> deep link when duplicate records merge.
    if (old.id && canonicalMovie) {
      store.legacyLinks[old.id] = { type: "movie", id: canonicalMovie.id }
    } else if (old.id && migratedSeriesRecord) {
      store.legacyLinks[old.id] = { type: "series", id: migratedSeriesRecord.id }
    }
  }
}

async function loadStore() {
  if (store) return store
  if (loading) return loading
  loading = (async () => {
    await mkdir(path.dirname(DATA_FILE), { recursive: true })
    let saved
    try {
      saved = JSON.parse(await readFile(DATA_FILE, "utf8"))
    } catch (error) {
      if (error.code !== "ENOENT") throw new Error("Could not read movies database. Existing data was not overwritten.")
      saved = []
    }
    store = ensureStoreShape(saved)
    const before = JSON.stringify(store)
    const isLegacyDatabase = Array.isArray(saved) || (saved && Number(saved.version || 0) < 2)
    const hasLegacyContent = Array.isArray(saved)
      ? saved.length > 0
      : Boolean(saved && (saved.movies?.length || saved.series?.length))
    if (isLegacyDatabase && hasLegacyContent) {
      const backupFile = `${DATA_FILE}.pre-v2.bak`
      try {
        await readFile(backupFile)
      } catch {
        try { await copyFile(DATA_FILE, backupFile) }
        catch (error) { console.error("[bot] Could not create pre-migration backup:", error.message) }
      }
    }
    migrateLegacyMovies()

    // Normalize existing series records without discarding their Telegram file IDs.
    for (const series of store.series) {
      if (!series || !series.title) continue
      if (!Array.isArray(series.seasons)) series.seasons = []
      for (const season of series.seasons) {
        if (!Array.isArray(season.files)) season.files = []
      }
    }
    store.pendingDeletions = store.pendingDeletions.filter(
      (job) => job && job.chat_id != null && Number.isInteger(Number(job.message_id)) && Number.isFinite(Number(job.delete_at))
    )

    // Import the seed only when the live catalog has no content.
    const hasContent = store.movies.some((m) => m.files?.length) || store.series.some((s) => s.seasons?.some((x) => x.files?.length))
    if (!hasContent) {
      try {
        const seed = JSON.parse(await readFile(SEED_FILE, "utf8"))
        const items = Array.isArray(seed) ? seed : Array.isArray(seed.movies) ? seed.movies : []
        for (const old of items) {
          if (!old?.title || !old.file_id) continue
          const parsed = extractTitle(old.title)
          const file = { type: old.type || "video", file_id: old.file_id, file_unique_id: old.file_unique_id || null, details: parsed?.details || {}, episode: parsed?.episode || null, season: parsed?.season ?? null, episodeStart: parsed?.episodeStart ?? null, episodeEnd: parsed?.episodeEnd ?? null }
          if (parsed?.kind === "series") addSeriesFile(parsed.title, file)
          else addMovieFile(parsed?.title || old.title, file)
        }
      } catch (error) {
        console.error("[bot] Could not read seed movie list:", error.message)
      }
    }
    if (JSON.stringify(store) !== before) await saveStore()
    return store
  })()
  try { return await loading } finally { loading = null }
}

function allSeriesSeasons(series) {
  return (series.seasons || []).filter((s) => Array.isArray(s.files) && s.files.length).sort((a, b) => a.number - b.number)
}

function getOrCreateGroup(series, seasons) {
  const seasonNumbers = seasons.map((s) => s.number)
  const signature = `${series.id}:${seasonNumbers.join(",")}`
  let group = store.groups.find((g) => g.signature === signature)
  if (!group) {
    group = { id: uniqueId("g"), seriesId: series.id, title: series.title, seasons: seasonNumbers, signature }
    store.groups.push(group)
  }
  return group
}

function getSeriesGroups(series) {
  const seasons = allSeriesSeasons(series)
  const groups = []
  for (let i = 0; i < seasons.length; i += MAX_SEASONS_PER_GROUP) {
    const chunk = seasons.slice(i, i + MAX_SEASONS_PER_GROUP)
    if (chunk.length) groups.push({ group: getOrCreateGroup(series, chunk), seasons: chunk })
  }
  return groups
}

function searchScore(title, query) {
  const a0 = normalize(title)
  const b0 = normalize(query)
  if (!a0 || !b0) return 0
  const a = stripLeadingArticle(a0)
  const b = stripLeadingArticle(b0)
  if (a === b) return 120
  // Treat spaced and unspaced title variants (e.g. Lunch Box / Lunchbox) alike.
  if (a.replace(/\s/g, "") === b.replace(/\s/g, "")) return 110
  // A numbered sequel query must not return the unnumbered original title.
  if (/\s\d+$/.test(b) && a !== b) return 0
  // Exact sequel-aware title matching takes precedence over substring matches.
  if (a.startsWith(`${b} `)) return 92
  if (b.startsWith(`${a} `)) return 86
  if (a.includes(b)) return 82
  if (a.replace(/\s/g, "").includes(b.replace(/\s/g, ""))) return 80
  const queryWords = b.split(" ")
  const titleWords = new Set(a.split(" "))
  const matched = queryWords.filter((word) => titleWords.has(word)).length
  if (!matched) return 0
  const coverage = matched / queryWords.length
  const precision = matched / titleWords.size
  return Math.round(coverage * 68 + precision * 12)
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char])
}

function groupDisplayTitle(group) {
  return `${group.title} ${group.seasons.map((n) => `S${String(n).padStart(2, "0")}`).join(" + ")}`
}

async function sendOneFile(ctx, item, file) {
  const caption = makeCaption(item, file)
  let sent
  if (file.type === "video") sent = await ctx.api.sendVideo(ctx.chat.id, file.file_id, { caption })
  else if (file.type === "document") sent = await ctx.api.sendDocument(ctx.chat.id, file.file_id, { caption })
  else return false
  store.pendingDeletions.push({ chat_id: ctx.chat.id, message_id: sent.message_id, delete_at: Date.now() + DELETE_AFTER_MS })
  return true
}

function getRetryAfter(error) {
  const retryAfter = Number(error?.parameters?.retry_after ?? error?.error?.parameters?.retry_after)
  if (Number.isFinite(retryAfter) && retryAfter > 0) return retryAfter
  const description = String(error?.description || error?.message || "")
  const match = description.match(/retry after\s+(\d+)/i)
  return match ? Number(match[1]) : 0
}

function sortSeriesFiles(files) {
  return [...files].sort((a, b) =>
    (Number(a.season ?? 0) - Number(b.season ?? 0)) ||
    (Number(a.episodeStart ?? Number.MAX_SAFE_INTEGER) - Number(b.episodeStart ?? Number.MAX_SAFE_INTEGER)) ||
    String(a.episode || "").localeCompare(String(b.episode || ""))
  )
}

async function sendItemFiles(ctx, item, files) {
  let sentCount = 0
  const orderedFiles = item.isSeries ? sortSeriesFiles(files) : files
  for (let index = 0; index < orderedFiles.length; index++) {
    const file = orderedFiles[index]
    let attempt = 0
    while (true) {
      try {
        if (await sendOneFile(ctx, item, file)) sentCount++
        break
      } catch (error) {
        const retryAfter = getRetryAfter(error)
        if (retryAfter > 0 && attempt < 3) {
          attempt++
          console.warn(`[bot] Telegram FloodWait: retrying after ${retryAfter}s (attempt ${attempt}/3).`)
          await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000 + 250))
          continue
        }
        console.error("[bot] Could not send file:", error.message)
        break
      }
    }
    if (index < orderedFiles.length - 1) await new Promise((resolve) => setTimeout(resolve, 900))
  }
  // Persist all deletion jobs once per batch, not once per episode.
  if (sentCount > 0) await saveStore()
  return sentCount
}

const activeDeliveries = new Set()

function deliverInBackground(ctx, item, files, label = "files") {
  const userKey = String(ctx.from?.id ?? ctx.chat.id)

  if (activeDeliveries.has(userKey)) {
    return ctx.reply("⏳ Aapki pichhli files abhi bheji ja rahi hain, thoda wait karein.")
  }

  activeDeliveries.add(userKey)

  void sendItemFiles(ctx, item, files)
    .then(async (sent) => {
      if (!sent) {
        await ctx.reply(`Sorry, ${label} could not be sent. Please try again later.`)
      }
    })
    .catch(async (err) => {
      console.error("[bot] Background delivery error:", err?.message || err)
      try {
        await ctx.reply("Sorry, files bhejte waqt error aa gaya. Please try again later.")
      } catch (replyError) {
        console.error("[bot] Could not notify user:", replyError?.message || replyError)
      }
    })
    .finally(() => activeDeliveries.delete(userKey))
}

async function deleteExpiredMessages(bot) {
  if (deletionWorkerRunning) return
  deletionWorkerRunning = true
  try {
    await loadStore()
    const now = Date.now()
    const completedJobs = new Set()

    // Work from a snapshot so jobs added by background deliveries are not lost.
    for (const job of [...store.pendingDeletions]) {
      if (!job?.chat_id || !job?.message_id || job.delete_at > now) continue
      try {
        await bot.api.deleteMessage(job.chat_id, job.message_id)
        completedJobs.add(job)
      } catch (error) {
        const description = String(error?.description || error?.message || "")
        if (/message to delete not found|message can't be deleted|message_id_invalid|message identifier is not specified/i.test(description)) {
          completedJobs.add(job)
        } else {
          console.error("[bot] Message deletion:", description)
        }
      }
    }

    if (completedJobs.size) {
      store.pendingDeletions = store.pendingDeletions.filter((job) => !completedJobs.has(job))
      await saveStore()
    }
  } catch (error) { console.error("[bot] Deletion worker:", error.message) }
  finally { deletionWorkerRunning = false }
}

export function registerCommands(bot) {
  bot.use(async (ctx, next) => { await loadStore(); await next() })

  if (!deletionTimerStarted) {
    deletionTimerStarted = true
    setInterval(() => { void deleteExpiredMessages(bot) }, DELETE_INTERVAL_MS)
  }

  bot.command("start", async (ctx) => {
    const payload = String(ctx.match || "").trim()
    if (ctx.chat.type === "private") {
      const movieMatch = /^movie_([a-z0-9-]+)$/i.exec(payload)
      if (movieMatch) {
        const requestedId = movieMatch[1]
        const legacy = store.legacyLinks?.[requestedId]
        const resolvedId = legacy?.type === "movie" ? legacy.id : requestedId
        const movie = store.movies.find((m) => m.id === resolvedId)
        if (movie) {
          if (!movie.files?.length) return ctx.reply("Movie files are not available yet.")
          return deliverInBackground(ctx, movie, movie.files, "movie")
        }
        const legacySeries = legacy?.type === "series" ? store.series.find((x) => x.id === legacy.id) : null
        if (legacySeries) {
          const files = allSeriesSeasons(legacySeries).flatMap((season) => season.files || [])
          if (!files.length) return ctx.reply("Series files are not available yet.")
          return deliverInBackground(
            ctx,
            { title: legacySeries.title, isSeries: true },
            sortSeriesFiles(files),
            "series"
          )
        }
        return ctx.reply("Sorry, this movie was not found.")
      }
      const groupMatch = /^group_([a-z0-9-]+)$/i.exec(payload)
      if (groupMatch) {
        const group = store.groups.find((g) => g.id === groupMatch[1])
        if (!group) return ctx.reply("Sorry, this series group was not found. Please search the series again in the group.")
        const series = store.series.find((s) => s.id === group.seriesId)
        if (!series) return ctx.reply("Sorry, this series is no longer available.")
        const selected = (series.seasons || []).filter((s) => group.seasons.includes(s.number)).sort((a, b) => a.number - b.number)
        const files = selected.flatMap((s) => s.files || [])
        if (!files.length) return ctx.reply("Series files are not available yet.")
        return deliverInBackground(
          ctx,
          { title: series.title, isSeries: true },
          sortSeriesFiles(files),
          "series"
        )
      }
    }
    return ctx.reply(`Hi ${ctx.from?.first_name ?? "there"}! I am your movie bot. Send /help to see commands.`)
  })

  bot.command("help", (ctx) => ctx.reply("Send a movie or series name in the group to search the available files."))
  bot.command("id", (ctx) => ctx.reply(`Chat ID: ${ctx.chat.id}`))
    // Admin-only catalog deletion commands
  function isCatalogAdmin(ctx) {
    return ctx.chat.type === "private" &&
      String(ctx.from?.id) === ADMIN_USER_ID
  }

  bot.command("deletemovie", async (ctx) => {
    if (!isCatalogAdmin(ctx)) return

    const title = String(ctx.match || "").trim()
    if (!title) {
      return ctx.reply("Use: /deletemovie Exact Movie Title")
    }

    const movie = findMovie(title)
    if (!movie) return ctx.reply("Movie not found. Check the exact title.")

    pendingCatalogDeletions.set(String(ctx.from.id), {
      type: "movie",
      id: movie.id,
      title: movie.title,
      expires: Date.now() + 2 * 60 * 1000,
    })

    return ctx.reply(
      `Confirm deletion of movie:\n${movie.title}\nFiles: ${movie.files?.length || 0}\n\nSend /confirmdelete to confirm or /canceldelete to cancel.`
    )
  })

  bot.command("deleteseries", async (ctx) => {
    if (!isCatalogAdmin(ctx)) return

    const title = String(ctx.match || "").trim()
    if (!title) {
      return ctx.reply("Use: /deleteseries Exact Series Title")
    }

    const series = findSeries(title)
    if (!series) return ctx.reply("Series not found. Check the exact title.")

    const fileCount = allSeriesSeasons(series)
      .reduce((total, season) => total + season.files.length, 0)

    pendingCatalogDeletions.set(String(ctx.from.id), {
      type: "series",
      id: series.id,
      title: series.title,
      expires: Date.now() + 2 * 60 * 1000,
    })

    return ctx.reply(
      `Confirm deletion of series:\n${series.title}\nFiles: ${fileCount}\n\nSend /confirmdelete to confirm or /canceldelete to cancel.`
    )
  })

  bot.command("confirmdelete", async (ctx) => {
    if (!isCatalogAdmin(ctx)) return

    const key = String(ctx.from.id)
    const pending = pendingCatalogDeletions.get(key)

    if (!pending || pending.expires < Date.now()) {
      pendingCatalogDeletions.delete(key)
      return ctx.reply("No pending deletion. Start again.")
    }

    if (pending.type === "movie") {
      const index = store.movies.findIndex(
        (movie) => movie.id === pending.id
      )

      if (index === -1) return ctx.reply("Movie not found.")

      store.movies.splice(index, 1)

      for (const [oldId, link] of Object.entries(store.legacyLinks)) {
        if (link.type === "movie" && link.id === pending.id) {
          delete store.legacyLinks[oldId]
        }
      }
    }

    if (pending.type === "series") {
      const index = store.series.findIndex(
        (series) => series.id === pending.id
      )

      if (index === -1) return ctx.reply("Series not found.")

      store.series.splice(index, 1)

      const removedGroupIds = store.groups
        .filter((group) => group.seriesId === pending.id)
        .map((group) => group.id)

      store.groups = store.groups.filter(
        (group) => group.seriesId !== pending.id
      )

      for (const [oldId, link] of Object.entries(store.legacyLinks)) {
        if (
          (link.type === "series" && link.id === pending.id) ||
          removedGroupIds.includes(oldId)
        ) {
          delete store.legacyLinks[oldId]
        }
      }
    }

    await saveStore()
    pendingCatalogDeletions.delete(key)

    return ctx.reply(`Deleted from catalog: ${pending.title}`)
  })

  bot.command("canceldelete", async (ctx) => {
    if (!isCatalogAdmin(ctx)) return

    pendingCatalogDeletions.delete(String(ctx.from.id))
    return ctx.reply("Deletion cancelled.")
  })

  bot.on("channel_post", async (ctx) => {
    if (String(ctx.chat.id) !== MOVIE_CHANNEL_ID) return
    const post = ctx.channelPost
    const media = post.video || post.document
    if (!media) return
    const type = post.video ? "video" : "document"
    // Ignore short preview/sample clips instead of indexing them as full movies.
    const sampleClipPattern = /^\s*\d+\s*min\s+from\b/im
    if (sampleClipPattern.test(media.file_name || "") || sampleClipPattern.test(post.caption || "")) {
      console.log("[bot] Channel sample clip skipped:", media.file_name || post.caption?.split(/\r?\n/, 1)[0] || "unnamed file")
      return
    }
    // Parse filename and caption independently so caption text cannot become
    // part of a filename-derived title when the filename has no quality suffix.
    const fileParsed = media.file_name ? extractTitle(media.file_name) : null
    const captionParsed = post.caption ? extractTitle(post.caption) : null
    const fileSeasonInfo = media.file_name ? parseSeasonEpisode(media.file_name) : null
    let parsed

    if (fileParsed?.kind === "series") {
      // Filename is authoritative for the file's season/episode range and title.
      // Caption may add metadata, but must not overwrite the filename title.
      parsed = {
        ...fileParsed,
        details: { ...(captionParsed?.details || {}), ...(fileParsed.details || {}) },
      }
    } else if (captionParsed?.kind === "series") {
      // A season/episode caption can rescue a filename that looks like a movie
      // or does not contain enough information to identify the series.
      parsed = {
        ...captionParsed,
        details: { ...(fileParsed?.details || {}), ...(captionParsed.details || {}) },
      }
    } else if (fileSeasonInfo && captionParsed?.title) {
      // If the filename contains only Sxx/Eyy and the caption contains only
      // the series name, combine the two without joining their source strings.
      const title = captionParsed.title
        .replace(/\b(?:19\d{2}|20\d{2})\b/g, " ")
        .replace(/[()\[\]{}]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
      if (title) {
        const start = fileSeasonInfo.episodeStart
        const end = fileSeasonInfo.episodeEnd
        const prefix = fileSeasonInfo.episodePrefix || "E"
        parsed = {
          kind: "series",
          title,
          season: fileSeasonInfo.season,
          episodeStart: start,
          episodeEnd: end,
          episode: start == null ? null : `S${String(fileSeasonInfo.season).padStart(2, "0")}${prefix}${String(start).padStart(2, "0")}${end !== start ? `-${prefix}${String(end).padStart(2, "0")}` : ""}`,
          details: { ...(captionParsed.details || {}), ...(fileParsed?.details || {}) },
        }
      }
    } else {
      parsed = fileParsed || captionParsed
    }
    if (!parsed) { console.error("[bot] Channel file skipped: could not identify its title."); return }
    const file = { type, file_id: media.file_id, file_unique_id: media.file_unique_id, details: parsed.details, episode: parsed.episode, season: parsed.season, episodeStart: parsed.episodeStart, episodeEnd: parsed.episodeEnd }
    const added = parsed.kind === "series" ? addSeriesFile(parsed.title, file) : addMovieFile(parsed.title, file)
    await saveStore()
    console.log(`[bot] ${added ? "Added" : "Duplicate file merged"} ${type}: ${parsed.title}${parsed.kind === "series" ? ` S${String(parsed.season).padStart(2, "0")}` : ""}`)
  })

  bot.on("message:text", async (ctx) => {
    if (ctx.chat.type === "private") return
    const query = normalize(ctx.message.text)
    if (!query || query.startsWith("/")) return

    const movieMatches = store.movies.map((movie) => ({ movie, score: searchScore(movie.title, query) }))
      .filter((x) => x.score >= 55)
      .sort((a, b) => b.score - a.score || a.movie.title.localeCompare(b.movie.title))
      .slice(0, MAX_MOVIE_RESULTS)

    const seriesMatches = store.series.map((series) => ({ series, score: searchScore(series.title, query) }))
      .filter((x) => x.score >= 55)
      .sort((a, b) => b.score - a.score || a.series.title.localeCompare(b.series.title))

    const lines = []
    for (const { movie } of movieMatches) {
      const link = `https://t.me/${BOT_USERNAME}?start=movie_${movie.id}`
      lines.push(`Title: ${escapeHtml(movie.title)}\n👉👉 <a href="${link}">Download now</a> 👈👈`)
    }
    for (const { series } of seriesMatches) {
      for (const { group } of getSeriesGroups(series)) {
        const link = `https://t.me/${BOT_USERNAME}?start=group_${group.id}`
        lines.push(`Title: ${escapeHtml(groupDisplayTitle(group))}\n👉👉 <a href="${link}">Download now</a> 👈👈`)
      }
    }
    if (!lines.length) return ctx.reply(NOT_FOUND)
    lines.push(escapeHtml(FOOTER))
    await saveStore()

    // Telegram text messages are limited to 4096 characters.
    const chunks = []
    let current = ""
    for (const line of lines) {
      const candidate = current ? `${current}\n\n${line}` : line
      if (candidate.length > 3900 && current) {
        chunks.push(current)
        current = line
      } else {
        current = candidate
      }
    }
    if (current) chunks.push(current)
    for (const chunk of chunks) {
      await ctx.reply(chunk, { parse_mode: "HTML", link_preview_options: { is_disabled: true } })
    }
  })
}
