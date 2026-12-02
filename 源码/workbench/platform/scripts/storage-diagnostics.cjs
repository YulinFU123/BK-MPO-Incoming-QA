'use strict';

// Explicit QA preload only. Does not inspect production paths or payloads.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const requested = process.env.PLATFORM_STORAGE_DIAGNOSTICS;
const qaRoot = process.env.PLATFORM_QA_ROOT;
if (requested && qaRoot) {
  const root = path.resolve(qaRoot);
  const output = path.resolve(requested);
  const within = (file) => {
    if (typeof file !== 'string') return false;
    const relative = path.relative(root, path.resolve(file));
    return (
      relative !== '' &&
      relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    );
  };
  if (!within(output))
    throw new Error('Storage diagnostics must stay inside the isolated QA directory');
  fs.mkdirSync(output, { recursive: true });
  const rename = fs.renameSync;
  const logFile = path.join(output, `${process.pid}.jsonl`);
  let count = 0;
  const metadata = (file) => {
    try {
      const stat = fs.lstatSync(file);
      return {
        exists: true,
        regular: stat.isFile(),
        links: stat.nlink,
        readOnly: (stat.mode & 0o200) === 0,
      };
    } catch {
      return { exists: false };
    }
  };
  fs.renameSync = function (source, destination) {
    try {
      return rename.apply(fs, arguments);
    } catch (error) {
      if (count < 500 && within(source) && within(destination) && source.includes('.pending-')) {
        count++;
        try {
          fs.appendFileSync(
            logFile,
            JSON.stringify({
              schema: 'qa-rename-failure/v1',
              at: new Date().toISOString(),
              process: process.pid,
              targetToken: crypto
                .createHash('sha256')
                .update(path.resolve(destination))
                .digest('hex'),
              code: /^[A-Z0-9_]{1,64}$/.test(error.code || '') ? error.code : 'IO_ERROR',
              errno: Number.isInteger(error.errno) ? error.errno : null,
              syscall: error.syscall === 'rename' ? 'rename' : 'other',
              source: metadata(source),
              destination: metadata(destination),
            }) + '\n',
          );
        } catch {
          // A diagnostic failure must never replace the actual saving error.
        }
      }
      throw error;
    }
  };
}
