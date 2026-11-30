import { once } from 'node:events';
import { access, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createActivityServer } from './activity-server.js';
import { startBot } from './bot.js';
import { loadConfig, root } from './config.js';
import { createDecider } from './decision.js';
import { createGame } from './game.js';
import { dateKey, loadPuzzles } from './puzzles.js';
import { loadSpeller } from './spelling.js';
import { openStore } from './store.js';

async function main() {
  const config = loadConfig();
  const puzzles = loadPuzzles(config.puzzlePath);
  const decide = createDecider(config.decision);
  if (process.argv.includes('--check-decision')) {
    const question = {
      prompt: 'Name a material that dampens sound.',
      rule: 'Accept materials commonly used to absorb or dampen sound.',
    };
    const anchors = [{ name: 'acoustic foam', tier: 'drift' }, { name: 'cork', tier: 'vent' }];
    const [material, unrelated] = await Promise.all([
      decide({ question, answer: 'felt', anchors }),
      decide({ question, answer: 'flashlight', anchors }),
    ]);
    if (material.tier === 'miss' || unrelated.tier !== 'miss') throw new Error('Decision API answer check failed.');
    console.log('Decision API accepted felt (' + material.tier + ') and rejected flashlight.');
    return;
  }
  if (process.argv.includes('--reset-today')) {
    await mkdir(config.dataDir, { recursive: true });
    const store = openStore(join(config.dataDir, 'krillgrid.sqlite'));
    try {
      const day = dateKey(config.timeZone);
      const outcome = store.resetEdition(day, puzzles.forDay(day), Date.now());
      console.log(outcome.changed
        ? 'Reset ' + day + ' to the new questions. Archived dive records: ' + outcome.runs
        : 'The current puzzle already matches the question bank for ' + day + '.');
    } finally {
      store.close();
    }
    return;
  }

  const assets = ['index.html', 'app.js', 'app.css', 'assets/ocean.webp'];
  await Promise.all(assets.map((name) => access(join(root, 'dist', name)))).catch(() => {
    throw new Error('The Activity assets are missing. Run npm run build.');
  });
  await mkdir(config.dataDir, { recursive: true });
  const speller = await loadSpeller(join(config.dataDir, 'spelling'));
  const check = process.argv.includes('--check');
  const preview = process.argv.includes('--preview');
  const offline = check || preview;
  const store = openStore(offline ? ':memory:' : join(config.dataDir, 'krillgrid.sqlite'));
  if (!offline) store.resumeInterruptedChecks(Date.now());
  const gameConfig = offline ? { ...config, decision: { ...config.decision, key: '' } } : config;
  const game = createGame({ config: gameConfig, puzzles, speller, store, decide });
  if (check) {
    try {
      const state = game.context(game.today(), 'local-check', null);
      if (!game.startRound(state).dive.deadline) throw new Error('Could not start a scan.');
      console.log('Checked the Activity bundle, question bank, spelling model and SQLite.');
    } finally {
      store.close();
    }
    return;
  }

  const bot = !preview && config.discordToken ? await startBot({ config, store }) : {
    scope: () => null,
    close() {},
  };
  const host = preview ? '127.0.0.1' : config.httpHost;
  const server = createActivityServer({ config, game, store, bot, preview });
  server.listen(config.httpPort, host);
  try {
    await once(server, 'listening');
  } catch (error) {
    bot.close();
    store.close();
    throw error;
  }
  if (preview) console.log('Local Activity preview at http://' + host + ':' + config.httpPort);
  else if (!config.discordToken) console.log('KrillGrid is staged. Set DISCORD_TOKEN and recreate the container.');
  else if (!config.discordSecret) console.log('The Discord bot is online. Set DISCORD_CLIENT_SECRET to enable Activity sign-in.');
  else console.log('KrillGrid Activity is serving on port ' + config.httpPort + '.');
  if (!preview && config.discordToken && !config.decision.key) {
    console.log('Set DECISION_API_KEY to enable judging for unlisted answers.');
  }
  const stop = () => {
    server.close(async () => {
      await bot.close();
      store.close();
    });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
