import { createHash } from 'node:crypto';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, Client, EmbedBuilder, Events, GatewayIntentBits,
  MessageFlags, SlashCommandBuilder,
} from 'discord.js';
import { MAX_POINTS, METRES_PER_POINT, ROUNDS, TIERS } from './puzzles.js';

const playButtonId = 'kg:launch';
const command = new SlashCommandBuilder().setName('krillgrid')
  .setDescription('Launch the KrillGrid daily dive Activity.').toJSON();
const days = (count) => count === 1 ? '1 day' : count + ' days';
const nonce = (...fields) => createHash('sha256').update(fields.join(':')).digest('base64url').slice(0, 24);
const metres = (points) => (points * METRES_PER_POINT).toLocaleString('en-US') + ' m';

export function publicCard(dive, user, crewStreak) {
  const score = '<@' + user + '> reached **' + metres(dive.points) + '** · **' + dive.points + '/' + MAX_POINTS + ' points**';
  const tiles = dive.results.map(({ tier }) => TIERS[tier].tile).join('');
  const embed = new EmbedBuilder()
    .setColor(crewStreak ? 0xffc477 : 0x58e1cf)
    .setTitle(crewStreak ? '🔥 KrillGrid crew streak · ' + days(crewStreak) : 'KrillGrid · Dive report')
    .setDescription(score + '\n' + tiles)
    .setFooter({ text: dive.day + '  ·  Personal streak ' + days(dive.streak) });
  return {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(playButtonId).setLabel('Play KrillGrid').setStyle(ButtonStyle.Primary),
    )],
    allowedMentions: { parse: [], repliedUser: false },
  };
}

export async function handleLaunchInteraction(interaction, { scopedGuild, discordSecret }) {
  const isCommand = interaction.isChatInputCommand() && interaction.commandName === 'krillgrid';
  const isLaunchButton = interaction.isButton() && interaction.customId === playButtonId;
  if (!isCommand && !isLaunchButton) return;

  const reply = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
  try {
    if (!scopedGuild || interaction.guildId !== scopedGuild) {
      await reply('KrillGrid is available in the configured server.');
    } else if (!discordSecret) {
      await reply('KrillGrid is online. Set DISCORD_CLIENT_SECRET to enable Activity sign-in.');
    } else {
      await interaction.launchActivity();
    }
  } catch (error) {
    console.error('Discord Activity launch failed.', error.code ?? error.name);
    if (!interaction.replied) {
      await reply('The Activity couldn’t launch. Check that Activities are enabled for KrillGrid and allowed in this channel.')
        .catch(() => {});
    }
  }
}

export async function startBot({ config, store }) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  const announcing = new Map();
  let scopedGuild = null;
  let sync = Promise.resolve();
  let lastScopeStatus = '';
  let closing = false;
  let redirectCheck;
  let redirectCheckAt = 0;

  function oauthRedirectReady() {
    if (!redirectCheck || Date.now() >= redirectCheckAt) {
      redirectCheckAt = Date.now() + 5_000;
      redirectCheck = (async () => {
        try {
          const response = await fetch('https://discord.com/api/v10/applications/@me', {
            headers: { Authorization: 'Bot ' + config.discordToken },
            signal: AbortSignal.timeout(2500),
            redirect: 'error',
          });
          if (!response.ok) return null;
          const { redirect_uris: redirects } = await response.json();
          return Array.isArray(redirects) ? redirects.length > 0 : null;
        } catch {
          return null;
        }
      })();
    }
    return redirectCheck;
  }

  function scopeStatus(message) {
    if (lastScopeStatus !== message) console.log(message);
    lastScopeStatus = message;
  }

  function refreshScope() {
    sync = sync.then(async () => {
      if (!client.isReady()) return;
      let target = config.guildId ?? store.boundGuild();
      if (!target && client.guilds.cache.size === 1) target = store.bindGuild(client.guilds.cache.firstKey());
      if (!target || !client.guilds.cache.has(target)) {
        scopedGuild = null;
        scopeStatus(target ? 'Waiting for the selected Discord server to install KrillGrid.'
          : 'Waiting for exactly one Discord server, or an explicit DISCORD_GUILD_ID.');
        return;
      }
      if (scopedGuild === target) return;
      await client.application.commands.create(command, target);
      scopedGuild = target;
      scopeStatus('KrillGrid registered /krillgrid in Discord server ' + target + '.');
      flushReports();
    }).catch((error) => console.error('Discord command registration failed.', error.code ?? error.name));
  }

  client.once(Events.ClientReady, refreshScope);
  client.on(Events.GuildCreate, refreshScope);
  client.on(Events.GuildDelete, refreshScope);
  client.on(Events.ShardResume, refreshScope);
  client.on(Events.Error, (error) => console.error('Discord client error.', error.code ?? error.name));
  client.on(Events.InteractionCreate, (interaction) =>
    handleLaunchInteraction(interaction, { scopedGuild, discordSecret: config.discordSecret }));

  async function send(channelId, payload) {
    const channel = await client.channels.fetch(channelId);
    if (channel?.guildId !== scopedGuild || !channel?.isSendable()) throw new Error('Channel is unavailable.');
    await channel.send({ ...payload, enforceNonce: true });
  }

  function deliverReport(report) {
    const key = report.day + ':' + report.user;
    if (closing || !scopedGuild || announcing.has(key)) return;
    const pending = (async () => {
      try {
        const dive = store.readDive(report.day, report.user);
        if (!dive || dive.finished !== report.finished) return;
        const crew = store.crew(report.channel, report.day);
        const crewStreak = crew?.finisher === report.user && !crew.posted ? crew.streak : null;
        await send(report.channel, {
          ...publicCard(dive, report.user, crewStreak),
          nonce: nonce('result', report.channel, report.day, report.user, report.finished),
        });
        store.markReported(report);
      } catch (error) {
        if (!closing) {
          store.deferReport(report, Date.now() + 30_000);
          console.warn('Dive report could not be posted. Retrying.', error.code ?? error.name);
        }
      }
    })();
    announcing.set(key, pending);
    void pending.then(() => announcing.delete(key), (error) => {
      announcing.delete(key);
      console.error('Could not update the dive report queue.', error.code ?? error.name);
    });
  }

  function flushReports() {
    if (closing || !scopedGuild || !client.isReady()) return;
    for (const report of store.dueReports(Date.now())) deliverReport(report);
  }

  try {
    await client.login(config.discordToken);
  } catch (error) {
    client.destroy();
    throw new Error('Discord login failed (' + (error.code ?? error.name) + ').');
  }
  const retryReports = setInterval(flushReports, 15_000);
  retryReports.unref();

  return {
    scope: () => client.isReady() && scopedGuild ? { appId: client.application.id, guildId: scopedGuild } : null,
    oauthRedirectReady,
    async username(userId) {
      return (await client.users.fetch(userId)).username;
    },
    async close() {
      closing = true;
      clearInterval(retryReports);
      client.destroy();
      await Promise.allSettled(announcing.values());
    },
    announce(dive) {
      if (dive.round !== ROUNDS) return;
      const report = store.pendingReport(dive.day, dive.user);
      if (report && report.next_attempt <= Date.now()) deliverReport(report);
    },
  };
}
