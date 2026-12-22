// Auto accept bot for Telegram, for Cloudflare Workers (free plan).
// It does what bot.py did: accepts join requests with a welcome, /start with the
// "join our channel first" check, and /users, /bcast and /fcast for the owners.

// ---- Texts and links you can change ----
const CHANNEL_LINK = "https://t.me/NewMoviez2023";
const POWERED_BY = "Powered By : @NewMoviez2023";
const WELCOME_VIDEO = "https://telegra.ph/file/3fabc41c11913b79d9847.mp4";
const START_PHOTO = "https://telegra.ph/file/9bc0a8b426028870a6581.jpg";

// People messaged per minute in a broadcast. Cloudflare's free plan allows
// 50 outside calls per run, so keep this at 40 or below.
const BROADCAST_BATCH = 35;

export default {
  async fetch(request, env) {
    if (!env.BOT_TOKEN || !env.SETUP_KEY) {
      return new Response("Add BOT_TOKEN and SETUP_KEY in the Worker's settings first.", { status: 500 });
    }
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/setup") {
      if (url.searchParams.get("key") !== env.SETUP_KEY) {
        return new Response("Wrong setup key.", { status: 403 });
      }
      return setup(url.origin, env);
    }

    if (request.method === "POST" && url.pathname === "/webhook") {
      // Only Telegram knows this value, so nobody else can send fake requests.
      const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
      if (secret !== (await webhookSecret(env))) {
        return new Response("Forbidden", { status: 403 });
      }
      return handleUpdate(await request.json(), env);
    }

    return new Response("Auto accept bot is deployed.");
  },

  // Runs every minute and sends the next part of a waiting broadcast.
  async scheduled(event, env) {
    await continueBroadcast(env);
  },
};

async function setup(origin, env) {
  const me = await telegram(env, "getMe", {});
  if (!me.ok) {
    return new Response(`Telegram did not accept BOT_TOKEN: ${me.description}`, { status: 500 });
  }
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS users (user_id INTEGER PRIMARY KEY)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS chats (chat_id INTEGER PRIMARY KEY)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT)"),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS broadcasts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      method TEXT NOT NULL,
      chat_id INTEGER NOT NULL,
      message_id INTEGER NOT NULL,
      status_message_id INTEGER,
      last_user INTEGER NOT NULL DEFAULT 0,
      success INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      blocked INTEGER NOT NULL DEFAULT 0,
      deactivated INTEGER NOT NULL DEFAULT 0,
      done INTEGER NOT NULL DEFAULT 0
    )`),
    env.DB.prepare("INSERT OR REPLACE INTO settings VALUES ('username', ?)").bind(me.result.username),
  ]);
  const hook = await telegram(env, "setWebhook", {
    url: `${origin}/webhook`,
    secret_token: await webhookSecret(env),
    allowed_updates: ["chat_join_request", "message", "callback_query"],
  });
  if (!hook.ok) {
    return new Response(`Could not connect the bot: ${hook.description}`, { status: 500 });
  }
  return new Response(`Connected! @${me.result.username} will now accept join requests.`);
}

async function handleUpdate(update, env) {
  if (update.chat_join_request) return acceptRequest(update.chat_join_request, env);
  if (update.callback_query?.data === "chk") await checkAgain(update.callback_query, env);
  if (update.message?.text && update.message.from) await handleCommand(update.message, env);
  return new Response("ok");
}

// ---- Join requests ----

async function acceptRequest(join, env) {
  // The welcome goes first: Telegram only lets a bot write to someone who never
  // started it while their request is still waiting.
  const text = `<b>Hello ${mention(join.from)}!\nWelcome To ${escapeHtml(join.chat.title ?? "")}\n\n<i>${POWERED_BY}</i></b>`;
  const sent = await sendMedia(env, "sendVideo", "video", WELCOME_VIDEO, join.user_chat_id, text);

  const result = await telegram(env, "approveChatJoinRequest", {
    chat_id: join.chat.id,
    user_id: join.from.id,
  });
  if (!result.ok) {
    console.log("Not accepted:", result.description);
    // Busy or temporary trouble: an error answer makes Telegram send this request again.
    if (result.error_code === 429 || result.error_code >= 500) {
      return new Response("Try again", { status: 503 });
    }
  }
  await remember(env, "chats", join.chat.id);
  if (sent.ok) await remember(env, "users", join.from.id);
  return new Response("ok");
}

// ---- Commands ----

async function handleCommand(message, env) {
  const match = message.text.match(/^\/(\w+)(?:@(\w+))?/);
  if (!match) return;
  const command = match[1].toLowerCase();
  if (!["start", "users", "bcast", "fcast"].includes(command)) return;

  const username = await botUsername(env);
  if (match[2] && match[2].toLowerCase() !== username.toLowerCase()) return;

  if (command === "start") return start(message, username, env);

  const owners = (env.SUDO ?? "").split(/[\s,]+/);
  if (!owners.includes(String(message.from.id))) return;
  if (command === "users") return stats(message, env);
  return startBroadcast(message, command === "bcast" ? "copyMessage" : "forwardMessage", env);
}

async function start(message, username, env) {
  const chat = message.chat;
  if (!(await hasJoinedChannel(message.from.id, env))) {
    await telegram(env, "sendMessage", {
      chat_id: chat.id,
      text: `<b>⚠️Access Denied!⚠️\n\nPlease Join @${escapeHtml(env.FSUB ?? "")} to use me. If you joined click check again button to confirm.</b>`,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "🍀 Check Again 🍀", callback_data: "chk" }]] },
    });
    return;
  }
  if (chat.type === "private") {
    await sendMedia(env, "sendPhoto", "photo", START_PHOTO, chat.id, startText(message.from), startButtons(username));
    await remember(env, "users", message.from.id);
  } else {
    await telegram(env, "sendMessage", {
      chat_id: chat.id,
      text: `<b>🦊 Hello ${escapeHtml(message.from.first_name)}!\nwrite me private for more details</b>`,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[{ text: "💁‍♂️ Start me private 💁‍♂️", url: `https://t.me/${username}?start=start` }]],
      },
    });
    await remember(env, "chats", chat.id);
  }
}

async function checkAgain(query, env) {
  if (!(await hasJoinedChannel(query.from.id, env))) {
    await telegram(env, "answerCallbackQuery", {
      callback_query_id: query.id,
      text: "🙅‍♂️ You are not joined to channel join and try again. 🙅‍♂️",
    });
    return;
  }
  await telegram(env, "answerCallbackQuery", { callback_query_id: query.id });
  if (query.message?.chat.type !== "private") return;
  await telegram(env, "editMessageText", {
    chat_id: query.message.chat.id,
    message_id: query.message.message_id,
    text: startText(query.from),
    parse_mode: "HTML",
    reply_markup: startButtons(await botUsername(env)),
  });
  await remember(env, "users", query.from.id);
}

async function hasJoinedChannel(userId, env) {
  if (!env.CHID) return true;
  const member = await telegram(env, "getChatMember", { chat_id: env.CHID, user_id: userId });
  if (!member.ok) {
    // Usually means the bot is not an admin in that channel. Don't lock everyone out.
    console.log("Channel check failed:", member.description);
    return true;
  }
  const { status, is_member } = member.result;
  return !(status === "left" || status === "kicked" || (status === "restricted" && !is_member));
}

function startText(user) {
  return `<b>🦊 Hello ${mention(user)}!\nI'm Approved Your Request Now You Are In Our Member in Channel / Group.. Check It 🤩.\n\n<i>${POWERED_BY}</i></b>`;
}

function startButtons(username) {
  return {
    inline_keyboard: [
      [
        { text: "📺 Movie 📺", url: CHANNEL_LINK },
        { text: "🎬 Channel 🎭", url: CHANNEL_LINK },
      ],
      [{ text: "➕ Add me to your Chat ➕", url: `https://t.me/${username}?startgroup=true` }],
    ],
  };
}

async function stats(message, env) {
  const row = await env.DB.prepare(
    "SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM chats) AS chats",
  ).first();
  await telegram(env, "sendMessage", {
    chat_id: message.chat.id,
    text: `🍀 Chats Stats 🍀\n🙋‍♂️ Users : ${row.users}\n👥 Groups : ${row.chats}\n🚧 Total users & groups : ${row.users + row.chats}`,
  });
}

// ---- Broadcasts ----

async function startBroadcast(message, method, env) {
  if (!message.reply_to_message) {
    await telegram(env, "sendMessage", {
      chat_id: message.chat.id,
      text: "Reply to the message you want to send with this command.",
    });
    return;
  }
  const status = await telegram(env, "sendMessage", {
    chat_id: message.chat.id,
    text: `⚡️ Processing... About ${BROADCAST_BATCH} people get it each minute. I'll show the result here.`,
  });
  await env.DB.prepare(
    "INSERT INTO broadcasts (method, chat_id, message_id, status_message_id) VALUES (?, ?, ?, ?)",
  ).bind(method, message.chat.id, message.reply_to_message.message_id, status.result?.message_id ?? null).run();
}

async function continueBroadcast(env) {
  const job = await env.DB.prepare("SELECT * FROM broadcasts WHERE done = 0 ORDER BY id LIMIT 1").first();
  if (!job) return;
  const { results } = await env.DB.prepare(
    "SELECT user_id FROM users WHERE user_id > ? ORDER BY user_id LIMIT ?",
  ).bind(job.last_user, BROADCAST_BATCH).all();

  // Move the bookmark before sending, so a run that is cut short never sends
  // the same message twice.
  let lastUser = results.at(-1)?.user_id ?? job.last_user;
  await env.DB.prepare("UPDATE broadcasts SET last_user = ? WHERE id = ?").bind(lastUser, job.id).run();

  let done = results.length < BROADCAST_BATCH;
  let previous = job.last_user;
  const gone = [];
  for (const { user_id } of results) {
    const sent = await telegram(env, job.method, {
      chat_id: user_id,
      from_chat_id: job.chat_id,
      message_id: job.message_id,
    });
    if (sent.error_code === 429) {
      // Telegram asked us to slow down: carry on from this person next minute.
      lastUser = previous;
      done = false;
      break;
    }
    if (sent.ok) job.success++;
    else if (/deactivated/i.test(sent.description)) {
      job.deactivated++;
      gone.push(user_id);
    } else if (/blocked/i.test(sent.description)) job.blocked++;
    else job.failed++;
    previous = user_id;
  }

  await env.DB.batch([
    env.DB.prepare(
      "UPDATE broadcasts SET last_user = ?, success = ?, failed = ?, blocked = ?, deactivated = ?, done = ? WHERE id = ?",
    ).bind(lastUser, job.success, job.failed, job.blocked, job.deactivated, done ? 1 : 0, job.id),
    ...gone.map((id) => env.DB.prepare("DELETE FROM users WHERE user_id = ?").bind(id)),
  ]);

  if (done) {
    const text = `✅ Successful to ${job.success} users.\n❌ Failed to ${job.failed} users.\n👾 Found ${job.blocked} Blocked users\n👻 Found ${job.deactivated} Deactivated users.`;
    await telegram(env, job.status_message_id ? "editMessageText" : "sendMessage", {
      chat_id: job.chat_id,
      ...(job.status_message_id && { message_id: job.status_message_id }),
      text,
    });
  }
}

// ---- Helpers ----

// If the picture or video link has stopped working, the text is still sent.
async function sendMedia(env, method, field, link, chatId, caption, replyMarkup) {
  const common = { chat_id: chatId, parse_mode: "HTML", reply_markup: replyMarkup };
  const sent = await telegram(env, method, { ...common, [field]: link, caption });
  if (sent.ok || sent.error_code !== 400) return sent;
  return telegram(env, "sendMessage", { ...common, text: caption });
}

// Saving is extra: a database problem must never stop requests being accepted.
async function remember(env, table, id) {
  const column = table === "users" ? "user_id" : "chat_id";
  try {
    await env.DB.prepare(`INSERT OR IGNORE INTO ${table} (${column}) VALUES (?)`).bind(id).run();
  } catch (error) {
    console.log("Not saved:", error.message);
  }
}

async function botUsername(env) {
  return (await env.DB.prepare("SELECT value FROM settings WHERE name = 'username'").first()).value;
}

function mention(user) {
  return `<a href="tg://user?id=${user.id}">${escapeHtml(user.first_name)}</a>`;
}

function escapeHtml(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

async function telegram(env, method, body) {
  try {
    const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return await response.json();
  } catch {
    return { ok: false, error_code: 500, description: "Could not reach Telegram" };
  }
}

async function webhookSecret(env) {
  const data = new TextEncoder().encode(`${env.SETUP_KEY}:${env.BOT_TOKEN}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
