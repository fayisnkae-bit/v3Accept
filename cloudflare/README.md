# Auto accept bot on Cloudflare Workers (free)

The same bot as `bot.py`, rewritten to run on Cloudflare's free plan. It has its
own database, so it does not need MongoDB, `API_ID` or `API_HASH`.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/fayisnkae-bit/v3Accept/tree/main/cloudflare)

## Settings

| Name | What to put |
| --- | --- |
| `BOT_TOKEN` | The bot's token from [@BotFather](https://t.me/BotFather) |
| `SETUP_KEY` | A long password you make up, letters and numbers only |
| `SUDO` | Your Telegram ID number. Put a space between several |
| `CHID` | ID of the channel people must join before using `/start` |
| `FSUB` | Username of that channel, without the @ |

The bot must be an admin in the `CHID` channel, and an admin who can invite users
in every chat where it accepts requests.

## After deploying

Open `https://YOUR-WORKER-ADDRESS/setup?key=YOUR_SETUP_KEY` once. It creates the
database tables and connects the bot to Telegram. Open it again if you change
`BOT_TOKEN` or `SETUP_KEY`.

Connecting takes over the bot from any other place it runs. Revoke the old token
in BotFather first so the old copy stops too.

Broadcasts (`/bcast`, `/fcast`) go to about 35 people a minute, to stay inside
the free plan's limits. Texts and links are at the top of `src/worker.js`.
