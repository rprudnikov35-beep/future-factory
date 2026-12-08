CREATE TABLE IF NOT EXISTS scheduled_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'publishing', 'published', 'failed')),
  scheduled_at TEXT NOT NULL,
  last_attempt_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  telegram_message_id TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  published_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_scheduled_posts_due ON scheduled_posts(status, scheduled_at);

INSERT OR IGNORE INTO scheduled_posts (slug, body, scheduled_at)
VALUES
('season-01-launch', 'The future is not a spectator sport.\n\nFUTURE FACTORY is where we PREDICT what may happen, INFLUENCE what deserves attention, and CREATE what should exist.\n\nSeason 01: The Next Human Era. Ten measurable forecasts across AI, robotics, space, energy, and longevity. Public rules. Results checked against evidence.\n\nStart forecasting: https://t.me/FutureFactoryGlobalBot', '2026-12-09T15:00:00Z'),
('how-forecasts-work', 'How a FUTURE FACTORY forecast works:\n\n1. Pick an open question.\n2. Give it a probability from 0 to 100.\n3. Add your reason.\n\nYour first forecast earns 5 FP. When an event resolves, accuracy earns up to 50 FP. FP is a contribution score, not money or a token.\n\nStart here: https://t.me/FutureFactoryGlobalBot', '2026-12-11T15:00:00Z'),
('ai-business-forecast', 'Forecast #1: Can an AI agent run a business with $10 million in annual revenue for a full year by the end of 2028?\n\nThe bar is high: public evidence, 12 consecutive months, and no human approval for routine decisions. A chatbot answering customers does not qualify.\n\nWhat probability would you give it? https://t.me/FutureFactoryGlobalBot', '2026-12-13T15:00:00Z'),
('humanoid-robots-forecast', 'Forecast #2: Will 100,000 general-purpose humanoid robots ship to customers worldwide in 2028?\n\nAnnouncements and factory capacity do not count. Delivered robots do. That is where hype meets evidence.\n\nWhich bottleneck matters most: cost, safety, dexterity, or demand? Make your forecast: https://t.me/FutureFactoryGlobalBot', '2026-12-15T15:00:00Z'),
('moon-landing-forecast', 'Forecast #3: Will a crew member set foot on the Moon by 31 December 2028?\n\nAn orbital flyby is not a landing. An uncrewed mission is not a crewed landing. The resolution rule is public before anyone predicts.\n\nWhat is your probability—and why? https://t.me/FutureFactoryGlobalBot', '2026-12-17T15:00:00Z'),
('founding-signal-mission', 'FOUNDING SIGNAL is live.\n\nChoose a Season 01 forecast. Submit your probability with a reason or source. Then challenge another forecast with a useful counterargument.\n\nEarn 20 FP for a thoughtful, verifiable contribution. Agreement is not required.\n\nJoin the mission: https://t.me/FutureFactoryGlobalBot', '2026-12-19T15:00:00Z'),
('good-disagreement', 'Good forecasting is not about sounding certain. It is about saying how likely, why, and what would change your mind.\n\nChoose an open forecast and finish this sentence: “I am at __%. I would move higher if __; lower if __.”\n\nMake your forecast and share your reasoning: https://t.me/FutureFactoryGlobalBot', '2026-12-21T15:00:00Z'),
('ai-cinema-forecast', 'Forecast #4: Can a feature film made primarily with AI win the top competition prize at Cannes, Venice, or Berlinale by the end of 2028?\n\nThe rule is about the finished film and the award—not a viral clip or technical demo.\n\nMake your call: https://t.me/FutureFactoryGlobalBot', '2026-12-23T15:00:00Z'),
('turn-insight-into-action', 'FUTURE FACTORY runs three loops:\n\nPREDICT — make a measurable forecast.\nINFLUENCE — improve questions and surface evidence.\nCREATE — turn a strong idea into a small real-world experiment.\n\nHave a practical idea? Propose it to the community: https://t.me/FutureFactoryGlobalBot', '2026-12-25T15:00:00Z'),
('season-01-checkpoint', 'Season 01: The Next Human Era is open until 22 January 2027. Ten questions are live; you can update forecasts before the entry window closes.\n\nNew here? Make one forecast today. Already in? Invite one thoughtful participant and compare reasoning, not just scores.\n\nEnter the arena: https://t.me/FutureFactoryGlobalBot', '2027-01-22T15:00:00Z');

UPDATE scheduled_posts SET body = replace(body, char(92) || 'n', char(10));
