import { readFile } from "node:fs/promises";

function readLocalValues(contents) {
  const values = new Map();
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1].startsWith("#")) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values.set(match[1], value);
  }
  return values;
}

let values;
try {
  values = readLocalValues(await readFile(new URL("../.dev.vars", import.meta.url), "utf8"));
} catch {
  console.error("Could not read .dev.vars. Create it from .dev.vars.example first.");
  process.exit(1);
}

const token = values.get("TELEGRAM_BOT_TOKEN");
if (!token) {
  console.error("TELEGRAM_BOT_TOKEN is missing from .dev.vars.");
  process.exit(1);
}

const commands = [
  ["start", "Start using FUTURE FACTORY"],
  ["help", "View available commands"],
  ["menu", "Open the main menu"],
  ["events", "Browse open forecasts"],
  ["predict", "Submit or update a forecast"],
  ["vote", "Vote on an event"],
  ["results", "View event vote totals"],
  ["initiatives", "Browse community initiatives"],
  ["propose", "Propose an initiative"],
  ["missions", "Browse open missions"],
  ["join", "Join a mission"],
  ["mission_submit", "Submit mission work"],
  ["invite", "Invite a new participant"],
  ["leaderboard", "See top contributors"],
  ["profile", "View your contribution stats"],
  ["points", "View your FP balance"],
  ["myid", "Show your Telegram ID"],
].map(([command, description]) => ({ command, description }));

const description = "Predict emerging futures, influence what matters, and turn useful ideas into projects with a global community.";
const shortDescription = "Predict the future. Influence what matters. Create useful things together.";

async function call(method, body) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error("Telegram rejected a profile update.");
  return result.result;
}

try {
  for (const languageCode of [undefined, "uk"]) {
    const localization = languageCode ? { language_code: languageCode } : {};
    await call("setMyCommands", { commands, ...localization });
    await call("setMyDescription", { description, ...localization });
    await call("setMyShortDescription", { short_description: shortDescription, ...localization });
  }
  const [ukCommands, ukDescription] = await Promise.all([
    call("getMyCommands", { language_code: "uk" }),
    call("getMyDescription", { language_code: "uk" }),
  ]);
  if (ukCommands.length !== commands.length || ukDescription.description !== description) {
    throw new Error("Profile verification failed.");
  }
  console.log("English bot commands and profile descriptions updated for default and Ukrainian-language clients. Token not displayed.");
} catch {
  console.error("Could not update the Telegram bot profile. Check bot access and try again; the token was not displayed.");
  process.exit(1);
}
