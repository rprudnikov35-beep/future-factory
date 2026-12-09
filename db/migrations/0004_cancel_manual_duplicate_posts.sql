ALTER TABLE scheduled_posts ADD COLUMN cancelled_at TEXT;

UPDATE scheduled_posts
SET cancelled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE status = 'scheduled'
  AND slug IN (
    'how-forecasts-work',
    'ai-business-forecast',
    'humanoid-robots-forecast',
    'moon-landing-forecast',
    'founding-signal-mission',
    'good-disagreement',
    'ai-cinema-forecast',
    'turn-insight-into-action',
    'season-01-checkpoint'
  );
