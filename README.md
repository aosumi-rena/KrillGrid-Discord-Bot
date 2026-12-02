# KrillGrid

KrillGrid is a daily rarity trivia game that runs in a Discord Activity window. Run **`/krillgrid`** in your server and select **Start dive**. Everyone gets the same seven prompts in the same order each day. Each accepted answer moves your submersible down the animated pixel-art ocean. A rejected answer leaves time to try again. You can also skip and review your answers after the seventh prompt.

Every finished dive posts its tiles and depth in the Discord channel where it was played. The first scoring finish of the day also advances the channel's crew streak. A personal streak requires a completed dive with at least one valid answer each day. **Stats** shows personal history and posted results.

| Tile | Rarity | Points |
| --- | --- | ---: |
| ⬜ | Drift | 1 |
| 🟦 | Current | 3 |
| 🟩 | Vent | 6 |
| 🟪 | Trench | 10 |
| 🟨 | Lantern | 15 |
| ⬛ | Empty net | 0 |

Each point is 75 m of depth. The default daily rollover is midnight UTC+8. Select **Start dive** to sign in and open the first question. Each question starts with three seconds of reading time, followed by 25 seconds to answer. The answer timer pauses while the game checks a submission. At zero, the game sends the current answer in the field for a final ruling. Select **Start dive** after reopening the Activity to resume an unfinished dive.

## Discord setup

1. In the Discord Developer Portal, create or open the bot application. Enable **Guild Install** and **Activities**. [Discord Developer Portal](https://discord.com/developers/applications)
2. In **OAuth2**, add `https://127.0.0.1` under Redirects and save. Copy the OAuth2 **Client Secret** to `DISCORD_CLIENT_SECRET`. In `.env` also set `DISCORD_TOKEN` from the Bot page and `DECISION_API_KEY` from your decision provider. The running bot supplies the public application ID.
3. Give the Activity an HTTPS origin that Discord can reach. Point a reverse proxy or tunnel at the web service. Compose defaults to `127.0.0.1:8787`. In **Activities → URL Mappings**, map prefix `/` to the HTTPS hostname without the scheme. [Official Activity setup](https://docs.discord.com/developers/activities/building-an-activity)
4. Install the application in your server with `bot` and `applications.commands`. Members need **Use Activities** in the play channel. Give the bot **View Channel**, **Send Messages**, and **Embed Links** there. Grant **Send Messages in Threads** if members will use threads.
5. Launch **`/krillgrid`** in that server. A bot installed in exactly one server binds to it automatically. If it is already in several, set `DISCORD_GUILD_ID`. The binding persists in SQLite and an explicit ID takes precedence.

Slash commands use the Discord gateway. The website verifies the player's OAuth identity, server membership, and active Discord Activity instance before enabling play. Only the selected server can spend decision requests.

If the Activity says Discord sign-in needs an OAuth2 redirect, save `https://127.0.0.1` in the application's **OAuth2 → Redirects**, then select **Retry sign-in** in the Activity. Discord handles the redirect inside the window. [Discord’s redirect setup](https://docs.discord.com/developers/activities/building-an-activity#add-a-redirect-uri)

## Run it

**Docker Compose**

```sh
cp .env.example .env
# Fill in the bot token, OAuth2 client secret and decision API key.
docker compose up -d --build
docker compose logs -f bot
```

The `krillgrid-data` volume keeps the SQLite database and downloaded spelling files across rebuilds. After changing `.env`, run `docker compose up -d --force-recreate bot` to load the new values.

**Plain Node.js 24+**

```sh
npm ci
npm start
```

Use the same `.env` file. Plain installations use the ignored `data/` directory and listen at `127.0.0.1:8787` by default. Override these with `KRILLGRID_DATA_DIR`, `KRILLGRID_HTTP_HOST`, or `KRILLGRID_HTTP_PORT`. Compose uses `KRILLGRID_BIND` and `KRILLGRID_WEB_PORT` for the host-side address. Keep one bot process per database.

Run `npm run preview` for a playable browser preview on your own machine. Preview binds to loopback, uses a temporary database, and scores curated answers and their aliases locally.

## Decision providers

Set `DECISION_PROVIDER` to select a protocol. Each preset has a default URL and model. Set `DECISION_API_URL` to a full endpoint and `DECISION_MODEL` to override either preset value.

| Provider | Default endpoint | Default model |
| --- | --- | --- |
| `openai` | `https://api.openai.com/v1/decisions` | `gpt-6-luna` |
| `jev` | `https://api.typesafe.ai/v1/systemone` | `jev-latest` |
| `openrouter` | `https://openrouter.ai/api/alpha/decisions` | `typesafe/jev-latest` |
| `venice` | `https://api.venice.ai/api/v1/decisions` | `jev-latest` |
| `openai-chat` | `https://api.openai.com/v1/chat/completions` | `gpt-4.1-mini` |

Use `jev` with other System One-compatible endpoints. Use `openai-chat` for Chat Completions-compatible services that support JSON object mode. [OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions), [TypeSafe System One](https://api.typesafe.ai/redoc), [OpenRouter Decisions](https://openrouter.ai/blog/tutorials/jev-vs-llm-when-to-use-each/), [Venice Decisions](https://docs.venice.ai/api-reference/endpoint/decisions/create)

The bot checks curated answers, aliases, and clear typos locally. It downloads and verifies [SymSpell's corpus-trained English unigram and bigram frequency data](https://github.com/wolfgarbe/SymSpell) on first run. The local model ranks spelling candidates and curated examples for the judge. The pretrained files are kept in the data directory and are absent from the repository and image layers.

On a cache miss, the provider receives the prompt, rules, normalized answer, spelling candidates, and curated rarity examples. One request asks which reading fits and separately estimates the rarity of each candidate. Clear singular and plural forms share a ruling and rarity. Prompts about exact spellings or names preserve their literal forms. An unconventional answer can score when it meets the question's conditions. The bot saves the selected reading and tier per judging version. The provider receives no Discord IDs, guild metadata, or tokens other than its own authentication key.

Players in the selected Discord server can submit new answers to the configured decision provider. The provider handles usage and billing. Curated and cached answers require no API call. [OpenAI Decisions usage](https://developers.openai.com/api/docs/guides/decisions#monitor-usage)

## Edit the questions

[`puzzles/daily.json`](puzzles/daily.json) is the playable seven-question sample and format reference. Set `rotationStart` to the first date of your rotation. Add seven-question sets under `rotation`, or schedule a set under `dated` with a `YYYY-MM-DD` key. Each question needs a unique ID, a prompt, judging rules, and curated answers with optional aliases. Use `drift`, `current`, `vent`, `trench`, or `lantern` for answer tiers.

Use `letterCount` for an exact single-word letter count or `answerSuffix` for an exact ending. The app checks those conditions locally for the submitted text and any spelling corrections.

Use optional `equivalentAnswers` entries with a `name` and `aliases` to share one judge ruling across labels for the same concept. Curated answers can set a fixed tier instead.

Keep judging rules focused on the conditions the prompt actually requires. Include both obvious and unusual examples across the curated tiers so the judge has a useful range for that question.

Set `KRILLGRID_PUZZLE_PATH` to use a different puzzle file. With Docker, copy the file into the persistent volume with `docker compose cp your-puzzles.json bot:/var/lib/krillgrid/daily.json`, set `KRILLGRID_PUZZLE_PATH=/var/lib/krillgrid/daily.json` in `.env`, and recreate the container.

The first play interaction freezes the day's question text and order in SQLite. Updates to a question's judging rules or curated answers apply to future submissions when its ID and prompt text still match. To replace an already-published day deliberately, stop the bot and run `node src/index.js --reset-today` against its data directory before restarting it. This archives today's previous edition and opens fresh runs.

## Verify

```sh
npm run check
npm test
npm run check:decision
```

`check` builds the Activity, validates the puzzle pack, loads the spelling model, and checks a temporary SQLite database. `test` runs the automated suite without charging an API. `check:decision` sends a valid and an invalid answer to the configured provider.

The animated ocean uses an original tall environment illustration generated with ImageGen. The prompt called for a continuous cross-section from twilight surf to deep-sea vents. The scene was reduced to 480×720, palette-quantized, and rendered alongside a separately drawn pixel submersible and animated marine life.

KrillGrid draws its rarity-driven descent and answer flow from the daily Krillion and Unlimited rules. Its Activity launch and channel streak reports are informed by Discord Wordle. [Krillion FAQ](https://krillion.io/faq), [Krillion's official Activity](https://krillion.io/privacy#discord-activity), [Unlimited rules](https://playdaily.org/krillion), [Discord Wordle FAQ](https://support-apps.discord.com/hc/en-us/articles/31598005086359-Wordle-FAQ)
