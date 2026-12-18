# Rarefied

A daily trivia climb. Each prompt has many correct answers, and the rarer your answer, the higher you climb Everest. Live at https://fivetrends.app.

## Layout

- `public/index.html`: the whole game (HTML, CSS and canvas JavaScript in one file).
- `api/cron.js`: nightly job (00:05 UTC) that asks Claude for the day's questions and stores them in Vercel Blob.
- `api/today.js`: serves the newest question pack to the page.
- `vercel.json`: static output from `public/`, the cron schedule and the function time limit.

## Environment variables (set in Vercel)

- `ANTHROPIC_API_KEY`, `ANTHROPIC_API_KEY_BACKUP`: keys for the nightly generation; the backup is used if the first fails.
- `BLOB_READ_WRITE_TOKEN`: added by the Vercel Blob store.
- `CRON_SECRET`: lets Vercel's scheduler call `/api/cron`.
- `CLAUDE_MODEL` (optional): overrides the model used for generation.

## Credits

Scenery silhouettes are adapted from Fluent Emoji by Microsoft (MIT). See `public/third-party-licences.txt`.
