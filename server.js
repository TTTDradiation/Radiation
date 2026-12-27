require("dotenv").config();

const express = require("express");
const path = require("path");
const crypto = require("crypto");
const Database = require("better-sqlite3");
const { Telegraf, Markup } = require("telegraf");

const { MAIN_BOT_TOKEN, SUPPORT_BOT_TOKEN, WEBAPP_URL, ADMIN_ID, PORT = 3000 } = process.env;
if (!MAIN_BOT_TOKEN || !SUPPORT_BOT_TOKEN || !WEBAPP_URL || !ADMIN_ID) {
  console.error("Заполни .env по примеру в .env.example");
  process.exit(1);
}
const adminId = Number(ADMIN_ID);
if (!Number.isSafeInteger(adminId)) throw new Error("ADMIN_ID должен быть числовым Telegram ID.");

const db = new Database("game.sqlite");
db.pragma("journal_mode = WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS players (
  telegram_id TEXT PRIMARY KEY,
  username TEXT,
  first_name TEXT,
  coins INTEGER NOT NULL DEFAULT 100,
  level INTEGER NOT NULL DEFAULT 1,
  upgrade_power INTEGER NOT NULL DEFAULT 1,
  case_count INTEGER NOT NULL DEFAULT 0,
  mine_level INTEGER NOT NULL DEFAULT 1,
  mine_progress INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS inventory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id TEXT NOT NULL,
  brainrot_key TEXT NOT NULL,
  obtained_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);

const getPlayer = db.prepare("SELECT * FROM players WHERE telegram_id = ?");
const upsertPlayer = db.prepare(`
INSERT INTO players (telegram_id, username, first_name)
VALUES (@id, @username, @first_name)
ON CONFLICT(telegram_id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name
`);
const getInventory = db.prepare(`
SELECT brainrot_key, COUNT(*) AS quantity FROM inventory
WHERE telegram_id = ? GROUP BY brainrot_key ORDER BY brainrot_key
`);

function validateInitData(initData) {
  if (!initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const authDate = Number(params.get("auth_date"));
  if (!authDate || Math.abs(Date.now() / 1000 - authDate) > 86400) return null;

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`).join("\n");
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(MAIN_BOT_TOKEN).digest();
  const calculated = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  const a = Buffer.from(calculated, "hex");
  const b = Buffer.from(hash, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try { return JSON.parse(params.get("user") || "null"); } catch { return null; }
}

const app = express();
app.use(express.json({ limit: "20kb" }));
app.use(express.static(path.join(__dirname, "public")));

function auth(req, res, next) {
  const user = validateInitData(req.get("X-Telegram-Init-Data") || "");
  if (!user?.id) return res.status(401).json({ error: "Открой приложение через Telegram." });
  upsertPlayer.run({ id: String(user.id), username: user.username || null, first_name: user.first_name || "Игрок" });
  req.user = user;
  next();
}
function playerFor(id) { return getPlayer.get(String(id)); }

app.get("/api/state", auth, (req, res) => {
  const p = playerFor(req.user.id);
  res.json({ player: p, inventory: getInventory.all(String(req.user.id)) });
});

// Click upgrade: costs are earned in-game coins, never real money.
app.post("/api/upgrade", auth, (req, res) => {
  const p = playerFor(req.user.id);
  const cost = p.upgrade_power * 25;
  if (p.coins < cost) return res.status(400).json({ error: `Нужно ещё ${cost - p.coins} монет.` });
  db.prepare("UPDATE players SET coins=coins-?, upgrade_power=upgrade_power+1, level=level+1 WHERE telegram_id=?")
    .run(cost, String(req.user.id));
  res.json({ player: playerFor(req.user.id), message: "Апгрейд куплен!" });
});

// Deterministic case: each case has a clearly displayed fixed reward. No paid random drops.
const caseRewards = [
  { key: "noobini", name: "Noobini", rarity: "Common", coins: 15 },
  { key: "cappuccino", name: "Cappuccino", rarity: "Rare", coins: 30 },
  { key: "shark", name: "Pixel Shark", rarity: "Epic", coins: 50 },
  { key: "dragon", name: "Tiny Dragon", rarity: "Legendary", coins: 100 }
];
app.post("/api/case", auth, (req, res) => {
  const id = String(req.user.id);
  const p = playerFor(id);
  const cost = 40;
  if (p.coins < cost) return res.status(400).json({ error: `Кейс стоит ${cost} монет.` });
  const reward = caseRewards[p.case_count % caseRewards.length];
  const tx = db.transaction(() => {
    db.prepare("UPDATE players SET coins=coins-?, case_count=case_count+1 WHERE telegram_id=?").run(cost, id);
    db.prepare("INSERT INTO inventory (telegram_id, brainrot_key) VALUES (?, ?)").run(id, reward.key);
    db.prepare("UPDATE players SET coins=coins+? WHERE telegram_id=?").run(reward.coins, id);
  });
  tx();
  res.json({ reward, player: playerFor(id), inventory: getInventory.all(id) });
});

// Free tap action to earn coins; no staking or wagering.
app.post("/api/earn", auth, (req, res) => {
  const id = String(req.user.id);
  const p = playerFor(id);
  const amount = Math.min(10 * p.upgrade_power, 100);
  db.prepare("UPDATE players SET coins=coins+? WHERE telegram_id=?").run(amount, id);
  res.json({ player: playerFor(id), earned: amount });
});

// Puzzle minefield: fixed layouts and no entry fee / wagering.
const mineBoards = {
  1: { mines: [2, 7], reward: 20 },
  2: { mines: [1, 5, 8], reward: 35 },
  3: { mines: [0, 4, 9], reward: 50 }
};
app.post("/api/mine", auth, (req, res) => {
  const id = String(req.user.id);
  const p = playerFor(id);
  const cell = Number(req.body.cell);
  const board = mineBoards[Math.min(p.mine_level, 3)];
  if (!Number.isInteger(cell) || cell < 0 || cell > 9) return res.status(400).json({ error: "Выбери клетку от 1 до 10." });
  if (board.mines.includes(cell)) {
    db.prepare("UPDATE players SET mine_progress=0, mine_level=1 WHERE telegram_id=?").run(id);
    return res.json({ hitMine: true, player: playerFor(id), message: "Мина! Попробуй уровень заново. Монеты не теряются." });
  }
  const progress = p.mine_progress + 1;
  if (progress >= 3) {
    const reward = board.reward;
    db.prepare("UPDATE players SET coins=coins+?, mine_progress=0, mine_level=CASE WHEN mine_level>=3 THEN 1 ELSE mine_level+1 END WHERE telegram_id=?")
      .run(reward, id);
    return res.json({ cleared: true, reward, player: playerFor(id), message: `Уровень пройден! +${reward} монет.` });
  }
  db.prepare("UPDATE players SET mine_progress=? WHERE telegram_id=?").run(progress, id);
  res.json({ safe: true, progress, player: playerFor(id), message: `Безопасно! Осталось открыть ${3-progress} клетки.` });
});

app.get("/health", (_req, res) => res.send("ok"));

const mainBot = new Telegraf(MAIN_BOT_TOKEN);
mainBot.start((ctx) => ctx.reply(
  "Добро пожаловать в Upgrade Simulator! Здесь тебя ждут апгрейды, кейсы и коллекция.",
  Markup.inlineKeyboard([[Markup.button.webApp("🎮 Играть", WEBAPP_URL)]])
));
mainBot.command("help", (ctx) => ctx.reply("Нажми «Играть», чтобы открыть мини-приложение. Поддержка — отдельный бот проекта."));

const supportBot = new Telegraf(SUPPORT_BOT_TOKEN);
supportBot.start((ctx) => ctx.reply("Это поддержка игры. Напиши одним сообщением, что случилось."));
supportBot.command("id", (ctx) => ctx.reply(`Твой Telegram ID: ${ctx.from.id}`));
supportBot.command("reply", async (ctx) => {
  if (ctx.from.id !== adminId) return ctx.reply("Команда доступна только администрации.");
  const match = ctx.message.text.match(/^\/reply\s+(\d+)\s+([\s\S]+)/);
  if (!match) return ctx.reply("Формат: /reply TELEGRAM_ID текст ответа");
  try {
    await supportBot.telegram.sendMessage(match[1], `Ответ поддержки:\n\n${match[2]}`);
    await ctx.reply("Ответ отправлен.");
  } catch { await ctx.reply("Не удалось отправить ответ. Проверь ID игрока."); }
});
supportBot.on("text", async (ctx) => {
  if (ctx.from.id === adminId) return ctx.reply("Для ответа используй /reply TELEGRAM_ID текст");
  const sender = ctx.from.username ? `@${ctx.from.username}` : (ctx.from.first_name || "Игрок");
  await supportBot.telegram.sendMessage(adminId,
    `Обращение в поддержку\nОт: ${sender}\nID: ${ctx.from.id}\n\n${ctx.message.text}`);
  await ctx.reply("Обращение отправлено администрации.");
});

app.listen(Number(PORT), () => console.log(`HTTP server listening on ${PORT}`));
mainBot.launch().then(() => console.log("Main bot started."));
supportBot.launch().then(() => console.log("Support bot started."));
process.once("SIGINT", () => { mainBot.stop("SIGINT"); supportBot.stop("SIGINT"); db.close(); });
process.once("SIGTERM", () => { mainBot.stop("SIGTERM"); supportBot.stop("SIGTERM"); db.close(); });
