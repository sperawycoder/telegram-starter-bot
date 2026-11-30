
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

      const caption = movie.caption || ""

      if (movie.type === "video") {
        await ctx.api.sendVideo(ctx.chat.id, movie.file_id, {
          caption
        })
      } else if (movie.type === "document") {
        await ctx.api.sendDocument(ctx.chat.id, movie.file_id, {
          caption
        })
      } else if (movie.type === "photo") {
        await ctx.api.sendPhoto(ctx.chat.id, movie.file_id, {
          caption
        })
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

  // Help command
  bot.command("help", (ctx) =>
    ctx.reply(
      "Commands:\n/start - Start bot\n/help - Show help\n/ping - Check bot\n/id - Show IDs"
    )
  )

  // Ping command
  bot.command("ping", (ctx) => ctx.reply("pong"))

  // ID command
  bot.command("id", (ctx) =>
    ctx.reply(`Chat ID: ${ctx.chat.id}\nUser ID: ${ctx.from?.id ?? "unknown"}`)
  )

  // Ping button
  bot.callbackQuery("ping", (ctx) =>
    ctx.answerCallbackQuery({ text: "pong" })
  )

  // Movie search in groups
  bot.on("message:text", async (ctx) => {
    if (ctx.chat.type === "private") return

    const query = normalize(ctx.message.text)

    if (!query || query.startsWith("/")) return

    const matches = movies
      .map((movie, index) => ({ movie, index }))
      .filter(({ movie }) =>
        normalize(movie.title).includes(query) ||
        query.includes(normalize(movie.title))
      )
      .slice(0, 5)

    if (matches.length === 0) return

    const reply = matches.map(({ movie, index }) =>
      `${movie.title}\nhttps://t.me/${BOT_USERNAME}?start=movie_${index}`
    ).join("\n\n")

    await ctx.reply(
      "Movie found! Open the link below to receive it privately:\n\n" + reply
    )
  })
}
