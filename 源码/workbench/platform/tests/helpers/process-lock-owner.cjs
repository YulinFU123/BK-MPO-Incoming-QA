'use strict';
const { createInterface } = require('node:readline');
const { acquireProcessLock } = require('../../adapters/encrypted/process-lock');
const { createUnifiedRepository } = require('../../adapters/encrypted/repository');
const file = process.argv[2],
  mode = process.argv[3];
let release;
const reply = (state) => process.stdout.write(JSON.stringify({ state, pid: process.pid }) + '\n');
createInterface({ input: process.stdin }).on('line', async (command) => {
  if (command === 'acquire') {
    try {
      if (mode === 'repository') {
        const repo = await createUnifiedRepository({
          file,
          password: 'Synthetic-crash-lock-2026!',
        });
        release = () => repo.close();
      } else release = acquireProcessLock(file);
      reply('owned');
    } catch (e) {
      reply(e.code || 'ERROR');
    }
  }
  if (command === 'release') {
    await release?.();
    process.exit(0);
  }
});
reply('ready');
