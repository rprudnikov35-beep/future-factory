interface Env {
  DB: D1Database;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_ADMIN_IDS?: string;
  TELEGRAM_BOT_USERNAME?: string;
  TELEGRAM_CHANNEL_URL?: string;
  TELEGRAM_CHANNEL_ID?: string;
  AI?: WorkersAI;
}

interface TelegramUser {
  id: number;
  is_bot?: boolean;
  username?: string;
  first_name?: string;
  last_name?: string;
  language_code?: string;
}

interface TelegramChat {
  id: number;
}

interface TelegramMessage {
  from?: TelegramUser;
  chat: TelegramChat;
  text?: string;
}

interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  data?: string;
  message?: TelegramMessage;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
  [key: string]: unknown;
}

interface InlineKeyboardButton {
  text: string;
  callback_data: string;
}

interface MessageOptions {
  reply_markup?: { inline_keyboard: InlineKeyboardButton[][] };
}

interface EventRow {
  id: number;
  slug: string;
  title: string;
  description: string | null;
}

interface InitiativeRow {
  slug: string;
  title: string;
  description: string | null;
}

interface MissionRow {
  id: number;
  slug: string;
  title: string;
  description: string | null;
  points_reward: number;
}

interface LeaderboardRow {
  label: string;
  points: number;
  forecasts: number;
}

interface ProfileRow {
  fp: number;
  forecasts: number;
  resolved_forecasts: number;
  average_score: number | null;
  missions_completed: number;
  initiatives_proposed: number;
  successful_invites: number;
}

interface ScheduledPostRow {
  id: number;
  slug: string;
  body: string;
}

interface PredictionDraftRow {
  event_id: number;
  stage: "awaiting_confidence" | "awaiting_custom_confidence" | "awaiting_reason";
  confidence: number | null;
  title: string;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

async function telegramApi<T>(token: string, method: string, body: unknown): Promise<T> {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) throw new Error(`Telegram API request failed (${response.status})`);

  const result = (await response.json()) as { ok: boolean; result: T };
  if (!result.ok) throw new Error("Telegram API rejected the request");
  return result.result;
}

function sendMessage(
  token: string,
  chatId: number,
  text: string,
  options?: MessageOptions,
): Promise<unknown> {
  return telegramApi(token, "sendMessage", { chat_id: chatId, text, ...options });
}

function menuKeyboard(): MessageOptions {
  return {
    reply_markup: {
      inline_keyboard: [
        [
          { text: "🔭 Events & Predictions", callback_data: "events" },
          { text: "💡 Initiatives", callback_data: "initiatives" },
        ],
        [{ text: "🎯 Missions", callback_data: "missions" }],
        [{ text: "📣 Invite someone", callback_data: "invite" }],
        [{ text: "🏆 Leaderboard", callback_data: "leaderboard" }],
        [{ text: "👤 My profile", callback_data: "profile" }],
        [{ text: "⭐ My points", callback_data: "points" }],
      ],
    },
  };
}

async function showInvite(env: Env, token: string, chatId: number, telegramUserId: number): Promise<void> {
  const username = env.TELEGRAM_BOT_USERNAME?.replace(/^@/, "").trim();
  if (!username) {
    await sendMessage(token, chatId, "Invite links are not set up yet. An admin needs to add the bot's public username to the configuration.");
    return;
  }
  const botLink = `https://t.me/${username}?start=ref_${telegramUserId}`;
  const channelLine = env.TELEGRAM_CHANNEL_URL ? `\nChannel: ${env.TELEGRAM_CHANNEL_URL}` : "";
  await sendMessage(
    token,
    chatId,
    `Invite someone who wants to test forecasts and build useful things:\n${botLink}${channelLine}\n\nEarn 10 FP when a new participant makes their first forecast. The reward is one-time; self-referrals and repeat accounts do not count.`,
  );
}

async function showLeaderboard(env: Env, token: string, chatId: number): Promise<void> {
  const result = await env.DB.prepare(`
    SELECT
      CASE WHEN NULLIF(u.username, '') IS NOT NULL THEN '@' || u.username ELSE 'Community member' END AS label,
      SUM(pl.points) AS points,
      (SELECT COUNT(*) FROM predictions p WHERE p.user_id = u.id) AS forecasts
    FROM users u
    JOIN point_ledger pl ON pl.user_id = u.id
    WHERE u.status = 'active' AND u.is_bot = 0
    GROUP BY u.id
    HAVING SUM(pl.points) > 0
    ORDER BY points DESC, forecasts DESC, u.id ASC
    LIMIT 10
  `).all<LeaderboardRow>();
  const leaders = result.results ?? [];
  if (leaders.length === 0) {
    await sendMessage(token, chatId, "The leaderboard is waiting for its first contributor. Make a forecast to get started!", menuKeyboard());
    return;
  }
  const rows = leaders.map((leader, index) =>
    `${index + 1}. ${leader.label} — ${leader.points} FP · ${leader.forecasts} forecast${leader.forecasts === 1 ? "" : "s"}`,
  );
  await sendMessage(token, chatId, `🏆 FUTURE FACTORY leaderboard\n\n${rows.join("\n")}\n\nMake your first forecast with /events.`, menuKeyboard());
}

async function showProfile(
  env: Env,
  token: string,
  chatId: number,
  telegramUserId: number,
): Promise<void> {
  if (chatId !== telegramUserId) {
    await sendMessage(token, chatId, "Open a private chat with the bot to view your profile.");
    return;
  }
  const profile = await env.DB.prepare(`
    SELECT
      COALESCE((SELECT SUM(points) FROM point_ledger WHERE user_id = u.id), 0) AS fp,
      (SELECT COUNT(*) FROM predictions p WHERE p.user_id = u.id) AS forecasts,
      (SELECT COUNT(*) FROM predictions p JOIN event_results r ON r.event_id = p.event_id WHERE p.user_id = u.id) AS resolved_forecasts,
      (SELECT ROUND(AVG(
          50 * (1 - (p.confidence / 100.0 - CASE WHEN lower(r.outcome) = 'yes' THEN 1 ELSE 0 END)
            * (p.confidence / 100.0 - CASE WHEN lower(r.outcome) = 'yes' THEN 1 ELSE 0 END))
        ), 1)
        FROM predictions p JOIN event_results r ON r.event_id = p.event_id
        WHERE p.user_id = u.id AND p.confidence IS NOT NULL AND lower(r.outcome) IN ('yes', 'no')) AS average_score,
      (SELECT COUNT(*) FROM mission_members mm WHERE mm.user_id = u.id AND mm.status = 'approved') AS missions_completed,
      (SELECT COUNT(*) FROM initiatives i WHERE i.created_by = u.id) AS initiatives_proposed,
      (SELECT COUNT(*) FROM referrals ref WHERE ref.inviter_user_id = u.id AND ref.status = 'qualified') AS successful_invites
    FROM users u WHERE u.telegram_user_id = ?
  `).bind(telegramUserId).first<ProfileRow>();
  if (!profile) {
    await sendMessage(token, chatId, "Send /start to create your profile, then try /profile again.");
    return;
  }
  const average = profile.average_score === null ? "—" : `${Number(profile.average_score).toFixed(1)}/50`;
  await sendMessage(token, chatId,
    `👤 Your FUTURE FACTORY profile\n\n⭐ Reputation: ${profile.fp} FP\n🔭 Forecasts: ${profile.forecasts} (${profile.resolved_forecasts} resolved)\n📈 Average forecast score: ${average}\n🎯 Approved missions: ${profile.missions_completed}\n💡 Initiatives proposed: ${profile.initiatives_proposed}\n📣 Successful invites: ${profile.successful_invites}`,
    menuKeyboard(),
  );
}

async function publishScheduledPost(env: Env): Promise<void> {
  const channelId = env.TELEGRAM_CHANNEL_ID;
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!channelId || !token) return;

  const post = await env.DB.prepare(`
    SELECT id, slug, body
    FROM scheduled_posts
    WHERE cancelled_at IS NULL AND (
      (status = 'scheduled' AND scheduled_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       OR (status = 'publishing' AND last_attempt_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 minutes'))
    )
    ORDER BY scheduled_at, id
    LIMIT 1
  `).first<ScheduledPostRow>();
  if (!post) return;

  const claimed = await env.DB.prepare(`
    UPDATE scheduled_posts
    SET status = 'publishing', attempts = attempts + 1,
        last_attempt_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), last_error = NULL
    WHERE id = ? AND cancelled_at IS NULL AND (
      status = 'scheduled' OR
      (status = 'publishing' AND last_attempt_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 minutes'))
    )
  `).bind(post.id).run();
  if (claimed.meta.changes === 0) return;

  try {
    const sent = await telegramApi<{ message_id: number }>(token, "sendMessage", {
      chat_id: channelId,
      text: post.body,
      disable_web_page_preview: true,
    });
    await env.DB.prepare(`
      UPDATE scheduled_posts
      SET status = 'published', published_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          telegram_message_id = ?, last_error = NULL
      WHERE id = ? AND status = 'publishing' AND cancelled_at IS NULL
    `).bind(String(sent.message_id), post.id).run();
  } catch {
    await env.DB.prepare(`
      UPDATE scheduled_posts
      SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'scheduled' END,
          last_error = 'telegram_publish_failed'
      WHERE id = ? AND status = 'publishing' AND cancelled_at IS NULL
    `).bind(post.id).run();
    console.error("Scheduled channel post failed", post.slug);
  }
}

async function recordReferral(env: Env, telegramUserId: number, startPayload: string | undefined): Promise<void> {
  const match = startPayload?.match(/^ref_([1-9]\d{0,18})$/);
  if (!match) return;
  const inviterTelegramId = Number(match[1]);
  if (!Number.isSafeInteger(inviterTelegramId) || inviterTelegramId === telegramUserId) return;
  await env.DB.prepare(`
    INSERT OR IGNORE INTO referrals (inviter_user_id, invited_user_id)
    SELECT inviter.id, invited.id
    FROM users inviter, users invited
    WHERE inviter.telegram_user_id = ? AND invited.telegram_user_id = ?
      AND inviter.id <> invited.id
      AND julianday(invited.created_at) >= julianday('now', '-5 minutes')
  `).bind(inviterTelegramId, telegramUserId).run();
}

async function showEvents(env: Env, token: string, chatId: number): Promise<void> {
  const result = await env.DB.prepare(
    "SELECT id, slug, title, description FROM events WHERE status = 'open' AND (closes_at IS NULL OR closes_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) ORDER BY starts_at IS NULL, starts_at LIMIT 10",
  ).all<EventRow>();
  const events = result.results ?? [];

  if (events.length === 0) {
    await sendMessage(token, chatId, "There are no open events right now. Check back soon.", menuKeyboard());
    return;
  }

  const keyboard = events.map((event) => [
    { text: event.title.slice(0, 60), callback_data: `event:${event.id}` },
  ]);
  keyboard.push([{ text: "↩️ Main menu", callback_data: "menu" }]);
  await sendMessage(token, chatId, "Open events — choose one to review and forecast:", {
    reply_markup: { inline_keyboard: keyboard },
  });
}

async function showEvent(env: Env, token: string, chatId: number, eventId: number): Promise<void> {
  const event = await env.DB.prepare(
    "SELECT id, slug, title, description FROM events WHERE id = ? AND status = 'open' AND (closes_at IS NULL OR closes_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
  )
    .bind(eventId)
    .first<EventRow>();

  if (!event) {
    await sendMessage(token, chatId, "This event is unavailable or closed.", menuKeyboard());
    return;
  }

  const description = event.description ? `\n\n${event.description}` : "";
  const keyboard: InlineKeyboardButton[][] = [
    [0, 10, 20, 30, 40].map((value) => ({ text: `${value}%`, callback_data: `forecast_confidence:${event.id}:${value}` })),
    [50, 60, 70, 80, 90, 100].map((value) => ({ text: `${value}%`, callback_data: `forecast_confidence:${event.id}:${value}` })),
    [{ text: "✏️ Enter another probability", callback_data: `forecast_custom:${event.id}` }],
    [{ text: "↩️ Back to events", callback_data: "events" }],
  ];
  await sendMessage(token, chatId,
    `${event.title}${description}\n\nHow likely is this outcome? Choose a probability, or enter your own number from 0 to 100. You can add a short reason on the next step.`,
    { reply_markup: { inline_keyboard: keyboard } },
  );
}

async function showEventBySlug(env: Env, token: string, chatId: number, slug: string): Promise<void> {
  const event = await env.DB.prepare(
    "SELECT id FROM events WHERE slug = ? AND status = 'open' AND (closes_at IS NULL OR closes_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
  ).bind(slug).first<{ id: number }>();
  if (!event) {
    await sendMessage(token, chatId, "That forecast is unavailable or closed. Choose from the current open forecasts:", menuKeyboard());
    return;
  }
  await showEvent(env, token, chatId, event.id);
}

async function showInitiatives(env: Env, token: string, chatId: number): Promise<void> {
  const result = await env.DB.prepare(
    "SELECT slug, title, description FROM initiatives WHERE status IN ('approved', 'active') ORDER BY created_at DESC LIMIT 5",
  ).all<InitiativeRow>();
  const initiatives = result.results ?? [];

  if (initiatives.length === 0) {
    await sendMessage(token, chatId, "There are no published initiatives yet.", menuKeyboard());
    return;
  }

  const text = initiatives
    .map((initiative, index) => {
      const description = initiative.description ? `\n${initiative.description.slice(0, 500)}` : "";
      return `${index + 1}. ${initiative.title}${description}`;
    })
    .join("\n\n");
  await sendMessage(token, chatId, `Community initiatives:\n\n${text}`, menuKeyboard());
}

async function showMissions(env: Env, token: string, chatId: number): Promise<void> {
  const result = await env.DB.prepare(
    "SELECT id, slug, title, description, points_reward FROM missions WHERE status = 'open' ORDER BY created_at DESC LIMIT 10",
  ).all<MissionRow>();
  const missions = result.results ?? [];

  if (missions.length === 0) {
    await sendMessage(token, chatId, "There are no open missions right now. Check back soon.", menuKeyboard());
    return;
  }

  const keyboard = missions.map((mission) => [
    { text: `${mission.title.slice(0, 48)} · ${mission.points_reward} ⭐`, callback_data: `mission:${mission.id}` },
  ]);
  keyboard.push([{ text: "↩️ Main menu", callback_data: "menu" }]);
  await sendMessage(token, chatId, "Open missions — choose one to view the details:", {
    reply_markup: { inline_keyboard: keyboard },
  });
}

async function showMission(env: Env, token: string, chatId: number, missionId: number): Promise<void> {
  const mission = await env.DB.prepare(
    "SELECT id, slug, title, description, points_reward FROM missions WHERE id = ? AND status = 'open'",
  )
    .bind(missionId)
    .first<MissionRow>();
  if (!mission) {
    await sendMessage(token, chatId, "This mission is unavailable or closed.", menuKeyboard());
    return;
  }

  const description = mission.description ? `\n\n${mission.description}` : "";
  await sendMessage(token, chatId, `${mission.title}${description}\n\nReward: ${mission.points_reward} FP.`, {
    reply_markup: {
      inline_keyboard: [
        [{ text: "Join mission", callback_data: `join_mission:${mission.id}` }],
        [{ text: "↩️ Back to missions", callback_data: "missions" }],
      ],
    },
  });
}

async function joinMission(
  env: Env,
  token: string,
  chatId: number,
  telegramUserId: number,
  missionId: number,
): Promise<void> {
  const mission = await env.DB.prepare(
    "SELECT id, slug, title FROM missions WHERE id = ? AND status = 'open'",
  )
    .bind(missionId)
    .first<{ id: number; slug: string; title: string }>();
  if (!mission) {
    await sendMessage(token, chatId, "This mission is unavailable or closed.");
    return;
  }

  const user = await env.DB.prepare("SELECT id FROM users WHERE telegram_user_id = ?")
    .bind(telegramUserId)
    .first<{ id: number }>();
  if (!user) {
    await sendMessage(token, chatId, "Send /start to create your profile, then try again.");
    return;
  }

  const joined = await env.DB.prepare(
    "INSERT OR IGNORE INTO mission_members (mission_id, user_id) VALUES (?, ?)",
  )
    .bind(mission.id, user.id)
    .run();
  if (joined.meta.changes === 0) {
    await sendMessage(token, chatId, `You have already joined “${mission.title}”.`);
    return;
  }

  await sendMessage(
    token,
    chatId,
    `You joined “${mission.title}” ✅\nWhen you finish, submit:\n/mission_submit ${mission.slug} | brief description of your result`,
  );
}

async function submitMission(
  env: Env,
  token: string,
  chatId: number,
  telegramUserId: number,
  text: string,
): Promise<void> {
  const parts = text.slice(text.indexOf(" ") + 1).split("|");
  const slug = parts.shift()?.trim();
  const submission = parts.join("|").trim();
  if (!slug || !submission) {
    await sendMessage(token, chatId, "Format:\n/mission_submit mission-slug | what you accomplished");
    return;
  }
  if (submission.length > 2000) {
    await sendMessage(token, chatId, "Please shorten your submission to 2,000 characters and try again.");
    return;
  }

  const member = await env.DB.prepare(`
    SELECT mm.id, mm.status, mm.user_id, m.id AS mission_id, m.title, m.points_reward
    FROM mission_members mm
    JOIN missions m ON m.id = mm.mission_id
    JOIN users u ON u.id = mm.user_id
    WHERE m.slug = ? AND u.telegram_user_id = ? AND m.status = 'open'
  `)
    .bind(slug, telegramUserId)
    .first<{ id: number; status: string; user_id: number; mission_id: number; title: string; points_reward: number }>();
  if (!member) {
    await sendMessage(token, chatId, "You are not registered for this mission. Join it first with /missions.");
    return;
  }
  if (member.status === "approved") {
    await sendMessage(token, chatId, "This mission has already been approved. Thank you for contributing!");
    return;
  }
  if (member.status === "submitted") {
    await sendMessage(token, chatId, "Your submission is already in the review queue.");
    return;
  }
  if (member.status !== "joined" && member.status !== "rejected") {
    await sendMessage(token, chatId, "This mission is not accepting a submission in its current state.");
    return;
  }

  if (slug === "founding-signal") {
    const hasForecast = /forecast\s*:/i.test(submission);
    const hasCounterargument = /counterargument\s*:/i.test(submission);
    if (submission.length < 120 || !hasForecast || !hasCounterargument) {
      await sendMessage(token, chatId,
        "To qualify for the automatic 20 FP reward, submit at least 120 characters and include both labeled sections:\n\nForecast: your event, probability, and reason.\nCounterargument: the strongest reason your forecast could be wrong.\n\nTry /mission_submit founding-signal | Forecast: ... Counterargument: ...");
      return;
    }
    await env.DB.batch([
      env.DB.prepare(`
        UPDATE mission_members
        SET status = 'approved', submission_text = ?,
            completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ? AND status IN ('joined', 'rejected')
      `).bind(submission, member.id),
      env.DB.prepare(`
        INSERT OR IGNORE INTO point_ledger
          (user_id, points, reason, reference_type, reference_id, idempotency_key)
        VALUES (?, ?, 'mission_completed_auto', 'mission', ?, ?)
      `).bind(member.user_id, member.points_reward, member.mission_id,
        `mission:${member.mission_id}:user:${member.user_id}`),
      env.DB.prepare(`
        INSERT INTO audit_logs (action, entity_type, entity_id, details_json)
        VALUES ('mission.auto_approved', 'mission_member', ?, ?)
      `).bind(member.id, JSON.stringify({ mission_id: member.mission_id, user_id: member.user_id, rule: "founding_signal_format_v1" })),
    ]);
    await sendMessage(token, chatId,
      `Your FOUNDING SIGNAL submission passed the automatic checks. ${member.points_reward} FP credited ⭐\nThank you for contributing!`);
    return;
  }

  await env.DB.prepare(
    "UPDATE mission_members SET status = 'submitted', submission_text = ?, completed_at = NULL WHERE id = ?",
  )
    .bind(submission, member.id)
    .run();
  await sendMessage(token, chatId, `Your submission for “${member.title}” has been sent for review ✅`);
}

async function savePrediction(
  env: Env,
  token: string,
  chatId: number,
  telegramUserId: number,
  text: string,
): Promise<void> {
  const match = text.match(/^\/predict(?:@\w+)?\s+(\S+)\s*\|\s*(\d{1,3})\s*\|\s*([\s\S]+)$/i);
  if (!match) {
    await sendMessage(token, chatId, "Forecast format:\n/predict event-slug | 0–100 | rationale\n\nExample: /predict ai-ceo-2028 | 70 | Likely because...");
    return;
  }

  const [, slug, confidenceText, prediction] = match;
  const confidence = Number(confidenceText);
  if (confidence < 0 || confidence > 100) {
    await sendMessage(token, chatId, "Probability must be between 0 and 100.");
    return;
  }
  if (prediction.trim().length > 1200) {
    await sendMessage(token, chatId, "Please shorten your forecast to 1,200 characters and try again.");
    return;
  }
  const event = await env.DB.prepare(
    "SELECT id FROM events WHERE slug = ? AND status = 'open' AND (closes_at IS NULL OR closes_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
  )
    .bind(slug)
    .first<{ id: number }>();

  if (!event) {
    await sendMessage(token, chatId, "I couldn't find an open event with that slug. Check /events for the available events.");
    return;
  }

  const user = await env.DB.prepare("SELECT id FROM users WHERE telegram_user_id = ?")
    .bind(telegramUserId)
    .first<{ id: number }>();

  if (!user) {
    await sendMessage(token, chatId, "I couldn't find your profile. Send /start and try again.");
    return;
  }

  const firstForecast = await storePrediction(env, event.id, user.id, confidence, prediction.trim());
  await sendMessage(token, chatId, `Forecast saved: ${confidence}% ✅${firstForecast ? "\nFirst forecast: +5 FP." : ""}\nYou can update it until the event closes.`, menuKeyboard());
}

async function storePrediction(
  env: Env,
  eventId: number,
  userId: number,
  confidence: number,
  rationale: string,
): Promise<boolean> {
  const priorForecast = await env.DB.prepare(
    "SELECT id FROM predictions WHERE user_id = ? LIMIT 1",
  ).bind(userId).first<{ id: number }>();
  const statements = [env.DB.prepare(`
    INSERT INTO predictions (event_id, user_id, prediction, confidence)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(event_id, user_id) DO UPDATE SET
      prediction = excluded.prediction,
      confidence = excluded.confidence,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  `).bind(eventId, userId, rationale || "No rationale provided.", confidence)];

  if (!priorForecast) statements.push(env.DB.prepare(`
    INSERT OR IGNORE INTO point_ledger (user_id, points, reason, reference_type, reference_id, idempotency_key)
    VALUES (?, 5, 'first_prediction', 'event', ?, ?)
  `)
    .bind(userId, eventId, `prediction:first:${userId}`));
  if (!priorForecast) {
    statements.push(env.DB.prepare(`
      UPDATE referrals SET status = 'qualified', qualified_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE invited_user_id = ? AND status = 'pending'
    `).bind(userId));
    statements.push(env.DB.prepare(`
      INSERT OR IGNORE INTO point_ledger (user_id, points, reason, reference_type, reference_id, idempotency_key)
      SELECT inviter_user_id, 10, 'active_referral', 'referral', id, 'referral:active:' || invited_user_id
      FROM referrals WHERE invited_user_id = ? AND status = 'qualified'
    `).bind(userId));
  }
  await env.DB.batch(statements);
  return !priorForecast;
}

async function openForecastDraft(
  env: Env,
  token: string,
  chatId: number,
  telegramUserId: number,
  eventId: number,
  stage: "awaiting_confidence" | "awaiting_custom_confidence",
): Promise<boolean> {
  const event = await env.DB.prepare(
    "SELECT id FROM events WHERE id = ? AND status = 'open' AND (closes_at IS NULL OR closes_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
  ).bind(eventId).first<{ id: number }>();
  const user = await env.DB.prepare("SELECT id FROM users WHERE telegram_user_id = ?")
    .bind(telegramUserId).first<{ id: number }>();
  if (!event || !user) {
    await sendMessage(token, chatId, event ? "Send /start to create your profile, then try again." : "This event is unavailable or closed.", menuKeyboard());
    return false;
  }
  await env.DB.prepare(`
    INSERT INTO prediction_drafts (user_id, event_id, stage, confidence)
    VALUES (?, ?, ?, NULL)
    ON CONFLICT(user_id) DO UPDATE SET
      event_id = excluded.event_id, stage = excluded.stage, confidence = NULL,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  `).bind(user.id, event.id, stage).run();
  if (stage === "awaiting_custom_confidence") {
    await sendMessage(token, chatId, "Type one whole-number probability from 0 to 100 (for example: 67).", {
      reply_markup: { inline_keyboard: [[{ text: "Cancel forecast", callback_data: "forecast_cancel" }]] },
    });
  }
  return true;
}

async function promptForRationale(env: Env, token: string, chatId: number, telegramUserId: number, eventId: number, confidence: number): Promise<void> {
  const user = await env.DB.prepare("SELECT id FROM users WHERE telegram_user_id = ?")
    .bind(telegramUserId).first<{ id: number }>();
  if (!user) return;
  await env.DB.prepare(`
    UPDATE prediction_drafts SET stage = 'awaiting_reason', confidence = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE user_id = ? AND event_id = ?
  `).bind(confidence, user.id, eventId).run();
  await sendMessage(token, chatId, `Your probability: ${confidence}%. Add a short reason, or submit without one.`, {
    reply_markup: { inline_keyboard: [
      [{ text: "✅ Submit without a reason", callback_data: "forecast_submit" }],
      [{ text: "✏️ Add a reason", callback_data: "forecast_reason" }],
      [{ text: "Cancel forecast", callback_data: "forecast_cancel" }],
    ] },
  });
}

async function completeForecastDraft(env: Env, token: string, chatId: number, telegramUserId: number, rationale = ""): Promise<void> {
  const draft = await env.DB.prepare(`
    SELECT d.event_id, d.stage, d.confidence, e.title
    FROM prediction_drafts d JOIN users u ON u.id = d.user_id JOIN events e ON e.id = d.event_id
    WHERE u.telegram_user_id = ? AND d.stage = 'awaiting_reason' AND e.status = 'open'
      AND (e.closes_at IS NULL OR e.closes_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  `).bind(telegramUserId).first<PredictionDraftRow>();
  if (!draft || draft.confidence === null) {
    await env.DB.prepare("DELETE FROM prediction_drafts WHERE user_id = (SELECT id FROM users WHERE telegram_user_id = ?)")
      .bind(telegramUserId).run();
    await sendMessage(token, chatId, "That forecast is no longer available. Choose an open event to start again.", menuKeyboard());
    return;
  }
  if (rationale.length > 1200) {
    await sendMessage(token, chatId, "Please keep the reason under 1,200 characters, or use the submit-without-reason button.");
    return;
  }
  const user = await env.DB.prepare("SELECT id FROM users WHERE telegram_user_id = ?")
    .bind(telegramUserId).first<{ id: number }>();
  if (!user) return;
  const firstForecast = await storePrediction(env, draft.event_id, user.id, draft.confidence, rationale.trim());
  await env.DB.prepare("DELETE FROM prediction_drafts WHERE user_id = ?").bind(user.id).run();
  await sendMessage(token, chatId, `Forecast saved for “${draft.title}”: ${draft.confidence}% ✅${firstForecast ? "\nFirst forecast: +5 FP." : ""}\nYou can update it until the event closes.`, menuKeyboard());
}

async function handleForecastDraftText(env: Env, token: string, chatId: number, telegramUserId: number, text: string): Promise<boolean> {
  const draft = await env.DB.prepare(`
    SELECT d.event_id, d.stage, d.confidence, e.title
    FROM prediction_drafts d JOIN users u ON u.id = d.user_id JOIN events e ON e.id = d.event_id
    WHERE u.telegram_user_id = ?
  `).bind(telegramUserId).first<PredictionDraftRow>();
  if (!draft) return false;
  if (draft.stage === "awaiting_custom_confidence") {
    const value = text.trim();
    if (!/^\d{1,3}$/.test(value) || Number(value) > 100) {
      await sendMessage(token, chatId, "Enter a whole number from 0 to 100, for example 67.");
      return true;
    }
    await promptForRationale(env, token, chatId, telegramUserId, draft.event_id, Number(value));
    return true;
  }
  if (draft.stage === "awaiting_reason") {
    await completeForecastDraft(env, token, chatId, telegramUserId, text.trim());
    return true;
  }
  return false;
}

async function recordVote(
  env: Env,
  token: string,
  chatId: number,
  telegramUserId: number,
  text: string,
): Promise<void> {
  const [slug, ...choiceParts] = text.slice(text.indexOf(" ") + 1).split("|").map((part) => part.trim());
  const choice = choiceParts.join(" | ");
  if (!slug || !choice) {
    await sendMessage(token, chatId, "Format:\n/vote event-slug | your choice");
    return;
  }
  if (choice.length > 500) {
    await sendMessage(token, chatId, "Please shorten your vote to 500 characters and try again.");
    return;
  }

  const event = await env.DB.prepare("SELECT id, title FROM events WHERE slug = ? AND status = 'open' AND (closes_at IS NULL OR closes_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))")
    .bind(slug)
    .first<{ id: number; title: string }>();
  if (!event) {
    await sendMessage(token, chatId, "I couldn't find an open event with that slug.");
    return;
  }
  const user = await env.DB.prepare("SELECT id FROM users WHERE telegram_user_id = ?")
    .bind(telegramUserId)
    .first<{ id: number }>();
  if (!user) {
    await sendMessage(token, chatId, "Send /start to create your profile, then try again.");
    return;
  }

  await env.DB.prepare(`
    INSERT INTO votes (event_id, user_id, choice) VALUES (?, ?, ?)
    ON CONFLICT(event_id, user_id) DO UPDATE SET
      choice = excluded.choice,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  `)
    .bind(event.id, user.id, choice)
    .run();
  await sendMessage(token, chatId, `Your choice for “${event.title}” has been saved ✅ You can update it with /vote.`);
}

async function showVoteResults(env: Env, token: string, chatId: number, text: string): Promise<void> {
  const slug = text.trim().split(/\s+/, 2)[1];
  if (!slug) {
    await sendMessage(token, chatId, "Format: /results event-slug");
    return;
  }
  const event = await env.DB.prepare("SELECT id, title FROM events WHERE slug = ?")
    .bind(slug)
    .first<{ id: number; title: string }>();
  if (!event) {
    await sendMessage(token, chatId, "I couldn't find an event with that slug.");
    return;
  }
  const result = await env.DB.prepare(`
    SELECT choice, COUNT(*) AS votes
    FROM votes
    WHERE event_id = ?
    GROUP BY choice
    ORDER BY votes DESC, choice
    LIMIT 5
  `)
    .bind(event.id)
    .all<{ choice: string; votes: number }>();
  const choices = result.results ?? [];
  if (choices.length === 0) {
    await sendMessage(token, chatId, `There are no votes for “${event.title}” yet.`);
    return;
  }
  const summary = choices.map((choice) => `• ${choice.choice.slice(0, 200)} — ${choice.votes}`).join("\n");
  await sendMessage(token, chatId, `Votes for “${event.title}” (showing up to 10 choices):\n${summary}`);
}

async function proposeInitiative(
  env: Env,
  token: string,
  chatId: number,
  telegramUserId: number,
  text: string,
): Promise<void> {
  const entry = parseAdminEntry(text);
  if (!entry) {
    await sendMessage(token, chatId, "Format:\n/propose slug | title | description\n\nUse lowercase Latin letters, numbers, and hyphens for the slug.");
    return;
  }
  const existing = await env.DB.prepare("SELECT id FROM initiatives WHERE slug = ?")
    .bind(entry.slug)
    .first<{ id: number }>();
  if (existing) {
    await sendMessage(token, chatId, "That slug is already in use. Choose another one.");
    return;
  }
  const user = await env.DB.prepare("SELECT id FROM users WHERE telegram_user_id = ?")
    .bind(telegramUserId)
    .first<{ id: number }>();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO initiatives (slug, title, description, status, created_by) VALUES (?, ?, ?, 'proposed', ?)",
    ).bind(entry.slug, entry.title, entry.description, user?.id ?? null),
    env.DB.prepare(
      "INSERT INTO audit_logs (actor_user_id, action, entity_type, details_json) VALUES (?, 'initiative.proposed', 'initiative', ?)",
    ).bind(user?.id ?? null, JSON.stringify({ slug: entry.slug, title: entry.title })),
  ]);
  await sendMessage(token, chatId, `Your idea “${entry.title}” has been sent to the admins for review ✅`);
}

function isAdmin(env: Env, telegramUserId: number, chatId: number): boolean {
  const adminIds = (env.TELEGRAM_ADMIN_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  // Keep moderation and review commands out of group chats.
  return chatId === telegramUserId && adminIds.includes(String(telegramUserId));
}

async function showAdminStats(
  env: Env,
  token: string,
  chatId: number,
  telegramUserId: number,
): Promise<void> {
  if (!isAdmin(env, telegramUserId, chatId)) {
    await sendMessage(token, chatId, "This command is for admins only.");
    return;
  }

  const stats = await env.DB.prepare(`
    SELECT
      (SELECT COUNT(*) FROM users WHERE status = 'active') AS users_total,
      (SELECT COUNT(*) FROM users WHERE status = 'active' AND created_at >= datetime('now', '-7 days')) AS users_7d,
      (SELECT COUNT(*) FROM predictions) AS forecasts_total,
      (SELECT COUNT(*) FROM events WHERE status = 'open') AS events_open,
      (SELECT COUNT(*) FROM mission_members WHERE status = 'submitted') AS submissions_pending,
      (SELECT COUNT(*) FROM referrals WHERE status = 'qualified') AS referrals_qualified,
      (SELECT COUNT(*) FROM scheduled_posts WHERE status = 'scheduled' AND cancelled_at IS NULL) AS posts_scheduled,
      (SELECT COUNT(*) FROM scheduled_posts WHERE status = 'failed') AS posts_failed
  `).first<{
    users_total: number;
    users_7d: number;
    forecasts_total: number;
    events_open: number;
    submissions_pending: number;
    referrals_qualified: number;
    posts_scheduled: number;
    posts_failed: number;
  }>();

  let channelMembers = "unavailable";
  if (env.TELEGRAM_CHANNEL_ID) {
    try {
      const count = await telegramApi<number>(token, "getChatMemberCount", { chat_id: env.TELEGRAM_CHANNEL_ID });
      channelMembers = String(count);
    } catch {
      // A channel count failure should not hide the database dashboard.
    }
  }

  await sendMessage(token, chatId,
    `FUTURE FACTORY — Admin dashboard\n\n` +
    `Channel members: ${channelMembers}\n` +
    `Active users: ${stats?.users_total ?? 0} (+${stats?.users_7d ?? 0} in 7 days)\n` +
    `Forecasts: ${stats?.forecasts_total ?? 0}\n` +
    `Open events: ${stats?.events_open ?? 0}\n` +
    `Pending mission submissions: ${stats?.submissions_pending ?? 0}\n` +
    `Qualified referrals: ${stats?.referrals_qualified ?? 0}\n` +
    `Scheduled posts: ${stats?.posts_scheduled ?? 0}\n` +
    `Failed posts: ${stats?.posts_failed ?? 0}\n\n` +
    `Use /admin_help to manage events, initiatives, and missions.`);
}

async function showPostQueue(env: Env, token: string, chatId: number, telegramUserId: number): Promise<void> {
  if (!isAdmin(env, telegramUserId, chatId)) {
    await sendMessage(token, chatId, "This command is for admins only.");
    return;
  }
  const posts = await env.DB.prepare(`
    SELECT slug, status, scheduled_at, attempts, last_error
    FROM scheduled_posts
    WHERE cancelled_at IS NULL AND status IN ('scheduled', 'failed', 'publishing')
    ORDER BY scheduled_at ASC
    LIMIT 10
  `).all<{ slug: string; status: string; scheduled_at: string; attempts: number; last_error: string | null }>();
  const rows = posts.results ?? [];
  if (!rows.length) {
    await sendMessage(token, chatId, "The channel publishing queue is empty.");
    return;
  }
  const items = rows.map((post) => {
    const time = post.scheduled_at.replace("T", " ").replace(/Z$/, " UTC");
    const error = post.last_error ? ` — ${post.last_error.slice(0, 100)}` : "";
    return `• ${post.slug} — ${post.status} — ${time} (attempts: ${post.attempts})${error}`;
  });
  await sendMessage(token, chatId, `Channel queue (up to 10 posts):\n\n${items.join("\n")}\n\nUse /post_cancel slug to cancel a scheduled post or /post_retry slug to retry a failed post.`);
}

async function retryScheduledPost(env: Env, token: string, chatId: number, telegramUserId: number, text: string): Promise<void> {
  if (!isAdmin(env, telegramUserId, chatId)) {
    await sendMessage(token, chatId, "This command is for admins only.");
    return;
  }
  const slug = text.trim().split(/\s+/, 2)[1];
  if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    await sendMessage(token, chatId, "Format: /post_retry slug");
    return;
  }
  const post = await env.DB.prepare("SELECT id FROM scheduled_posts WHERE slug = ? AND status = 'failed'")
    .bind(slug).first<{ id: number }>();
  if (!post) {
    await sendMessage(token, chatId, "No failed scheduled post was found with that slug.");
    return;
  }
  const actor = await env.DB.prepare("SELECT id FROM users WHERE telegram_user_id = ?")
    .bind(telegramUserId).first<{ id: number }>();
  const result = await env.DB.prepare(`
    UPDATE scheduled_posts
    SET status = 'scheduled', scheduled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        attempts = 0, last_attempt_at = NULL, last_error = NULL,
        published_at = NULL, telegram_message_id = NULL
    WHERE id = ? AND status = 'failed'
  `).bind(post.id).run();
  if (result.meta.changes) {
    await env.DB.prepare(`
      INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details_json)
      VALUES (?, 'scheduled_post.retried', 'scheduled_post', ?, ?)
    `).bind(actor?.id ?? null, post.id, JSON.stringify({ slug })).run();
  }
  await sendMessage(token, chatId, result.meta.changes
    ? `Post “${slug}” is back in the queue and will be retried by the next publishing cycle.`
    : `Post “${slug}” changed before the retry could be applied. Check /post_queue.`);
}

async function cancelScheduledPost(env: Env, token: string, chatId: number, telegramUserId: number, text: string): Promise<void> {
  if (!isAdmin(env, telegramUserId, chatId)) {
    await sendMessage(token, chatId, "This command is for admins only.");
    return;
  }
  const slug = text.trim().split(/\s+/, 2)[1];
  if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    await sendMessage(token, chatId, "Format: /post_cancel slug");
    return;
  }
  const post = await env.DB.prepare("SELECT id FROM scheduled_posts WHERE slug = ? AND status = 'scheduled' AND cancelled_at IS NULL")
    .bind(slug).first<{ id: number }>();
  if (!post) {
    await sendMessage(token, chatId, "No cancellable scheduled post was found with that slug.");
    return;
  }
  const actor = await env.DB.prepare("SELECT id FROM users WHERE telegram_user_id = ?")
    .bind(telegramUserId).first<{ id: number }>();
  const result = await env.DB.prepare(`
    UPDATE scheduled_posts
    SET cancelled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE id = ? AND status = 'scheduled' AND cancelled_at IS NULL
  `).bind(post.id).run();
  if (result.meta.changes) {
    await env.DB.prepare(`
      INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details_json)
      VALUES (?, 'scheduled_post.cancelled', 'scheduled_post', ?, ?)
    `).bind(actor?.id ?? null, post.id, JSON.stringify({ slug })).run();
  }
  await sendMessage(token, chatId, result.meta.changes
    ? `Post “${slug}” was cancelled and will not be published automatically.`
    : `Post “${slug}” changed before cancellation. Check /post_queue.`);
}

function parseAdminEntry(text: string): { slug: string; title: string; description: string | null } | null {
  const fields = text.slice(text.indexOf(" ") + 1).split("|").map((field) => field.trim());
  if (fields.length < 2) return null;

  const [slug, title, ...descriptionParts] = fields;
  if (
    !slug ||
    !title ||
    slug.length > 64 ||
    title.length > 200 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)
  ) return null;

  const description = descriptionParts.join(" | ").trim();
  if (description.length > 1500) return null;
  return { slug, title, description: description || null };
}

async function createAdminEntry(
  env: Env,
  token: string,
  chatId: number,
  telegramUserId: number,
  text: string,
  kind: "event" | "initiative",
): Promise<void> {
  if (!isAdmin(env, telegramUserId, chatId)) {
    await sendMessage(token, chatId, "This command is for admins only.");
    return;
  }

  const entry = parseAdminEntry(text);
  if (!entry) {
    const command = kind === "event" ? "/event_add" : "/initiative_add";
    await sendMessage(
      token,
      chatId,
      `Format:\n${command} slug | title | description\n\nUse lowercase Latin letters, numbers, and hyphens for the slug. Description is optional.`,
    );
    return;
  }

  const table = kind === "event" ? "events" : "initiatives";
  const existing = await env.DB.prepare(`SELECT id FROM ${table} WHERE slug = ?`)
    .bind(entry.slug)
    .first<{ id: number }>();
  if (existing) {
    await sendMessage(token, chatId, `The slug “${entry.slug}” is already in use. Choose another one.`);
    return;
  }

  const actor = await env.DB.prepare("SELECT id FROM users WHERE telegram_user_id = ?")
    .bind(telegramUserId)
    .first<{ id: number }>();

  const createStatement = kind === "event"
    ? env.DB.prepare(
      "INSERT INTO events (slug, title, description, status, created_by) VALUES (?, ?, ?, 'open', ?)",
    )
      .bind(entry.slug, entry.title, entry.description, actor?.id ?? null)
    : env.DB.prepare(
      "INSERT INTO initiatives (slug, title, description, status, created_by) VALUES (?, ?, ?, 'approved', ?)",
    )
      .bind(entry.slug, entry.title, entry.description, actor?.id ?? null);

  await env.DB.batch([
    createStatement,
    env.DB.prepare(
      "INSERT INTO audit_logs (actor_user_id, action, entity_type, details_json) VALUES (?, ?, ?, ?)",
    ).bind(
      actor?.id ?? null,
      `admin.create_${kind}`,
      kind,
      JSON.stringify({ slug: entry.slug, title: entry.title }),
    ),
  ]);

  const label = kind === "event" ? "Event created and opened" : "Initiative created and published";
  await sendMessage(token, chatId, `${label}: ${entry.title} ✅`);
}

async function createAdminMission(
  env: Env,
  token: string,
  chatId: number,
  telegramUserId: number,
  text: string,
): Promise<void> {
  if (!isAdmin(env, telegramUserId, chatId)) {
    await sendMessage(token, chatId, "This command is for admins only.");
    return;
  }

  const fields = text.slice(text.indexOf(" ") + 1).split("|").map((field) => field.trim());
  const slug = fields[0];
  const title = fields[1];
  const pointsText = fields[fields.length - 1];
  const points = Number(pointsText);
  const description = fields.slice(2, -1).join(" | ") || null;
  if (
    fields.length < 4 ||
    !slug ||
    !title ||
    slug.length > 64 ||
    title.length > 200 ||
    (description !== null && description.length > 1500) ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
    !Number.isSafeInteger(points) ||
    points < 0 ||
    points > 10000
  ) {
    await sendMessage(
      token,
      chatId,
      "Format:\n/mission_add slug | title | description | FP\n\nUse lowercase Latin letters, numbers, and hyphens for the slug. FP must be a whole number from 0 to 10,000.",
    );
    return;
  }

  const existing = await env.DB.prepare("SELECT id FROM missions WHERE slug = ?")
    .bind(slug)
    .first<{ id: number }>();
  if (existing) {
    await sendMessage(token, chatId, `The slug “${slug}” is already in use. Choose another one.`);
    return;
  }

  const actor = await env.DB.prepare("SELECT id FROM users WHERE telegram_user_id = ?")
    .bind(telegramUserId)
    .first<{ id: number }>();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO missions (slug, title, description, points_reward, status) VALUES (?, ?, ?, ?, 'open')",
    ).bind(slug, title, description, points),
    env.DB.prepare(
      "INSERT INTO audit_logs (actor_user_id, action, entity_type, details_json) VALUES (?, 'admin.create_mission', 'mission', ?)",
    ).bind(actor?.id ?? null, JSON.stringify({ slug, title, points_reward: points })),
  ]);
  await sendMessage(token, chatId, `Mission created and opened: ${title} (${points} FP) ✅`);
}

async function reviewMission(
  env: Env,
  token: string,
  chatId: number,
  telegramUserId: number,
  text: string,
): Promise<void> {
  if (!isAdmin(env, telegramUserId, chatId)) {
    await sendMessage(token, chatId, "This command is for admins only.");
    return;
  }

  const [slug, targetIdText, decision] = text
    .slice(text.indexOf(" ") + 1)
    .split("|")
    .map((field) => field.trim());
  const targetTelegramId = Number(targetIdText);
  if (
    !slug ||
    !Number.isSafeInteger(targetTelegramId) ||
    targetTelegramId <= 0 ||
    (decision !== "approve" && decision !== "reject")
  ) {
    await sendMessage(
      token,
      chatId,
      "Format:\n/mission_review mission-slug | participant Telegram ID | approve or reject",
    );
    return;
  }

  const pending = await env.DB.prepare(`
    SELECT mm.id AS member_id, mm.user_id, m.id AS mission_id, m.title, m.points_reward
    FROM mission_members mm
    JOIN missions m ON m.id = mm.mission_id
    JOIN users u ON u.id = mm.user_id
    WHERE m.slug = ? AND u.telegram_user_id = ? AND mm.status = 'submitted'
  `)
    .bind(slug, targetTelegramId)
    .first<{ member_id: number; user_id: number; mission_id: number; title: string; points_reward: number }>();
  if (!pending) {
    await sendMessage(token, chatId, "I couldn't find a submitted entry for that mission and participant.");
    return;
  }

  const actor = await env.DB.prepare("SELECT id FROM users WHERE telegram_user_id = ?")
    .bind(telegramUserId)
    .first<{ id: number }>();
  const nextStatus = decision === "approve" ? "approved" : "rejected";
  const statements = [
    env.DB.prepare(`
      UPDATE mission_members
      SET status = ?, completed_at = CASE WHEN ? = 'approved' THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ELSE NULL END
      WHERE id = ? AND status = 'submitted'
    `).bind(nextStatus, nextStatus, pending.member_id),
  ];

  if (decision === "approve" && pending.points_reward > 0) {
    statements.push(
      env.DB.prepare(`
        INSERT OR IGNORE INTO point_ledger (user_id, points, reason, reference_type, reference_id, idempotency_key, created_by)
        VALUES (?, ?, 'mission_completed', 'mission', ?, ?, ?)
      `).bind(
        pending.user_id,
        pending.points_reward,
        pending.mission_id,
        `mission:${pending.mission_id}:user:${pending.user_id}`,
        actor?.id ?? null,
      ),
    );
  }

  statements.push(
    env.DB.prepare(
      "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details_json) VALUES (?, ?, 'mission_member', ?, ?)",
    ).bind(
      actor?.id ?? null,
      `admin.mission_${decision}`,
      pending.member_id,
      JSON.stringify({ mission_id: pending.mission_id, user_id: pending.user_id }),
    ),
  );
  await env.DB.batch(statements);

  const response =
    decision === "approve"
      ? `Submission approved. ${pending.points_reward} FP awarded ⭐`
      : "Submission returned for revision. The participant can submit it again.";
  await sendMessage(token, chatId, `${response}\nMission: ${pending.title}`);
}

async function showMissionQueue(
  env: Env,
  token: string,
  chatId: number,
  telegramUserId: number,
): Promise<void> {
  if (!isAdmin(env, telegramUserId, chatId)) {
    await sendMessage(token, chatId, "Admins can use this command only in a private chat with the bot.");
    return;
  }
  const result = await env.DB.prepare(`
    SELECT m.slug, m.title, u.telegram_user_id, u.username, mm.submission_text
    FROM mission_members mm
    JOIN missions m ON m.id = mm.mission_id
    JOIN users u ON u.id = mm.user_id
    WHERE mm.status = 'submitted'
    ORDER BY mm.joined_at
    LIMIT 10
  `).all<{
    slug: string;
    title: string;
    telegram_user_id: number;
    username: string | null;
    submission_text: string | null;
  }>();
  const submissions = result.results ?? [];
  if (submissions.length === 0) {
    await sendMessage(token, chatId, "There are no submissions waiting for review.");
    return;
  }

  const text = submissions
    .map((submission, index) => {
      const username = submission.username ? `@${submission.username}` : "no username";
      const work = (submission.submission_text ?? "").slice(0, 250);
      return `${index + 1}. ${submission.title} (${submission.slug})\nParticipant: ${submission.telegram_user_id}, ${username}\nSubmission: ${work}\nReview: /mission_review ${submission.slug} | ${submission.telegram_user_id} | approve or reject`;
    })
    .join("\n\n");
  await sendMessage(token, chatId, `Submissions for review:\n\n${text}`);
}

async function reviewInitiative(
  env: Env,
  token: string,
  chatId: number,
  telegramUserId: number,
  text: string,
): Promise<void> {
  if (!isAdmin(env, telegramUserId, chatId)) {
    await sendMessage(token, chatId, "This command is for admins only.");
    return;
  }
  const [slug, decision] = text
    .slice(text.indexOf(" ") + 1)
    .split("|")
    .map((field) => field.trim());
  if (!slug || (decision !== "approve" && decision !== "reject")) {
    await sendMessage(token, chatId, "Format:\n/initiative_review slug | approve or reject");
    return;
  }

  const initiative = await env.DB.prepare(
    "SELECT id, title, created_by FROM initiatives WHERE slug = ? AND status = 'proposed'",
  )
    .bind(slug)
    .first<{ id: number; title: string; created_by: number | null }>();
  if (!initiative) {
    await sendMessage(token, chatId, "I couldn't find a proposal with that slug awaiting review.");
    return;
  }
  const actor = await env.DB.prepare("SELECT id FROM users WHERE telegram_user_id = ?")
    .bind(telegramUserId)
    .first<{ id: number }>();
  const status = decision === "approve" ? "approved" : "rejected";
  await env.DB.batch([
    env.DB.prepare("UPDATE initiatives SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?")
      .bind(status, initiative.id),
    env.DB.prepare(
      "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details_json) VALUES (?, ?, 'initiative', ?, ?)",
    ).bind(actor?.id ?? null, `admin.initiative_${decision}`, initiative.id, JSON.stringify({ slug })),
    ...(decision === "approve" && initiative.created_by !== null ? [env.DB.prepare(`
      INSERT OR IGNORE INTO point_ledger (user_id, points, reason, reference_type, reference_id, idempotency_key, created_by)
      VALUES (?, 15, 'approved_initiative', 'initiative', ?, ?, ?)
    `).bind(initiative.created_by, initiative.id, `initiative:approved:${initiative.id}`, actor?.id ?? null)] : []),
  ]);
  await sendMessage(
    token,
    chatId,
    decision === "approve"
      ? `Initiative “${initiative.title}” approved and published${initiative.created_by !== null ? ". Creator awarded +15 FP." : ""} ✅`
      : `Initiative “${initiative.title}” rejected.`,
  );
}

async function showInitiativeQueue(
  env: Env,
  token: string,
  chatId: number,
  telegramUserId: number,
): Promise<void> {
  if (!isAdmin(env, telegramUserId, chatId)) {
    await sendMessage(token, chatId, "Admins can use this command only in a private chat with the bot.");
    return;
  }
  const result = await env.DB.prepare(`
    SELECT i.slug, i.title, i.description, u.telegram_user_id, u.username
    FROM initiatives i
    LEFT JOIN users u ON u.id = i.created_by
    WHERE i.status = 'proposed'
    ORDER BY i.created_at
    LIMIT 5
  `).all<{
    slug: string;
    title: string;
    description: string | null;
    telegram_user_id: number | null;
    username: string | null;
  }>();
  const proposals = result.results ?? [];
  if (proposals.length === 0) {
    await sendMessage(token, chatId, "There are no new initiative proposals.");
    return;
  }
  const text = proposals
    .map((proposal, index) => {
      const author = proposal.username ? `@${proposal.username}` : proposal.telegram_user_id ?? "unknown author";
      const description = proposal.description ? `\n${proposal.description.slice(0, 300)}` : "";
      return `${index + 1}. ${proposal.title} (${proposal.slug})${description}\nAuthor: ${author}\n/initiative_review ${proposal.slug} | approve or reject`;
    })
    .join("\n\n");
  await sendMessage(token, chatId, `Proposals for review:\n\n${text}`);
}

async function resolveEvent(
  env: Env,
  token: string,
  chatId: number,
  telegramUserId: number,
  text: string,
): Promise<void> {
  if (!isAdmin(env, telegramUserId, chatId)) {
    await sendMessage(token, chatId, "This command is for admins only.");
    return;
  }
  const [slug, outcomeRaw, source, ...notesParts] = text
    .slice(text.indexOf(" ") + 1)
    .split("|")
    .map((field) => field.trim());
  const outcome = outcomeRaw?.toLowerCase();
  if (!slug || !outcome || !["yes", "no"].includes(outcome)) {
    await sendMessage(token, chatId, "Format:\n/event_resolve event-slug | yes or no | source URL | notes");
    return;
  }
  const event = await env.DB.prepare("SELECT id, title, status FROM events WHERE slug = ?")
    .bind(slug)
    .first<{ id: number; title: string; status: string }>();
  if (!event || (event.status !== "open" && event.status !== "locked")) {
    await sendMessage(token, chatId, "Event not found or already closed.");
    return;
  }
  const existingResult = await env.DB.prepare("SELECT id FROM event_results WHERE event_id = ?")
    .bind(event.id)
    .first<{ id: number }>();
  if (existingResult) {
    await sendMessage(token, chatId, "A result has already been recorded for this event.");
    return;
  }
  const actor = await env.DB.prepare("SELECT id FROM users WHERE telegram_user_id = ?")
    .bind(telegramUserId)
    .first<{ id: number }>();
  const notes = notesParts.join(" | ") || null;
  const outcomeValue = outcome === "yes" ? 1 : 0;
  await env.DB.batch([
    env.DB.prepare("UPDATE events SET status = 'resolved', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?")
      .bind(event.id),
    env.DB.prepare(
      "INSERT INTO event_results (event_id, outcome, source, notes, resolved_by) VALUES (?, ?, ?, ?, ?)",
    ).bind(event.id, outcome, source || null, notes, actor?.id ?? null),
    env.DB.prepare(
      "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details_json) VALUES (?, 'admin.event_resolved', 'event', ?, ?)",
    ).bind(actor?.id ?? null, event.id, JSON.stringify({ slug, outcome, source: source || null })),
    env.DB.prepare(`
      INSERT OR IGNORE INTO point_ledger (user_id, points, reason, reference_type, reference_id, idempotency_key, created_by)
      SELECT p.user_id, CAST(ROUND(50 * (1 - (p.confidence / 100.0 - ?) * (p.confidence / 100.0 - ?))) AS INTEGER),
        'resolved_prediction_score', 'prediction', p.id, 'prediction:score:' || p.id, ?
      FROM predictions p
      WHERE p.event_id = ? AND p.confidence IS NOT NULL
        AND ROUND(50 * (1 - (p.confidence / 100.0 - ?) * (p.confidence / 100.0 - ?))) > 0
    `).bind(outcomeValue, outcomeValue, actor?.id ?? null, event.id, outcomeValue, outcomeValue),
  ]);
  await sendMessage(token, chatId, `Result for “${event.title}” recorded (${outcome.toUpperCase()}). Forecasts scored for probability accuracy, up to 50 FP. Event closed ✅`);
}


async function createAiDraft(env: Env, token: string, chatId: number, telegramUserId: number, text: string): Promise<void> {
  if (!isAdmin(env, telegramUserId, chatId)) {
    await sendMessage(token, chatId, "This command is for admins only.");
    return;
  }
  if (!env.AI) {
    await sendMessage(token, chatId, "AI drafting is not enabled yet. The Workers AI binding must be connected first.");
    return;
  }
  const brief = text.trim().replace(/^\/ai_draft(?:@\w+)?/i, "").trim();
  if (!brief || brief.length > 1000) {
    await sendMessage(token, chatId, "Format:\n/ai_draft topic or source notes\n\nKeep the brief under 1,000 characters. Include source details when making factual claims.");
    return;
  }

  const recent = await env.DB.prepare("SELECT COUNT(*) AS count FROM ai_content_drafts WHERE created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')").first<{ count: number }>();
  if (Number(recent?.count ?? 0) >= 2) {
    await sendMessage(token, chatId, "The AI drafting limit is 2 drafts per rolling 24 hours. This keeps the MVP inside a conservative usage budget. Try again later.");
    return;
  }

  const actor = await env.DB.prepare("SELECT id FROM users WHERE telegram_user_id = ?")
    .bind(telegramUserId)
    .first<{ id: number }>();
  const model = "@cf/zai-org/glm-4.7-flash";
  try {
    const generated = await env.AI.run(model, {
      messages: [
        {
          role: "system",
          content: "You are the editorial co-pilot for FUTURE FACTORY, a global community exploring and shaping the future. Write in clear, natural English for an international Telegram audience. Create one concise post of 90–140 words with a strong opening, one useful idea, and one specific discussion question or action. Be evidence-first. Never invent facts, statistics, dates, quotes, sources, or citations. If the brief does not provide evidence for a factual claim, frame it as a possibility or question rather than a fact. Avoid hype, generic motivational language, and promotional spam. Output only the finished post, with no explanation or labels."
        },
        {
          role: "user",
          content: "Create one FUTURE FACTORY Telegram post from this brief:\n\n" + brief
        }
      ],
      max_tokens: 450,
      temperature: 0.4
    });
    const body = generated.response?.trim();
    if (!body || body.length > 3000) {
      await sendMessage(token, chatId, "The AI did not return a usable draft. No post was saved. Please try a shorter or clearer brief.");
      return;
    }

    await env.DB.prepare("INSERT INTO ai_content_drafts (topic, body, status, model, created_by) VALUES (?, ?, 'draft', ?, ?)")
      .bind(brief, body, model, actor?.id ?? null).run();
    const draft = await env.DB.prepare("SELECT id FROM ai_content_drafts WHERE created_by IS ? ORDER BY id DESC LIMIT 1")
      .bind(actor?.id ?? null).first<{ id: number }>();
    if (draft) {
      await env.DB.prepare("INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details_json) VALUES (?, 'ai_draft.created', 'ai_content_draft', ?, ?)")
        .bind(actor?.id ?? null, draft.id, JSON.stringify({ model, brief_length: brief.length })).run();
      await sendMessage(token, chatId, "AI draft #" + draft.id + " is ready for review. It has NOT been published.\n\nUse /ai_show " + draft.id + " to review it, then /ai_publish " + draft.id + " to publish or /ai_reject " + draft.id + " to discard it.");
    } else {
      await sendMessage(token, chatId, "The draft was generated but its record could not be confirmed. Please check /ai_queue before retrying.");
    }
  } catch {
    console.error("AI draft generation failed");
    await sendMessage(token, chatId, "AI drafting is temporarily unavailable. No public post was made. Please try again later.");
  }
}

async function showAiDraftQueue(env: Env, token: string, chatId: number, telegramUserId: number): Promise<void> {
  if (!isAdmin(env, telegramUserId, chatId)) {
    await sendMessage(token, chatId, "This command is for admins only.");
    return;
  }
  const result = await env.DB.prepare("SELECT id, topic, created_at FROM ai_content_drafts WHERE status = 'draft' ORDER BY id DESC LIMIT 10")
    .all<{ id: number; topic: string; created_at: string }>();
  const drafts = result.results ?? [];
  if (!drafts.length) {
    await sendMessage(token, chatId, "The AI draft queue is empty.");
    return;
  }
  const rows = drafts.map((draft) => "#" + draft.id + " — " + draft.topic.slice(0, 180) + "\n/ai_show " + draft.id);
  await sendMessage(token, chatId, "AI drafts awaiting review:\n\n" + rows.join("\n\n"));
}

async function showAiDraft(env: Env, token: string, chatId: number, telegramUserId: number, text: string): Promise<void> {
  if (!isAdmin(env, telegramUserId, chatId)) {
    await sendMessage(token, chatId, "This command is for admins only.");
    return;
  }
  const id = Number(text.trim().split(/\s+/, 2)[1]);
  if (!Number.isSafeInteger(id) || id <= 0) {
    await sendMessage(token, chatId, "Format: /ai_show draft-id");
    return;
  }
  const draft = await env.DB.prepare("SELECT id, topic, body, status FROM ai_content_drafts WHERE id = ?")
    .bind(id).first<{ id: number; topic: string; body: string; status: string }>();
  if (!draft) {
    await sendMessage(token, chatId, "AI draft not found.");
    return;
  }
  const review = draft.status === "draft" ? "\n\nPublish: /ai_publish " + draft.id + "\nReject: /ai_reject " + draft.id : "\n\nThis draft is no longer awaiting review.";
  await sendMessage(token, chatId, "AI DRAFT #" + draft.id + " · " + draft.status.toUpperCase() + "\n\nBrief: " + draft.topic + "\n\n" + draft.body + review);
}

async function publishAiDraft(env: Env, token: string, chatId: number, telegramUserId: number, text: string): Promise<void> {
  if (!isAdmin(env, telegramUserId, chatId)) {
    await sendMessage(token, chatId, "This command is for admins only.");
    return;
  }
  if (!env.TELEGRAM_CHANNEL_ID) {
    await sendMessage(token, chatId, "The Telegram channel is not configured.");
    return;
  }
  const id = Number(text.trim().split(/\s+/, 2)[1]);
  if (!Number.isSafeInteger(id) || id <= 0) {
    await sendMessage(token, chatId, "Format: /ai_publish draft-id");
    return;
  }
  const draft = await env.DB.prepare("SELECT id, body FROM ai_content_drafts WHERE id = ? AND status = 'draft'")
    .bind(id).first<{ id: number; body: string }>();
  if (!draft) {
    await sendMessage(token, chatId, "No draft with that ID is awaiting publication.");
    return;
  }
  const claimed = await env.DB.prepare("UPDATE ai_content_drafts SET status = 'publishing', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND status = 'draft'")
    .bind(id).run();
  if (claimed.meta.changes === 0) {
    await sendMessage(token, chatId, "This draft has already changed state. Check /ai_queue.");
    return;
  }
  try {
    const sent = await telegramApi<{ message_id: number }>(token, "sendMessage", {
      chat_id: env.TELEGRAM_CHANNEL_ID,
      text: draft.body,
      disable_web_page_preview: true
    });
    await env.DB.prepare("UPDATE ai_content_drafts SET status = 'published', published_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), telegram_message_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND status = 'publishing'")
      .bind(String(sent.message_id), id).run();
    await env.DB.prepare("INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details_json) VALUES ((SELECT id FROM users WHERE telegram_user_id = ?), 'ai_draft.published', 'ai_content_draft', ?, ?)")
      .bind(telegramUserId, id, JSON.stringify({ telegram_message_id: sent.message_id })).run();
    await sendMessage(token, chatId, "AI draft #" + id + " was published to the FUTURE FACTORY channel.");
  } catch {
    await env.DB.prepare("UPDATE ai_content_drafts SET status = 'draft', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND status = 'publishing'")
      .bind(id).run();
    await sendMessage(token, chatId, "Telegram could not publish this draft. It has been returned to the review queue.");
  }
}

async function rejectAiDraft(env: Env, token: string, chatId: number, telegramUserId: number, text: string): Promise<void> {
  if (!isAdmin(env, telegramUserId, chatId)) {
    await sendMessage(token, chatId, "This command is for admins only.");
    return;
  }
  const id = Number(text.trim().split(/\s+/, 2)[1]);
  if (!Number.isSafeInteger(id) || id <= 0) {
    await sendMessage(token, chatId, "Format: /ai_reject draft-id");
    return;
  }
  const result = await env.DB.prepare("UPDATE ai_content_drafts SET status = 'rejected', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND status = 'draft'")
    .bind(id).run();
  if (result.meta.changes) {
    await env.DB.prepare("INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id) VALUES ((SELECT id FROM users WHERE telegram_user_id = ?), 'ai_draft.rejected', 'ai_content_draft', ?)")
      .bind(telegramUserId, id).run();
    await sendMessage(token, chatId, "AI draft #" + id + " was rejected and will not be published.");
  } else {
    await sendMessage(token, chatId, "No draft with that ID is awaiting review.");
  }
}

async function handleCommand(
  env: Env,
  token: string,
  chatId: number,
  telegramUserId: number,
  text: string,
): Promise<void> {
  if (!text.trim().startsWith("/")) {
    const handled = await handleForecastDraftText(env, token, chatId, telegramUserId, text);
    if (handled) return;
  }
  const command = text.trim().split(/\s+/, 1)[0].split("@")[0].toLowerCase();

  if (command === "/ai_draft") {
    await createAiDraft(env, token, chatId, telegramUserId, text);
    return;
  }
  if (command === "/ai_queue") {
    await showAiDraftQueue(env, token, chatId, telegramUserId);
    return;
  }
  if (command === "/ai_show") {
    await showAiDraft(env, token, chatId, telegramUserId, text);
    return;
  }
  if (command === "/ai_publish") {
    await publishAiDraft(env, token, chatId, telegramUserId, text);
    return;
  }
  if (command === "/ai_reject") {
    await rejectAiDraft(env, token, chatId, telegramUserId, text);
    return;
  }

  if (command === "/event_add") {
    await createAdminEntry(env, token, chatId, telegramUserId, text.trim(), "event");
    return;
  }
  if (command === "/initiative_add") {
    await createAdminEntry(env, token, chatId, telegramUserId, text.trim(), "initiative");
    return;
  }
  if (command === "/mission_add") {
    await createAdminMission(env, token, chatId, telegramUserId, text.trim());
    return;
  }
  if (command === "/mission_review") {
    await reviewMission(env, token, chatId, telegramUserId, text.trim());
    return;
  }
  if (command === "/mission_queue") {
    await showMissionQueue(env, token, chatId, telegramUserId);
    return;
  }
  if (command === "/initiative_review") {
    await reviewInitiative(env, token, chatId, telegramUserId, text.trim());
    return;
  }
  if (command === "/initiative_queue") {
    await showInitiativeQueue(env, token, chatId, telegramUserId);
    return;
  }
  if (command === "/event_resolve") {
    await resolveEvent(env, token, chatId, telegramUserId, text.trim());
    return;
  }
  if (command === "/admin_stats") {
    await showAdminStats(env, token, chatId, telegramUserId);
    return;
  }
  if (command === "/post_queue") {
    await showPostQueue(env, token, chatId, telegramUserId);
    return;
  }
  if (command === "/post_retry") {
    await retryScheduledPost(env, token, chatId, telegramUserId, text.trim());
    return;
  }
  if (command === "/post_cancel") {
    await cancelScheduledPost(env, token, chatId, telegramUserId, text.trim());
    return;
  }
  if (command === "/admin_help") {
    if (!isAdmin(env, telegramUserId, chatId)) {
      await sendMessage(token, chatId, "This command is for admins only.");
      return;
    }
    await sendMessage(
      token,
      chatId,
      "Admin commands:\n/ai_draft brief — generate a draft with Workers AI (2 per 24 hours)\n/ai_queue — list drafts awaiting review\n/ai_show id — inspect a draft\n/ai_publish id — publish an approved draft to the channel\n/ai_reject id — reject a draft\n/admin_stats — view audience, activity, and publishing stats\n/post_queue — view scheduled and failed channel posts\n/post_cancel slug — cancel a scheduled channel post\n/post_retry slug — retry a failed channel post\n/event_add slug | title | description — create an open event\n/event_resolve slug | yes or no | source | notes — resolve an event\n/initiative_add slug | title | description — publish an initiative\n/initiative_queue — list proposals\n/initiative_review slug | approve or reject — review an initiative\n/mission_add slug | title | description | FP — open a mission\n/mission_queue — review submissions\n/mission_review slug | Telegram ID | approve or reject — review a submission\n\nAdmin commands work only in a private chat with the bot.",
    );
    return;
  }

  switch (command) {
    case "/start": {
      const startPayload = text.trim().split(/\s+/, 2)[1];
      await recordReferral(env, telegramUserId, startPayload);
      const forecastLink = startPayload?.match(/^event_([a-z0-9]+(?:-[a-z0-9]+)*)$/);
      if (forecastLink) {
        await sendMessage(token, chatId,
          "Welcome to FUTURE FACTORY — Predict · Influence · Create. FP is an internal contribution score, not money or a token.");
        await showEventBySlug(env, token, chatId, forecastLink[1]);
        return;
      }
      await sendMessage(
        token,
        chatId,
        "Welcome to FUTURE FACTORY — Predict · Influence · Create.\n\nMake a forecast with your own probability, help evaluate community ideas, or join a mission. FP is an internal contribution score, not money or a token.\n\nStart with open forecasts:",
        menuKeyboard(),
      );
      return;
    }
    case "/invite":
      await showInvite(env, token, chatId, telegramUserId);
      return;
    case "/leaderboard":
      await showLeaderboard(env, token, chatId);
      return;
    case "/profile":
      await showProfile(env, token, chatId, telegramUserId);
      return;
    case "/help":
      await sendMessage(
        token,
        chatId,
        "Bot commands:\n/start — main menu\n/events — browse open forecasts and submit with buttons\n/predict slug | 0–100 | rationale — optional direct forecast command\n/vote slug | choice — submit or update a vote\n/results slug — see vote totals\n/initiatives — community initiatives\n/propose slug | title | description — propose an initiative\n/missions — open missions\n/join mission-slug — join a mission\n/mission_submit mission-slug | result — submit your work\n/invite — personal invite link (+10 FP for a new active participant)\n/leaderboard — see top contributors\n/profile — view your contribution stats privately\n/points — your FP balance\n/myid — show your Telegram ID\n/help — this help message",
        menuKeyboard(),
      );
      return;
    case "/menu":
      await sendMessage(token, chatId, "Main menu:", menuKeyboard());
      return;
    case "/myid":
      await sendMessage(token, chatId, `Your Telegram ID: ${telegramUserId}`);
      return;
    case "/events":
      await showEvents(env, token, chatId);
      return;
    case "/initiatives":
      await showInitiatives(env, token, chatId);
      return;
    case "/propose":
      await proposeInitiative(env, token, chatId, telegramUserId, text.trim());
      return;
    case "/missions":
      await showMissions(env, token, chatId);
      return;
    case "/join": {
      const slug = text.trim().split(/\s+/, 2)[1];
      if (!slug) {
        await sendMessage(token, chatId, "Format: /join mission-slug");
        return;
      }
      const mission = await env.DB.prepare("SELECT id FROM missions WHERE slug = ? AND status = 'open'")
        .bind(slug)
        .first<{ id: number }>();
      if (!mission) {
        await sendMessage(token, chatId, "I couldn't find an open mission with that slug.");
        return;
      }
      await joinMission(env, token, chatId, telegramUserId, mission.id);
      return;
    }
    case "/mission_submit":
      await submitMission(env, token, chatId, telegramUserId, text.trim());
      return;
    case "/points": {
      const result = await env.DB.prepare(
        "SELECT COALESCE(SUM(points), 0) AS points FROM point_ledger WHERE user_id = (SELECT id FROM users WHERE telegram_user_id = ?)",
      )
        .bind(telegramUserId)
        .first<{ points: number }>();
      await sendMessage(token, chatId, `Your balance: ${result?.points ?? 0} FP ⭐`, menuKeyboard());
      return;
    }
    case "/predict":
      await savePrediction(env, token, chatId, telegramUserId, text.trim());
      return;
    case "/vote":
      await recordVote(env, token, chatId, telegramUserId, text.trim());
      return;
    case "/results":
      await showVoteResults(env, token, chatId, text.trim());
      return;
    default:
      await sendMessage(token, chatId, "I don't recognize that command. Send /help to see what you can do.", menuKeyboard());
  }
}

async function handleCallback(
  env: Env,
  token: string,
  callback: TelegramCallbackQuery,
): Promise<void> {
  await telegramApi(token, "answerCallbackQuery", { callback_query_id: callback.id });
  const chatId = callback.message?.chat.id;
  if (chatId === undefined) return;

  switch (callback.data) {
    case "menu":
      await sendMessage(token, chatId, "Main menu:", menuKeyboard());
      return;
    case "events":
      await showEvents(env, token, chatId);
      return;
    case "initiatives":
      await showInitiatives(env, token, chatId);
      return;
    case "missions":
      await showMissions(env, token, chatId);
      return;
    case "points": {
      const result = await env.DB.prepare(
        "SELECT COALESCE(SUM(points), 0) AS points FROM point_ledger WHERE user_id = (SELECT id FROM users WHERE telegram_user_id = ?)",
      )
        .bind(callback.from.id)
        .first<{ points: number }>();
      await sendMessage(token, chatId, `Your balance: ${result?.points ?? 0} FP ⭐`, menuKeyboard());
      return;
    }
    case "invite":
      await showInvite(env, token, chatId, callback.from.id);
      return;
    case "leaderboard":
      await showLeaderboard(env, token, chatId);
      return;
    case "profile":
      await showProfile(env, token, chatId, callback.from.id);
      return;
    default: {
      const eventMatch = callback.data?.match(/^event:(\d+)$/);
      const missionMatch = callback.data?.match(/^mission:(\d+)$/);
      const joinMatch = callback.data?.match(/^join_mission:(\d+)$/);
      const forecastMatch = callback.data?.match(/^forecast_confidence:(\d+):(\d{1,3})$/);
      const customMatch = callback.data?.match(/^forecast_custom:(\d+)$/);
      if (callback.data === "forecast_cancel") {
        await env.DB.prepare("DELETE FROM prediction_drafts WHERE user_id = (SELECT id FROM users WHERE telegram_user_id = ?)")
          .bind(callback.from.id).run();
        await sendMessage(token, chatId, "Forecast cancelled.", menuKeyboard());
      } else if (callback.data === "forecast_submit") {
        await completeForecastDraft(env, token, chatId, callback.from.id);
      } else if (callback.data === "forecast_reason") {
        await sendMessage(token, chatId, "Type a short reason for your forecast. It will be saved when you send it.", {
          reply_markup: { inline_keyboard: [[{ text: "Cancel forecast", callback_data: "forecast_cancel" }]] },
        });
      } else if (forecastMatch) {
        const eventId = Number(forecastMatch[1]);
        const confidence = Number(forecastMatch[2]);
        if (confidence <= 100 && await openForecastDraft(env, token, chatId, callback.from.id, eventId, "awaiting_confidence")) {
          await promptForRationale(env, token, chatId, callback.from.id, eventId, confidence);
        }
      } else if (customMatch) {
        await openForecastDraft(env, token, chatId, callback.from.id, Number(customMatch[1]), "awaiting_custom_confidence");
      }
      if (eventMatch) await showEvent(env, token, chatId, Number(eventMatch[1]));
      else if (missionMatch) await showMission(env, token, chatId, Number(missionMatch[1]));
      else if (joinMatch) await joinMission(env, token, chatId, callback.from.id, Number(joinMatch[1]));
    }
  }
}

export default {
  scheduled(_controller: ScheduledController, env: Env, context: ExecutionContext): void {
    context.waitUntil(publishScheduledPost(env));
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "future-factory" });
    }

    if (request.method !== "POST" || url.pathname !== "/telegram/webhook") {
      return json({ error: "not_found" }, 404);
    }

    if (!env.TELEGRAM_WEBHOOK_SECRET) {
      return json({ error: "webhook_not_configured" }, 503);
    }

    if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.TELEGRAM_WEBHOOK_SECRET) {
      return json({ error: "unauthorized" }, 401);
    }

    if (!env.TELEGRAM_BOT_TOKEN) {
      return json({ error: "bot_not_configured" }, 503);
    }

    let update: TelegramUpdate;
    try {
      update = (await request.json()) as TelegramUpdate;
    } catch {
      return json({ error: "invalid_json" }, 400);
    }

    if (!Number.isSafeInteger(update.update_id)) {
      return json({ error: "invalid_update" }, 400);
    }

    const updateType = Object.keys(update).find((key) => key !== "update_id") ?? "unknown";
    const inserted = await env.DB.prepare(
      "INSERT OR IGNORE INTO webhook_updates (update_id, update_type) VALUES (?, ?)",
    )
      .bind(update.update_id, updateType)
      .run();

    if (inserted.meta.changes === 0) {
      const existing = await env.DB.prepare(
        "SELECT status FROM webhook_updates WHERE update_id = ?",
      )
        .bind(update.update_id)
        .first<{ status: string }>();
      if (existing?.status === "processed") return json({ ok: true, duplicate: true });
    }

    const sender = update.message?.from ?? update.edited_message?.from ?? update.callback_query?.from;
    if (sender) {
      await env.DB.prepare(`
        INSERT INTO users (telegram_user_id, username, first_name, last_name, language_code, is_bot)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(telegram_user_id) DO UPDATE SET
          username = excluded.username,
          first_name = excluded.first_name,
          last_name = excluded.last_name,
          language_code = excluded.language_code,
          is_bot = excluded.is_bot,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      `)
        .bind(
          sender.id,
          sender.username ?? null,
          sender.first_name ?? null,
          sender.last_name ?? null,
          sender.language_code ?? null,
          sender.is_bot ? 1 : 0,
        )
        .run();
    }

    try {
      const chatMessage = update.message ?? update.edited_message;
      if (update.callback_query) {
        await handleCallback(env, env.TELEGRAM_BOT_TOKEN, update.callback_query);
      } else if (chatMessage?.from && chatMessage.text) {
        await handleCommand(env, env.TELEGRAM_BOT_TOKEN, chatMessage.chat.id, chatMessage.from.id, chatMessage.text);
      }
    } catch {
      await env.DB.prepare(
        "UPDATE webhook_updates SET status = 'failed', error = 'processing_failed' WHERE update_id = ?",
      )
        .bind(update.update_id)
        .run();
      return json({ error: "processing_failed" }, 500);
    }

    await env.DB.prepare(
      "UPDATE webhook_updates SET status = 'processed', processed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), error = NULL WHERE update_id = ?",
    )
      .bind(update.update_id)
      .run();

    return json({ ok: true });
  },
} satisfies ExportedHandler<Env>;
