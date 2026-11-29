
import { InlineKeyboard } from "grammy"

export function registerCommands(bot) {
    bot.use(async (ctx, next) => {
    console.log("UPDATE RECEIVED:", Object.keys(ctx.update))

    if (ctx.update.channel_post) {
      const msg = ctx.update.channel_post

      console.log("CHANNEL_POST_RECEIVED")
      console.log("CHANNEL_ID:", msg.chat.id)

      if (msg.video) {
        console.log("VIDEO_FILE_ID:", msg.video.file_id)
      }

      if (msg.document) {
        console.log("DOCUMENT_FILE_ID:", msg.document.file_id)
      }

      if (msg.photo) {
        console.log("PHOTO_FILE_ID:", msg.photo.at(-1).file_id)
      }
    }

    await next()
  })
  bot.command("start", (ctx) =>
    ctx.reply(`Hi ${ctx.from?.first_name ?? "there"}. I am alive and hosted on FadeHost. Send /help to see what I can do.`, {
      reply_markup: new InlineKeyboard().text("Ping me", "ping"),
    }),
  )

  bot.command("help", (ctx) =>
    ctx.reply(["Commands:", "/start  say hello", "/help   this list", "/ping   check I am awake", "/id     show chat and user ids"].join("\n")),
  )

  bot.command("ping", (ctx) => ctx.reply("pong"))

  bot.command("id", (ctx) =>
    ctx.reply(`Chat id: ${ctx.chat.id}\nYour id: ${ctx.from?.id ?? "unknown"}`),
  )

  bot.callbackQuery("ping", (ctx) =>
    ctx.answerCallbackQuery({ text: "pong" }),
  )

  bot.on("message:text", (ctx) => ctx.reply(ctx.message.text))

  bot.on("channel_post", (ctx) => {
    const msg = ctx.channelPost

    console.log("CHANNEL_POST_RECEIVED")
    console.log("CHANNEL_ID:", ctx.chat.id)

    if (msg.video) {
      console.log("VIDEO_FILE_ID:", msg.video.file_id)
    }

    if (msg.document) {
      console.log("DOCUMENT_FILE_ID:", msg.document.file_id)
    }
  })
}
