
import { InlineKeyboard } from "grammy"
import {
  readFile,
  writeFile,
  rename,
  mkdir,
} from "node:fs/promises"
import path from "node:path"

const BOT_USERNAME = "stark7282_bot"
const MOVIE_CHANNEL_ID = "-1005845095796"
const DATA_FILE = "/data/movies.json"
const SEED_FILE = new URL("./movies.json", import.meta.url)

const DELETE_AFTER_MS = 5 * 60 * 1000

const FOOTER =
  "⚠️ NOTE - Aagar apki Requested Movie or Series Group mein nahi hai to Contact - @smit_7282"

const NOT_FOUND =
  "Sorry ! i can't found\n" +
  "🔎 Please double-check the spelling or try another keyword.\n" +
  FOOTER

let store
let loading
let saveQueue = Promise.resolve()
let deletionWorkerRunning = false

function normalize(value = "") {
  return String(value)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
}

function slugify(value) {
  return normalize(value).replace(/\s+/g, "-").slice(0, 50) || "movie"
}

function cleanSource(source) {
  return String(source || "")
    .split("\n")[0]
    .replace(/\.(mkv|mp4|avi|mov|wmv|webm)$/i, "")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/@[\w]+/g, " ")
    .replace(/^\s*\[(?:TIF|NF|ORG|HDHUB|MKVCINEMAS)[^\]]*\]\s*/i, " ")
    .replace(/^\s*(?:TIF|HDHUB4U|MKVCINEMAS)\s*[._-]+/i, " ")
    .trim()
}

const LANGUAGE_REGEX =
  /\b(Hindi|English|Tamil|Telugu|Malayalam|Kannada|Bengali|Marathi|Gujarati|Punjabi|Korean|Japanese|Spanish|French)\b/ig

function parseDetails(source) {
  const text = String(source || "")
  const details = {}

  const resolution = text.match(/\b(2160p|1080p|720p|480p|360p|4k|uhd)\b/i)

  const quality = text.match(
    /\b(WEB[\s._-]?DL|WEB[\s._-]?RIP|BLU[\s._-]?RAY|BR[\s._-]?RIP|HDRIP|DVDRIP|HDTV|CAM|PRE[\s._-]?DVD)\b/i
  )

  const audioMatches = [...text.matchAll(
    /\b(DDP?|EAC3|AC3|AAC|DTS(?:[\s._-]?HD)?|ATMOS|TRUEHD|MP3)(?:[\s._-]*(2\.0|5\.1|7\.1))?\b/ig
  )]

  const codecMatches = [...text.matchAll(
    /\b(X264|X265|H\.?264|H\.?265|HEVC|AVC|AV1)\b/ig
  )]

  const languageMatches = [...text.matchAll(LANGUAGE_REGEX)]

  if (resolution) {
    const value = resolution[1].toLowerCase()
    details.resolution =
      value === "4k" ? "4K" :
      value === "uhd" ? "UHD" : value
  }

  if (quality) {
    const q = quality[1].replace(/[\s._]+/g, "-").toUpperCase()
    const names = {
      "WEB-DL": "WEB-DL",
      "WEB-RIP": "WEBRip",
      "BLU-RAY": "BluRay",
      "BR-RIP": "BRRip",
      HDRIP: "HDRip",
      DVDRIP: "DVDRip",
      HDTV: "HDTV",
      CAM: "CAM",
      "PRE-DVD": "PreDVD",
    }
    details.quality = names[q] || q
  }

  if (audioMatches.length) {
    const audio = audioMatches[0]
    const name = audio[1].toUpperCase().replace(/[._-]/g, "")
    details.audio = name + (audio[2] ? ` ${audio[2]}` : "")
  }

  if (codecMatches.length) {
    const names = codecMatches.map((match) => {
      const value = match[1].toUpperCase().replace(/\./g, "")
      if (value === "X265") return "x265"
      if (value === "X264") return "x264"
      if (value === "H264") return "H.264"
      if (value === "H265") return "H.265"
      return value
    })
    details.codec = [...new Set(names)].join(" / ")
  }

  if (languageMatches.length) {
    details.language = [
      ...new Set(
        languageMatches.map(
          (match) =>
            match[1][0].toUpperCase() +
            match[1].slice(1).toLowerCase()
        )
      ),
    ].join(" / ")
  }

  const year = text.match(/\b(19\d{2}|20\d{2})\b/)
  if (year) details.year = year[1]

  return details
}

function extractTitle(source) {
  const name = cleanSource(source)
  if (!name) return null

  const details = parseDetails(name)

  // Web-series episode: Better Call Saul S01E01 -> Better Call Saul S01
  const episodeMatch = name.match(/\b(S\d{1,2})\s*E\d{1,3}\b/i)
  const seasonMatch = name.match(/\bS\d{1,2}\b/i)

  if (episodeMatch || seasonMatch) {
    const marker = episodeMatch || seasonMatch
    const prefix = name.slice(0, marker.index)

    const seriesName = prefix
      .replace(/[\s._-]+$/g, "")
      .replace(/[._-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()

    if (seriesName) {
      const season = marker[1].toUpperCase()
      return {
        title: `${seriesName} ${season}`,
        episode: episodeMatch
          ? episodeMatch[0].replace(/\s+/g, "").toUpperCase()
          : null,
        details,
      }
    }
  }

  const yearMatch = name.match(/\b(19\d{2}|20\d{2})\b/)

  const markers = [
    /\b(?:2160p|1080p|720p|480p|360p|4k|uhd)\b/i,
    /\b(?:WEB[\s._-]?DL|WEB[\s._-]?RIP|BLU[\s._-]?RAY|BR[\s._-]?RIP|HDRIP|DVDRIP|HDTV|CAM|PRE[\s._-]?DVD)\b/i,
    /\b(?:DDP?|EAC3|AC3|AAC|DTS(?:[\s._-]?HD)?|ATMOS|TRUEHD|MP3)\b/i,
    /\b(?:X264|X265|H\.?264|H\.?265|HEVC|AVC|AV1)\b/i,
    LANGUAGE_REGEX,
  ]

  const positions = markers
    .map((regex) => regex.exec(name)?.index)
    .filter((position) => position !== undefined)

  let titlePart

  if (yearMatch) {
    titlePart = name.slice(0, yearMatch.index)
  } else {
    titlePart = positions.length
      ? name.slice(0, Math.min(...positions))
      : name
  }

  titlePart = titlePart
    .replace(/[\s._-]+$/g, "")
    .replace(/[\[\]{}()]+/g, " ")
    .replace(/[._-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()

  if (!titlePart) return null

  return {
    title: details.year
      ? `${titlePart} (${details.year})`
      : titlePart,
    episode: null,
    details,
  }
}

function makeCaption(movie, file) {
  const details = file.details || {}
  const parts = [movie.title]

  if (file.episode) parts.push(file.episode)

  for (const key of [
    "resolution",
    "quality",
    "audio",
    "codec",
    "language",
  ]) {
    if (details[key]) parts.push(details[key])
  }

  return (
    `${parts.join(" | ")}\n\n` +
    "NOTE - If You have Audio Problem in Movie Than Use VLC MEDIA PLAYER\n\n" +
    "👇Must join Group 👇\n" +
    "https://t.me/Sperawy\n\n" +
    "⚠️ This file will be automatically deleted after 5 minutes."
  ).slice(0, 1024)
}

async function saveStore() {
  saveQueue = saveQueue.then(async () => {
    const snapshot = JSON.stringify(store, null, 2)
    await mkdir(path.dirname(DATA_FILE), { recursive: true })
    const tempFile = `${DATA_FILE}.tmp`
    await writeFile(tempFile, snapshot, "utf8")
    await rename(tempFile, DATA_FILE)
  })

  return saveQueue
}

function sameFile(a, b) {
  if (
    a.file_unique_id &&
    b.file_unique_id &&
    a.file_unique_id === b.file_unique_id
  ) return true

  return Boolean(a.file_id && b.file_id && a.file_id === b.file_id)
}

function mergeMovieFile(movie, file) {
  const existing = movie.files.find((saved) => sameFile(saved, file))

  if (existing) {
    existing.details = {
      ...(existing.details || {}),
      ...(file.details || {}),
    }
    if (file.episode) existing.episode = file.episode
    if (file.file_unique_id) {
      existing.file_unique_id = file.file_unique_id
    }
    return false
  }

  movie.files.push(file)
  return true
}

function addMovieFile(title, file) {
  const id = slugify(title)
  let movie = store.movies.find((item) => item.id === id)

  if (!movie) {
    movie = { id, title, files: [] }
    store.movies.push(movie)
  }

  return mergeMovieFile(movie, file)
}

function mergeExistingMovies() {
  const merged = []

  for (const oldMovie of store.movies) {
    if (!oldMovie || !oldMovie.title) continue

    const parsed = extractTitle(oldMovie.title)
    const title = parsed?.title || oldMovie.title
    const id = slugify(title)

    let movie = merged.find((item) => item.id === id)

    if (!movie) {
      movie = { id, title, files: [] }
      merged.push(movie)
    }

    for (const oldFile of oldMovie.files || []) {
      const file = {
        ...oldFile,
        details: {
          ...(parsed?.details || {}),
          ...(oldFile.details || {}),
        },
        episode: oldFile.episode || parsed?.episode || null,
      }
      mergeMovieFile(movie, file)
    }
  }

  store.movies = merged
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
      if (error.code !== "ENOENT") {
        throw new Error(
          "Could not read movies database. Existing data was not overwritten."
        )
      }
      saved = []
    }

    if (Array.isArray(saved)) {
      store = { movies: [], pendingDeletions: [] }
    } else {
      store = {
        movies: Array.isArray(saved.movies) ? saved.movies : [],
        pendingDeletions: Array.isArray(saved.pendingDeletions)
          ? saved.pendingDeletions
          : [],
      }
    }

    const original = JSON.stringify(store)

    mergeExistingMovies()

    // Seed is imported only when the persistent database is empty.
    if (store.movies.length === 0) {
      try {
        const seed = JSON.parse(await readFile(SEED_FILE, "utf8"))
        const oldMovies = Array.isArray(seed)
          ? seed
          : seed.movies || []

        for (const old of oldMovies) {
          if (!old.title || !old.file_id) continue

          const parsed = extractTitle(old.title)
          const title = parsed?.title || old.title

          addMovieFile(title, {
            type: old.type || "video",
            file_id: old.file_id,
            file_unique_id: old.file_unique_id || null,
            details: parsed?.details || {},
            episode: parsed?.episode || null,
          })
        }
      } catch (error) {
        console.error("[bot] Could not read seed movie list:", error.message)
      }
    }

    if (JSON.stringify(store) !== original) {
      await saveStore()
    }

    return store
  })()

  try {
    return await loading
  } finally {
    loading = null
  }
}

async function deleteExpiredMessages(bot) {
  if (deletionWorkerRunning) return
  deletionWorkerRunning = true

  try {
    await loadStore()

    const now = Date.now()
    const remaining = []

    for (const job of store.pendingDeletions) {
      if (job.delete_at > now) {
        remaining.push(job)
        continue
      }

      try {
        await bot.api.deleteMessage(job.chat_id, job.message_id)
      } catch (error) {
        const description = String(
          error?.description || error?.message || ""
        )

        if (
          !/message to delete not found|message can't be deleted|message_id_invalid/i.test(
            description
          )
        ) {
          remaining.push(job)
          console.error("[bot] Message deletion:", description)
        }
      }
    }

    if (remaining.length !== store.pendingDeletions.length) {
      store.pendingDeletions = remaining
      await saveStore()
    }
  } catch (error) {
    console.error("[bot] Deletion worker:", error.message)
  } finally {
    deletionWorkerRunning = false
  }
}

async function sendMovieFile(ctx, movie, file) {
  const caption = makeCaption(movie, file)
  let sent

  if (file.type === "video") {
    sent = await ctx.api.sendVideo(ctx.chat.id, file.file_id, {
      caption,
    })
  } else if (file.type === "document") {
    sent = await ctx.api.sendDocument(ctx.chat.id, file.file_id, {
      caption,
    })
  } else {
    console.error("[bot] Unsupported stored file type:", file.type)
    return false
  }

  store.pendingDeletions.push({
    chat_id: ctx.chat.id,
    message_id: sent.message_id,
    delete_at: Date.now() + DELETE_AFTER_MS,
  })

  await saveStore()
  return true
}

function searchScore(title, query) {
  const a = normalize(title)
  const b = normalize(query)

  if (!a || !b) return 0
  if (a.includes(b)) return 100
  if (b.includes(a)) return 95

  const queryWords = b.split(" ")
  const titleWords = new Set(a.split(" "))
  const matched = queryWords.filter((word) => titleWords.has(word)).length

  if (!matched) return 0

  return (matched / queryWords.length) * 80
}

export function registerCommands(bot) {
  bot.use(async (ctx, next) => {
    await loadStore()
    await next()
  })

  setInterval(() => {
    deleteExpiredMessages(bot)
  }, 15000)

  bot.command("start", async (ctx) => {
    const payload = String(ctx.match || "").trim()
    const match = payload.match(/^movie_([a-z0-9-]+)$/i)

    if (match && ctx.chat.type === "private") {
      const movie = store.movies.find((item) => item.id === match[1])

      if (!movie) {
        return ctx.reply("Sorry, this movie was not found.")
      }

      if (!movie.files.length) {
        return ctx.reply("Movie files are not available yet.")
      }

      let sentCount = 0

      for (const file of movie.files) {
        try {
          if (await sendMovieFile(ctx, movie, file)) sentCount++
        } catch (error) {
          console.error("[bot] Could not send movie file:", error.message)
        }
      }

      if (sentCount === 0) {
        return ctx.reply(
          "Sorry, movie files could not be sent. Please try again later."
        )
      }

      return
    }

    return ctx.reply(
      `Hi ${ctx.from?.first_name ?? "there"}! I am your movie bot. Send /help to see commands.`
    )
  })

  bot.command("help", (ctx) =>
    ctx.reply("Send a movie name in the group to search the available movie files.")
  )

  bot.command("id", (ctx) =>
    ctx.reply(`Chat ID: ${ctx.chat.id}`)
  )

  bot.on("channel_post", async (ctx) => {
    if (String(ctx.chat.id) !== MOVIE_CHANNEL_ID) return

    const post = ctx.channelPost
    const media = post.video || post.document

    if (!media) return

    const type = post.video ? "video" : "document"
    const sourceName = type === "document"
      ? media.file_name || post.caption || ""
      : post.caption || media.file_name || ""

    const parsed = extractTitle(sourceName)

    if (!parsed) {
      console.error("[bot] Channel file skipped: could not identify its title.")
      return
    }

    const added = addMovieFile(parsed.title, {
      type,
      file_id: media.file_id,
      file_unique_id: media.file_unique_id,
      details: parsed.details,
      episode: parsed.episode,
    })

    if (added) {
      await saveStore()
      console.log(`[bot] Added ${type}: ${parsed.title}`)
    } else {
      await saveStore()
      console.log(`[bot] Duplicate file merged: ${parsed.title}`)
    }
  })

  bot.on("message:text", async (ctx) => {
    if (ctx.chat.type === "private") return

    const query = normalize(ctx.message.text)
    if (!query || query.startsWith("/")) return

    const matches = store.movies
      .map((movie) => ({
        movie,
        score: searchScore(movie.title, query),
      }))
      .filter((item) => item.score >= 55)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)

    if (matches.length === 0) {
      return ctx.reply(NOT_FOUND)
    }

    const escapeHtml = (value) =>
      String(value).replace(/[&<>"']/g, (char) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char])

    const lines = []
    const keyboard = new InlineKeyboard()

    for (const { movie } of matches) {
      const link =
        `https://t.me/${BOT_USERNAME}?start=movie_${movie.id}`

      lines.push(
        `Title: ${escapeHtml(movie.title)}\n` +
        `👉👉 <a href="${link}">Download now</a> 👈👈`
      )
    }

    lines.push(escapeHtml(FOOTER))

    await ctx.reply(lines.join("\n\n"), {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    })
  })
}
