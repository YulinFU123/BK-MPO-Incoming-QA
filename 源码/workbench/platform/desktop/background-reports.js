'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { businessWeek } = require('../domain/analysis-studio');

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const workbook = day => '常用工序日报_' + day + '.xlsx';
const dateKey = date => [date.getFullYear(), date.getMonth() + 1, date.getDate()]
  .map((part, index) => String(part).padStart(index ? 2 : 4, '0')).join('-');

function backgroundReportDirectory(outputDirectory, workspaceFile, sourceId) {
  const identity = digest([path.resolve(workspaceFile).toLowerCase(), sourceId]).slice(0, 12);
  return path.join(outputDirectory, '自动日报-' + identity);
}

function lastFinishedDay(now) {
  const end = new Date(now);
  end.setDate(end.getDate() - (end.getHours() < 7 ? 2 : 1));
  return dateKey(end);
}

async function exists(file) {
  try { await fs.access(file); return true; }
  catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
}

async function checkpoint(file, state, check) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, JSON.stringify(state), {flag: 'wx'});
    check();
    await fs.rename(temp, file);
  } finally { await fs.rm(temp, {force:true}); }
}

function reportStamp(day, plan, rules) {
  const monday = businessWeek(day).start;
  const previous = new Date(day + 'T12:00:00');
  previous.setDate(previous.getDate() - 1);
  const dependencies = [];
  for (const date = new Date(monday + 'T12:00:00'); dateKey(date) <= day; date.setDate(date.getDate() + 1)) {
    const key = dateKey(date);
    dependencies.push([key, plan.defects[key], plan.production[key]]);
  }
  return digest([rules, plan.defects[dateKey(previous)], dependencies, plan.workbenchProduction?.[day]]);
}

async function runBackgroundReports({ source, production, settings, body, request, check, workspaceFile,
  databaseDirectory, outputDirectory, onProgress, now = new Date() }) {
  if (!path.isAbsolute(outputDirectory || '')) throw Error('请先选择自动日报的保存目录。');
  const base = await fs.realpath(outputDirectory);
  if (!(await fs.stat(base)).isDirectory()) throw Error('日报保存位置必须是文件夹。');
  const directory = backgroundReportDirectory(base, workspaceFile, source.id);
  const identity = path.basename(directory);
  const charts = body.workbenchCharts || [];
  const chartProductionIds = new Set(charts.filter(chart => chart.query.metric === 'rate').map(chart => chart.productionId));
  const inputs = [source, production].filter(Boolean);
  for (const selected of body.config.sources || []) {
    if (selected.kind === 'production' && selected.confirmed && selected.id !== production?.id &&
        chartProductionIds.has(selected.id)) inputs.push(selected);
  }
  for (const input of inputs) {
    if (input.folder && !input.filePath) {
      const location = await fs.realpath(input.folder);
      if (path.relative(location, directory) === '')
        throw Error('导入目录与生成的日报目录相同，请选择其他来源或保存位置。');
    }
  }
  const tag = path.join(directory, '.background-owner');
  try {
    await fs.mkdir(directory);
    await fs.writeFile(tag, identity, {flag:'wx'});
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if ((await fs.lstat(directory)).isSymbolicLink() || !(await exists(tag)) ||
        (await fs.readFile(tag, 'utf8')) !== identity) throw Error('保存位置已有同名文件夹，请选择其他位置。');
  }
  const stateFile = path.join(databaseDirectory, 'background-daily-' + digest([directory]).slice(0, 16) + '.json');
  const state = await exists(stateFile) ? JSON.parse(await fs.readFile(stateFile, 'utf8'))
    : { initialized:false, defects:{}, reports:{}, scans:{}, outstanding:[] };
  if (!Array.isArray(state.outstanding) || !state.scans || !state.reports || !state.defects ||
      ![...Object.keys(state.reports), ...state.outstanding].every(key => /^\d{4}-\d{2}-\d{2}$/.test(key)))
    throw Error('后台日报进度记录无法识别，请核对后恢复。');
  check();
  const lastScans = digest(state.scans);
  let importedRows = 0, revision = 0;
  const warnings = [];
  for (const input of inputs) {
    const result = await request({action:'scan', sourceId:input.id});
    revision = result.revision;
    const pending = result.files.filter(file => file.status !== '未变化');
    const stamp = digest([input, pending.map(file => [file.name, file.size, file.modified])]);
    if (pending.length && state.scans[input.id] !== stamp) {
      onProgress?.('正在导入' + input.name);
      const imported = await request({action:'import', sourceId:input.id, names:pending.map(file => file.name)});
      const failed = imported.files.filter(file => file.error);
      importedRows += imported.importedRows;
      revision = imported.revision;
      if (failed.length) {
        const messages = failed.map(file => file.name + '：' + file.error);
        if (input !== source) throw Error(messages.join('；'));
        warnings.push(...messages);
        // Successful files are already committed separately; retry the remaining files on every scan.
        delete state.scans[input.id];
        continue;
      }
    }
    state.scans[input.id] = stamp;
  }
  const through = lastFinishedDay(now);
  const {manualProduction, ...layout} = settings;
  const configuredCapacity = digest(manualProduction || []);
  const rules = digest([inputs, charts, layout, body.query.filters, body.query.ignorePendingDecisions,
    body.templateMap, body.calendar, body.config.templateMaps, body.config.activeTemplateMap]);
  // A foreground import may already have consumed every changed file. Always consult the database revision.
  const unchanged = state.initialized && !state.outstanding.length && state.revision === revision &&
    state.rules === rules && state.configuredCapacity === configuredCapacity && state.through === through;
  const missing = new Set();
  for (const day of Object.keys(state.reports)) {
    if (!await exists(path.join(directory, workbook(day)))) missing.add(day);
  }
  if (unchanged && !missing.size) {
    if (lastScans !== digest(state.scans)) await checkpoint(stateFile, state, check);
    return {status:Object.keys(state.reports).length ? 'unchanged' : 'empty',
      importedRows, reports:[], skippedDays:[], warnings, directory};
  }
  const input = {...body, sourceId:source.id, revision};
  const plan = await request({...input, action:'backgroundDailyPlan', through});
  const matched = new Set(plan.days);
  const needed = new Set(state.outstanding);
  if (!state.initialized && plan.days.length) needed.add(plan.days.at(-1));
  if (state.initialized) {
    for (const day of plan.days) {
      if (state.defects[day] !== plan.defects[day]) needed.add(day);
    }
    if (rules !== state.rules && plan.days.length) needed.add(plan.days.at(-1));
  }
  for (const [day, stamp] of Object.entries(state.reports)) {
    if (!matched.has(day) || missing.has(day) || reportStamp(day, plan, rules) !== stamp) needed.add(day);
  }
  for (const day of needed) {
    if (!Object.hasOwn(state.reports, day) && !state.outstanding.includes(day) &&
        await exists(path.join(directory, workbook(day))))
      throw Error('已有同名日报 ' + workbook(day) + '，请先移开该文件，后台会重试。');
  }
  state.outstanding = [...needed].sort();
  state.initialized = true;
  state.revision = revision;
  state.through = through;
  state.rules = rules;
  state.configuredCapacity = configuredCapacity;
  state.defects = plan.defects;
  await checkpoint(stateFile, state, check);
  const reports = [], skippedDays = [];
  for (const day of [...state.outstanding]) {
    check();
    const target = path.join(directory, workbook(day));
    if (matched.has(day)) {
      const temp = path.join(directory, '.background-' + randomUUID() + '.xlsx');
      try {
        onProgress?.('正在生成 ' + day + ' 日报');
        const result = await request({...input, action:'backgroundDailyWorkbook',
          query:{...body.query, range:'custom', start:day, end:day}, output:temp});
        if (result.reports?.length !== 1) throw Error('日报数据发生变化，稍后将重新核对。');
        check();
        await fs.rename(temp, target);
        state.reports[day] = reportStamp(day, plan, rules);
        reports.push({date:day, file:target});
      } catch (error) {
        if (['EACCES','EBUSY','EPERM'].includes(error.code))
          throw Error('无法更新 ' + workbook(day) + '。请检查保存目录权限或关闭已打开的报表，后台会重试。');
        throw error;
      } finally { await fs.rm(temp, {force:true}); }
    } else {
      // An unreadable input has an unknown business date. Keep the last published report
      // until a clean scan confirms that its filtered population really disappeared.
      if (warnings.length && state.reports[day]) continue;
      if (state.reports[day] && await exists(target)) {
        const archive = path.join(directory, '已撤回');
        await fs.mkdir(archive, {recursive:true});
        check();
        await fs.rename(target, path.join(archive, day + '-' + randomUUID() + '.xlsx'));
      }
      delete state.reports[day];
      skippedDays.push(day);
    }
    state.outstanding = state.outstanding.filter(pending => pending !== day);
    await checkpoint(stateFile, state, check);
  }
  return {status:reports.length || skippedDays.length ? 'updated' : plan.days.length ? 'unchanged' : 'empty',
    importedRows, reports, skippedDays, warnings, directory};
}

module.exports = {runBackgroundReports, lastFinishedDay, backgroundReportDirectory};
