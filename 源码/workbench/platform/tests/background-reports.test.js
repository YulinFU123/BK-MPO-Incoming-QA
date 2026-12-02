'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {runBackgroundReports, lastFinishedDay} = require('../desktop/background-reports');

test('finished day advances at seven, including month boundaries', () => {
  assert.equal(lastFinishedDay(new Date(2026, 11, 1, 6, 59, 59)), '2026-11-29');
  assert.equal(lastFinishedDay(new Date(2026, 11, 1, 7)), '2026-11-30');
});

test('restart, foreground changes, WTD production corrections and interrupted publication', async t => {
  const root = await fs.mkdtemp(path.join(process.env.PLATFORM_TEST_ROOT || os.tmpdir(), 'background-daily-'));
  t.after(() => fs.rm(root, {force:true, recursive:true}));
  const days = ['2026-11-09','2026-11-10'];
  const plan = {days, defects:{[days[0]]:'a',[days[1]]:'b'}, production:{}};
  let revision = 1, detached = false, interrupt = false;
  const actions = [], source = {id:'quality', folder:root};
  const args = {source, settings:{}, body:{query:{filters:[]},config:{}}, workspaceFile:path.join(root,'业务.eap'),
    outputDirectory:root, databaseDirectory:root, now:new Date(2026,10,15,12),
    check() { if (detached) throw Error('工作区已锁定'); },
    async request(request) {
      actions.push(request.action);
      if (request.action === 'scan') return {files:[],revision};
      if (request.action === 'backgroundDailyPlan') return structuredClone(plan);
      assert.equal(request.action,'backgroundDailyWorkbook');
      await fs.writeFile(request.output,'data revision ' + revision, {flag:'wx'});
      if (interrupt) detached = true;
      return {reports:[{date:request.query.end}]};
    }};
  const run = () => runBackgroundReports(args);
  const first = await run();
  assert.deepEqual(first.reports.map(item=>item.date), [days[1]]);
  actions.length = 0;
  assert.equal((await run()).status,'unchanged');
  assert.deepEqual(actions,['scan']);
  days.push('2026-11-11');
  plan.defects[days[2]] = 'c';
  revision++;
  assert.deepEqual((await run()).reports.map(item=>item.date),[days[2]]);
  // Only an already managed report whose week contains the correction is refreshed.
  plan.production[days[1]] = 'more production';
  revision++;
  interrupt = true;
  await assert.rejects(run, /已锁定/);
  assert.equal(await fs.readFile(first.reports[0].file,'utf8'),'data revision 1');
  detached = interrupt = false;
  const retry = await run();
  assert.deepEqual(retry.reports.map(item=>item.date), days.slice(1));
  assert.equal(await fs.readFile(first.reports[0].file,'utf8'),'data revision 3');
  days.splice(1,1);
  revision++;
  const withdrawn = await run();
  assert.deepEqual(withdrawn.skippedDays,['2026-11-10']);
  assert.equal((await fs.readdir(path.join(first.directory,'已撤回'))).length,1);
  assert.equal((await run()).status,'unchanged');
});

test('a faulty defect file is retried while independent good reports are published and existing reports stay available', async t => {
  const root = await fs.mkdtemp(path.join(process.env.PLATFORM_TEST_ROOT || os.tmpdir(), 'daily-retry-'));
  t.after(() => fs.rm(root, {force:true, recursive:true}));
  const older = '2026-11-09', newer = '2026-11-10';
  let step = 0, revision = 1;
  const retries = [];
  const plan = {days:[older], defects:{[older]:'a'}, production:{}};
  const args = {source:{id:'s', folder:root}, settings:{}, body:{query:{filters:[]},config:{}},
    workspaceFile:path.join(root,'业务.eap'), outputDirectory:root, databaseDirectory:root,
    now:new Date(2026,10,14,9), check() {}, async request(req) {
      if (req.action === 'scan') {
        const names = step === 1 ? ['good.xlsx','bad.xlsx'] : step === 2 || step === 3 ? ['bad.xlsx'] : [];
        return {revision, files:names.map(name => ({name,status:'待核对',size:1,modified:2}))};
      }
      if (req.action === 'import') {
        retries.push(req.names);
        if (step === 1 || step === 3) revision++;
        return {revision, importedRows:step === 2 ? 0 : 1,
          files:step === 3 ? [{name:'bad.xlsx'}] : [{name:'bad.xlsx',error:'文件被占用'}]};
      }
      if (req.action === 'backgroundDailyPlan') return structuredClone(plan);
      await fs.writeFile(req.output,'day ' + req.query.end);
      return {reports:[{date:req.query.end}]};
    }};
  const first = await runBackgroundReports(args);
  const oldFile = first.reports[0].file;
  step = 1;
  plan.days = [newer]; plan.defects = {[newer]:'b'};
  const partial = await runBackgroundReports(args);
  assert.deepEqual(partial.reports.map(item=>item.date),[newer]);
  assert.match(partial.warnings[0],/bad.xlsx.*占用/);
  assert.equal(await fs.readFile(oldFile,'utf8'),'day ' + older);
  step = 2;
  assert.deepEqual((await runBackgroundReports(args)).warnings, partial.warnings);
  step = 3;
  const finished = await runBackgroundReports(args);
  assert.deepEqual(finished.skippedDays,[older]);
  assert.deepEqual(finished.warnings,[]);
  assert.deepEqual(retries,[['good.xlsx','bad.xlsx'],['bad.xlsx'],['bad.xlsx']]);
});

test('changing one BI chart or its separately bound production refreshes the managed daily workbook', async t => {
  const root = await fs.mkdtemp(path.join(process.env.PLATFORM_TEST_ROOT || os.tmpdir(), 'daily-charts-'));
  t.after(() => fs.rm(root, {force:true, recursive:true}));
  const day = '2026-11-10';
  const source = {id:'bi', kind:'defects', folder:root};
  const production = {id:'report-production', kind:'production', folder:root, confirmed:true};
  const capacity = {...production, id:'chart-production'};
  const chart = {id:'rate', query:{metric:'rate', filters:[]}, productionId:capacity.id};
  const plan = {days:[day], defects:{[day]:'same defects'}, production:{}, workbenchProduction:{[day]:'first'}};
  const scans = [];
  let revision = 1;
  const args = {source, production, settings:{}, body:{query:{filters:[]},
    workbenchCharts:[chart], config:{sources:[source, production, capacity]}},
    workspaceFile:path.join(root, 'test.eap'), databaseDirectory:root, outputDirectory:root,
    now:new Date(2026,10,12,10), check() {}, async request(req) {
      if (req.action === 'scan') { scans.push(req.sourceId); return {revision, files:[]}; }
      if (req.action === 'backgroundDailyPlan') return structuredClone(plan);
      assert.deepEqual(req.workbenchCharts, [chart]);
      await fs.writeFile(req.output, String(revision));
      return {reports:[{date:day}]};
    }};
  assert.equal((await runBackgroundReports(args)).reports.length, 1);
  assert.deepEqual(scans, [source.id, production.id, capacity.id]);
  assert.equal((await runBackgroundReports(args)).status, 'unchanged');
  chart.query.filters = [{field:'process', op:'notContains', values:['返修'], caseSensitive:false}];
  assert.equal((await runBackgroundReports(args)).reports.length, 1);
  plan.workbenchProduction[day] = 'corrected';
  revision++;
  assert.equal((await runBackgroundReports(args)).reports.length, 1);
  assert.equal((await runBackgroundReports(args)).status, 'unchanged');
});
