import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const isSnowflake = (value) => typeof value === 'string' && /^\d{17,22}$/.test(value);

const defaults = {
  openai: ['https://api.openai.com/v1/decisions', 'gpt-6-luna'],
  'openai-chat': ['https://api.openai.com/v1/chat/completions', 'gpt-4.1-mini'],
  jev: ['https://api.typesafe.ai/v1/systemone', 'jev-latest'],
  openrouter: ['https://openrouter.ai/api/alpha/decisions', 'typesafe/jev-latest'],
  venice: ['https://api.venice.ai/api/v1/decisions', 'jev-latest'],
};

function integer(env, key, fallback, min, max) {
  const value = Number(env[key]?.trim() || fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

export function loadConfig(env = process.env) {
  const provider = env.DECISION_PROVIDER?.trim() || 'openai';
  if (!Object.hasOwn(defaults, provider)) throw new Error('Unknown DECISION_PROVIDER.');
  const [defaultUrl, defaultModel] = defaults[provider];
  const url = env.DECISION_API_URL?.trim() || defaultUrl;
  const model = env.DECISION_MODEL?.trim() || defaultModel;
  const parsedUrl = new URL(url);
  if (!['http:', 'https:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
    throw new Error('DECISION_API_URL must be an HTTP(S) URL without embedded credentials.');
  }
  const guildId = env.DISCORD_GUILD_ID?.trim() || null;
  if (guildId && !isSnowflake(guildId)) throw new Error('DISCORD_GUILD_ID must be a Discord server ID.');
  const timeZone = env.PUZZLE_TIME_ZONE?.trim() || 'Asia/Singapore';
  new Intl.DateTimeFormat('en', { timeZone });
  return {
    discordToken: env.DISCORD_TOKEN?.trim() || '',
    discordSecret: env.DISCORD_CLIENT_SECRET?.trim() || '',
    guildId,
    timeZone,
    roundSeconds: integer(env, 'ROUND_SECONDS', 25, 15, 180),
    httpHost: env.KRILLGRID_HTTP_HOST?.trim() || '127.0.0.1',
    httpPort: integer(env, 'KRILLGRID_HTTP_PORT', 8787, 1, 65535),
    dataDir: resolve(env.KRILLGRID_DATA_DIR || resolve(root, 'data')),
    puzzlePath: resolve(env.KRILLGRID_PUZZLE_PATH || resolve(root, 'puzzles/daily.json')),
    decision: {
      provider,
      url,
      model,
      key: env.DECISION_API_KEY?.trim() || '',
    },
  };
}
