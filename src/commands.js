
import { InlineKeyboard } from "grammy"
import { readFileSync } from "node:fs"

const BOT_USERNAME = "stark7282_bot"

const movies = JSON.parse(
  readFileSync(new URL("./movies.json", import.meta.url), "utf8")
)

function normalize(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()
}

export function registerCommands(bot) {

  // Diagnostic: log incoming updates and channel media IDs
  bot.use(async (ctx, next) => {
    console.log("UPDATE RECEIVED:", Object.keys(ctx.update))

    const msg = ctx.update.channel_post

    if (msg) {
      console.log("CHANNEL_POST_RECEIVED")
      console.log("CHANNEL_ID:", msg.chat.id)

      if (msg.video) console.log("VIDEO_FILE_ID:", msg.video.file_id)
      if (msg.document) console.log("DOCUMENT_FILE_ID:", msg.document.file_id)
      if (msg.photo) console.log("PHOTO_FILE_ID:", msg.photo.at(-1).file_id)
    }

    await next()
  })

  // Start command and private movie delivery
  bot.command("start", async (ctx) => {
    const payload = String(ctx.match || "").trim()
    const match = payload.match(/^movie_(\d+)$/)

    if (match && ctx.chat.type === "private") {
      const index = Number(match[1])
      const movie = movies[index]

      if (!movie) {
        return ctx.reply("Sorry, this movie was not found.")
      }

      if (!movie.file_id) {
        return ctx.reply("Movie file ID is not available yet.")
      }

      if (movie.type === "video") {
        await ctx.api.sendVideo(ctx.chat.id, movie.file_id)
      } else if (movie.type === "document") {
        await ctx.api.sendDocument(ctx.chat.id, movie.file_id)
      } else if (movie.type === "photo") {
        await ctx.api.sendPhoto(ctx.chat.id, movie.file_id)
      } else {
        return ctx.reply("Unsupported file type.")
      }

      return
    }

    return ctx.reply(
      `Hi ${ctx.from?.first_name ?? "there"}! I am your movie bot. Send /help to see commands.`,
      { reply_markup: new InlineKeyboard().text("Ping me", "ping") }
    )
  })

  bot.command("help", (ctx) =>
    ctx.reply(
      "Commands:\n/start - Start bot\n/help - Show help\n/ping - Check bot\n/id - Show IDs"
    )
  )

  bot.command("ping", (ctx) => ctx.reply("pong"))

  bot.command("id", (ctx) =>
    ctx.reply(`Chat ID: ${ctx.chat.id}\nUser ID: ${ctx.from?.id ?? "unknown"}`)
  )

  bot.callbackQuery("ping", (ctx) =>
    ctx.answerCallbackQuery({ text: "pong" })
  )

  // Search movies in groups
  bot.on("message:text", async (ctx) => {
    if (ctx.chat.type === "private") return

    const query = normalize(ctx.message.text)

    if (!query || query.startsWith("/")) return

    const matches = movies
      .map((movie, index) => ({ movie, index }))
      .filter(({ movie }) => normalize(movie.title).includes(query)
        || query.includes(normalize(movie.title)))
      .slice(0, 5)

    if (matches.length === 0) return

    const reply = matches.map(({ movie, index }) =>
      `${movie.title}\nhttps://t.me/${BOT_USERNAME}?start=movie_${index}`
    ).join("\n\n")

    await ctx.reply("Movie found! Open the link below to receive it privately:\n\n" + reply)
  })
}
