import { readFile } from "node:fs/promises";

function readLocalValues(contents) {
  const values = new Map();
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1].startsWith("#")) continue;
    let value = match[2];
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values.set(match[1], value);
  }
  return values;
}

const workerBaseUrl = process.argv[2];
if (!workerBaseUrl) {
  console.error("Вкажи адресу Worker після команди, наприклад: npm run webhook:set -- https://назва.акаунт.workers.dev");
  process.exit(1);
}

let webhookUrl;
try {
  const base = new URL(workerBaseUrl);
  if (base.protocol !== "https:") throw new Error();
  webhookUrl = new URL("/telegram/webhook", base).toString();
} catch {
  console.error("Потрібна коректна HTTPS-адреса Worker.");
  process.exit(1);
}

let contents;
try {
  contents = await readFile(new URL("../.dev.vars", import.meta.url), "utf8");
} catch {
  console.error("Не знайшов .dev.vars у корені проєкту. Створи файл із локальними секретами згідно з README.md.");
  process.exit(1);
}

const values = readLocalValues(contents);
const token = values.get("TELEGRAM_BOT_TOKEN");
const secret = values.get("TELEGRAM_WEBHOOK_SECRET");
if (!token || !secret) {
  console.error("У .dev.vars мають бути задані TELEGRAM_BOT_TOKEN і TELEGRAM_WEBHOOK_SECRET.");
  process.exit(1);
}
if (!/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
  console.error("TELEGRAM_WEBHOOK_SECRET має містити лише латинські літери, цифри, дефіс або підкреслення (до 256 символів).");
  process.exit(1);
}

try {
  const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url: webhookUrl,
      secret_token: secret,
      allowed_updates: ["message", "callback_query"],
    }),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) {
    console.error("Telegram не прийняв адресу webhook. Перевір HTTPS-адресу Worker та налаштування бота.");
    process.exit(1);
  }
  console.log("Webhook налаштовано успішно. Токен не виводився.");
} catch {
  console.error("Не вдалося з’єднатися з Telegram. Перевір підключення до інтернету й спробуй ще раз.");
  process.exit(1);
}
