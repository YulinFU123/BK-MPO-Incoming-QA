'use strict';
const { createSQLiteStateStore } = require('../../adapters/state/sqlite-state-store');
const { createModuleStateService } = require('../../application/module-state-service');
// Public synthetic test cipher only; real desktop always uses Windows safeStorage.
const key = Buffer.alloc(32, 7),
  crypto = require('node:crypto');
const encryption = {
  isEncryptionAvailable: async () => true,
  encryptString: async (value) => {
    const iv = crypto.randomBytes(12),
      c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const b = Buffer.concat([c.update(value, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), b]);
  },
  decryptString: async (b) => {
    const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  },
};
const context = () => ({ unlocked: true, epoch: 1, workspace: 'synthetic-crash' });
module.exports = { encryption, context };
if (require.main === module)
  (async () => {
    const store = await createSQLiteStateStore(process.argv[2]);
    const s = createModuleStateService({ store, encryption, context });
    await s.save({
      address: { scope: 'module', module: 'query' },
      data: { pageSize: 100 },
      expectedRevision: 0,
    });
    await store.close();
    const { DatabaseSync } = require('node:sqlite'),
      db = new DatabaseSync(process.argv[2]);
    db.exec('BEGIN IMMEDIATE;UPDATE heads SET revision=999;');
    process.stdout.write('UNCOMMITTED_READY\n');
    setInterval(() => {}, 1000);
  })().catch(() => process.exit(1));
