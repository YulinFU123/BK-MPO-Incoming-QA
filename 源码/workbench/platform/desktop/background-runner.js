'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { constants } = require('node:fs');
const { PlatformError } = require('../domain/errors');
const { backgroundReportDirectory } = require('./background-reports');

const address = { scope: 'module', module: 'background-reports' };
const analysisAddress = { scope: 'module', module: 'analysis-studio' };
const disabled = { enabled: false, outputFolder: '', sourceId: '' };
const invalid = (message) => new PlatformError('BACKGROUND_REPORTS', message);

function createBackgroundRunner({ context, memory, chooseFolder, runDaily, openDirectory, onStatus = () => {} }) {
  let session, lastRun = '', lastMessage = '', lastWarnings = [], active = null, pauses = 0;
  const isFile = (c) => c.unlocked && c.mode === 'file' && c.file;
  const matches = (c) => {
    const now = context();
    return isFile(now) && now.file === c.file && now.sessionId === c.sessionId;
  };
  function requireSession(c) {
    if (!matches(c)) throw invalid('请重新打开要自动生成日报的工作区。');
  }
  function view(c, config) {
    if (session !== c.sessionId) {
      session = c.sessionId;
      lastRun = lastMessage = '';
      lastWarnings = [];
    }
    const reportDirectory = c.file && config.sourceId && config.outputFolder
      ? backgroundReportDirectory(config.outputFolder, c.file, config.sourceId) : '';
    return { ...config, reportDirectory, running: Boolean(active), lastRun, lastMessage, warnings: [...lastWarnings] };
  }
  async function load(c, key) {
    const saved = await memory.readModuleState(key);
    requireSession(c);
    if (saved.corrupt) throw invalid('请先恢复工作区的来源或后台日报配置。');
    return saved;
  }
  async function source(c, id) {
    const { data } = await load(c, analysisAddress);
    const found = data.sources.find(s => s.id === id && s.kind === 'defects' && s.confirmed && s.folder);
    if (!found) throw invalid('请先在「数据源与导入」确认不良来源和表头。');
    return found;
  }
  async function status() {
    const c = context();
    return view(c, isFile(c) ? (await load(c, address)).data : disabled);
  }
  async function canRunHidden() {
    const c = context();
    if (!isFile(c)) return false;
    const { data } = await load(c, address);
    if (!data.enabled) return false;
    await source(c, data.sourceId);
    await fs.access(data.outputFolder, constants.W_OK);
    return matches(c);
  }
  async function openFolder() {
    const c = context();
    const settings = await status();
    requireSession(c);
    if (!settings.outputFolder) throw invalid('请先选择日报保存目录。');
    let target = settings.reportDirectory;
    try {
      const stat = await fs.lstat(target);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw invalid('日报目录已被移动或替换。');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      target = settings.outputFolder;
    }
    if (!(await fs.stat(target)).isDirectory()) throw invalid('日报目录已被移动或替换。');
    requireSession(c);
    if (await openDirectory(target)) throw invalid('系统无法打开日报目录，请确认目录权限。');
    return settings;
  }
  async function pause() {
    pauses++;
    await active?.catch(() => {});
  }
  function resume() {
    pauses = Math.max(0, pauses - 1);
  }
  async function configure(enable, id) {
    const c = context();
    if (!isFile(c)) throw invalid('请先打开本机工作区。');
    const row = await load(c, address);
    let data = { ...row.data, enabled: false };
    if (enable) {
      if (typeof id !== 'string' || !id) throw invalid('请选择需要自动导入的不良来源。');
      const selected = await source(c, id);
      const folder = await chooseFolder();
      requireSession(c);
      if (!folder) return status();
      let output;
      try {
        output = await fs.realpath(folder);
        if (!(await fs.stat(output)).isDirectory()) throw Error();
        await fs.access(output, constants.W_OK);
      } catch {
        throw invalid('日报目录不可写或已断开，请选择可写的目录。');
      }
      const input = await fs.realpath(selected.folder).catch(() => path.resolve(selected.folder));
      if (path.relative(input, backgroundReportDirectory(output, c.file, id)) === '')
        throw invalid('自动生成的日报会被误当作导入文件，请更换日报保存位置。');
      data = { enabled: true, sourceId: id, outputFolder: output };
    } else if (!row.data.enabled) return view(c, row.data);
    await pause();
    try {
      requireSession(c);
      await memory.saveModuleState({ address, expectedRevision: row.revision, data });
      requireSession(c);
      view(c, data);
      lastRun = '';
      lastWarnings = [];
      lastMessage = enable ? '已开启，等待检查来源。' : '已停用。';
    } finally { resume(); }
    return status();
  }
  function check() {
    if (active) return active;
    if (pauses || !isFile(context())) return Promise.resolve();
    const c = context();
    const task = async () => {
      const { data } = await load(c, address);
      if (!data.enabled || pauses) return;
      view(c, data);
      try {
        lastMessage = '正在检查来源和日报…';
        const result = await runDaily({
          sourceId: data.sourceId, outputDirectory: data.outputFolder,
          shouldContinue: () => !pauses && matches(c),
          onProgress: message => {
            if (!matches(c) || typeof message !== 'string') return;
            lastMessage = message;
            onStatus(message);
          },
        });
        if (!matches(c)) return;
        lastRun = new Date().toISOString();
        if (result.status === 'updated') lastMessage = '已导入 ' + (result.importedRows || 0) +
          ' 条，已更新 ' + result.reports.length + ' 份日报。';
        else if (result.status === 'busy') lastMessage = '当前有其他导入或导出，稍后自动重试。';
        else if (result.status === 'empty') lastMessage = '尚无符合日报条件的数据。';
        else lastMessage = '来源与日报已是最新。';
        if (result.status !== 'busy') lastWarnings = result.warnings || [];
        if (lastWarnings.length) lastMessage = lastWarnings.length + ' 个文件待重试。日报只计入已成功导入的数据。' +
          (result.status === 'updated' ? lastMessage : '');
      } catch (error) {
        if (matches(c)) {
          lastRun = new Date().toISOString();
          lastMessage = error.message || '未完成检查，稍后自动重试。';
        }
      }
      if (matches(c)) onStatus(lastMessage);
    };
    active = task().finally(() => { active = null; });
    return active;
  }
  return { status, openFolder, configure, canRunHidden, check, pause, resume };
}
module.exports = { createBackgroundRunner };
