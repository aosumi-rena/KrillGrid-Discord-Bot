import { randomBytes } from 'node:crypto';
import { isSnowflake } from './config.js';

const discordApi = 'https://discord.com/api/v10';
const ticketLife = 45_000;
const sessionLife = 3_600_000;
const presenceLife = 60_000;
const maxTickets = 256;
const instanceFormat = /^[a-zA-Z0-9_-]{1,160}$/;
const mint = () => randomBytes(32).toString('base64url');

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createActivityAuth({ config, bot, request = fetch, now = Date.now }) {
  const tickets = new Map();
  const sessions = new Map();
  let exchanges = 0;

  function scope() {
    const current = bot.scope();
    if (!current?.appId || !current.guildId || !config.discordSecret) {
      throw new HttpError(503, 'The Discord Activity is waiting for its server configuration.');
    }
    return current;
  }

  async function discord(path, { method = 'GET', authorization, body } = {}) {
    const headers = authorization ? { Authorization: authorization } : {};
    if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    let response;
    try {
      response = await request(discordApi + path, {
        method, headers, body, redirect: 'error', signal: AbortSignal.timeout(5_000),
      });
    } catch {
      throw new HttpError(502, 'Discord is temporarily unreachable.');
    }
    if ([400, 401, 403, 404].includes(response.status)) return null;
    if (!response.ok) throw new HttpError(502, 'Discord is temporarily unavailable.');
    return response.json();
  }

  function prune(collection) {
    const time = now();
    for (const [key, item] of collection) if (time >= item.expires) collection.delete(key);
  }

  async function findInstance(appId, guildId, instanceId) {
    const instance = await discord('/applications/' + appId + '/activity-instances/' + instanceId, {
      authorization: 'Bot ' + config.discordToken,
    });
    if (instance?.application_id !== appId || instance.location?.guild_id !== guildId
        || instance.location?.kind !== 'gc' || !isSnowflake(instance.location?.channel_id)) {
      throw new HttpError(403, 'Open KrillGrid in the selected Discord server to play.');
    }
    return instance;
  }

  async function checkPlayer(player) {
    const { appId, guildId } = scope();
    if (player.guildId !== guildId) throw new HttpError(403, 'KrillGrid is not enabled in this server.');
    const instance = await findInstance(appId, guildId, player.instanceId);
    if (instance.location.channel_id !== player.channel || !instance.users?.includes(player.user)) {
      throw new HttpError(403, 'Join the Activity in Discord to continue.');
    }
    player.verified = now();
  }

  return {
    async exchange({ code, instanceId }) {
      const { appId, guildId } = scope();
      if (typeof code !== 'string' || code.length < 1 || code.length > 512
          || typeof instanceId !== 'string' || !instanceFormat.test(instanceId)) {
        throw new HttpError(400, 'Invalid Discord authorization.');
      }
      prune(tickets);
      if (exchanges >= 12 || tickets.size >= maxTickets) throw new HttpError(429, 'Try connecting again in a moment.');
      exchanges += 1;
      try {
        const instance = await findInstance(appId, guildId, instanceId);
        const token = await discord('/oauth2/token', {
          method: 'POST',
          body: new URLSearchParams({
            client_id: appId, client_secret: config.discordSecret, grant_type: 'authorization_code', code,
          }),
        });
        if (!token?.access_token) throw new HttpError(401, 'Discord could not authorize this window. Reopen KrillGrid.');
        const identity = await discord('/users/@me', { authorization: 'Bearer ' + token.access_token });
        if (!isSnowflake(identity?.id) || identity.bot) throw new HttpError(403, 'This account can’t play.');
        const member = await discord('/guilds/' + guildId + '/members/' + identity.id, {
          authorization: 'Bot ' + config.discordToken,
        });
        if (!member || member.pending) throw new HttpError(403, 'Only members of the configured server can play.');
        const ticket = mint();
        tickets.set(ticket, {
          user: identity.id, username: identity.username, guildId, instanceId,
          channel: instance.location.channel_id, expires: now() + ticketLife,
        });
        return { ticket, accessToken: token.access_token };
      } finally {
        exchanges -= 1;
      }
    },
    async connect(ticket) {
      prune(tickets);
      const player = tickets.get(ticket);
      if (!player) throw new HttpError(401, 'This Discord login expired. Reopen KrillGrid.');
      await checkPlayer(player);
      if (!tickets.delete(ticket)) throw new HttpError(401, 'This Discord login was already used.');
      prune(sessions);
      const session = mint();
      sessions.set(session, { ...player, expires: now() + sessionLife });
      return { session };
    },
    async player(authorization) {
      prune(sessions);
      const player = typeof authorization === 'string' && sessions.get(authorization.replace(/^Bearer /, ''));
      if (!player) throw new HttpError(401, 'Your session ended. Reopen KrillGrid in Discord.');
      if (scope().guildId !== player.guildId) throw new HttpError(403, 'KrillGrid is not enabled in this server.');
      if (now() - player.verified >= presenceLife) await checkPlayer(player);
      return player;
    },
  };
}
