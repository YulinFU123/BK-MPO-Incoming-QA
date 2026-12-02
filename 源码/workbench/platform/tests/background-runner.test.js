'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createBackgroundRunner } = require('../desktop/background-runner');
const { createBackgroundTray, trayGuid } = require('../desktop/background-tray');

async function setup(t, job) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'background-daily-'));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  const output = path.join(dir,'reports');
  await fs.mkdir(output);
  const session = {unlocked:true, sessionId:1, mode:'file', file:path.join(dir,'workspace.eap')};
  const source = {id:'daily', kind:'defects', confirmed:true, folder:dir};
  let saved = {data:{enabled:false,sourceId:'',outputFolder:''}, revision:0};
  let picker = async () => output;
  const request = [], opened = [], memory = {
    async readModuleState(a) {
      return structuredClone(a.module === 'analysis-studio' ? {data:{sources:[source]}} : saved);
    },
    async saveModuleState(row) {
      assert.equal(row.address.module, 'background-reports');
      assert.equal(row.expectedRevision, saved.revision);
      saved = { data:structuredClone(row.data), revision:saved.revision + 1 };
    },
  };
  const make = () => createBackgroundRunner({context:() => ({...session}), memory,
    chooseFolder:() => picker(), openDirectory: async dir => { opened.push(dir); return ''; },
    runDaily: async options => {
      request.push({sourceId:options.sourceId, outputDirectory:options.outputDirectory});
      return job ? job(options) : {status:'updated', importedRows:7,reports:[{date:'2026-11-12'}]};
    }});
  return {make,request,opened,dir,output,source,session,setPicker:fn => { picker=fn; }};
}

test('tray runs only the saved workspace source and folder, survives restart and respects disable', async t => {
  const f = await setup(t);
  const runner = f.make();
  assert.equal(await runner.canRunHidden(),false);
  await runner.check();
  assert.equal(f.request.length,0);
  const enabled = await runner.configure(true,'daily');
  assert.equal(enabled.outputFolder,f.output);
  assert.equal(await runner.canRunHidden(),true);
  const reopened = f.make();
  await reopened.openFolder();
  assert.equal(f.opened.at(-1),f.output);
  await fs.mkdir(enabled.reportDirectory);
  await reopened.openFolder();
  assert.equal(f.opened.at(-1),enabled.reportDirectory);
  await reopened.check();
  assert.deepEqual(f.request,[{sourceId:'daily', outputDirectory:f.output}]);
  const status = await reopened.status();
  assert.match(status.lastMessage,/7 条，已更新 1 份日报/);
  assert.ok(Date.parse(status.lastRun));
  f.setPicker(async () => null);
  assert.equal((await reopened.configure(true,'daily')).enabled, true);
  f.source.confirmed=false;
  await assert.rejects(reopened.canRunHidden(),/确认不良来源/);
  await reopened.configure(false);
  assert.equal(await reopened.canRunHidden(),false);
  await reopened.check();
  assert.equal(f.request.length,1);
});

test('a report generated from available inputs identifies the files still awaiting retry', async t => {
  const warning = '11月12日.xlsx：文件被占用';
  let blocked = true;
  const f = await setup(t, () => ({
    status: 'updated', importedRows: 7, reports: [{date:'2026-11-11'}], warnings: blocked ? [warning] : [],
  }));
  const runner = f.make();
  await runner.configure(true, 'daily');
  await runner.check();
  assert.deepEqual((await runner.status()).warnings, [warning]);
  assert.match((await runner.status()).lastMessage, /1 个文件待重试.*已更新 1 份日报/);
  blocked = false;
  await runner.check();
  assert.deepEqual((await runner.status()).warnings, []);
});

test('changing workspace during folder picker cannot enable the new workspace or write outputs to the source', async t => {
  const f=await setup(t), runner=f.make();
  f.setPicker(async () => f.dir);
  const configured = await runner.configure(true,'daily');
  assert.equal(configured.outputFolder,f.dir);
  await fs.mkdir(configured.reportDirectory);
  f.source.folder = configured.reportDirectory;
  await assert.rejects(runner.configure(true,'daily'),/误当作导入文件/);
  await runner.configure(false);
  f.setPicker(async () => { f.session.sessionId++; return f.output; });
  await assert.rejects(runner.configure(true,'daily'),/重新打开/);
  assert.equal((await runner.status()).enabled,false);
  f.session.mode='demo';
  await assert.rejects(runner.configure(true,'daily'),/本机工作区/);
});

test('overlapping checks share one run and a lock drains it before work can resume', async t => {
  let finish, started, current;
  const start = new Promise(resolve=>{ started=resolve; });
  const f=await setup(t, options => new Promise(resolve => {
    current=options;
    options.onProgress('正在生成日报');
    finish=resolve;
    started();
  })), runner=f.make();
  await runner.configure(true,'daily');
  const first=runner.check();
  assert.equal(runner.check(),first);
  await start;
  assert.equal((await runner.status()).running,true);
  assert.equal((await runner.status()).lastMessage,'正在生成日报');
  assert.equal(current.shouldContinue(),true);
  const pause=runner.pause();
  assert.equal(current.shouldContinue(),false);
  finish({status:'unchanged', reports:[]});
  await pause;
  await runner.check();
  assert.equal(f.request.length,1);
  assert.equal((await runner.status()).running,false);
  runner.resume();
});

test('tray keeps a restore control when hidden and distinguishes checking from explicit exit', () => {
  const icon=new EventEmitter();
  let menu, visible=true, focused=false, minimized=true, checks=0, quits=0, destroyed=false;
  Object.assign(icon,{setContextMenu:items=>{menu=items;},setToolTip:()=>{},destroy:()=>{destroyed=true;}});
  const window={isVisible:()=>visible,hide:()=>{visible=false;},show:()=>{visible=true;},
    isMinimized:()=>minimized,restore:()=>{minimized=false;},focus:()=>{focused=true;},isDestroyed:()=>false};
  let created=0, settings=0;
  const tray=createBackgroundTray({window,createIcon:()=>{created++;return icon;},buildMenu:m=>m,
    check:()=>checks++,quit:()=>quits++,openSettings:()=>settings++});
  tray.ensure();
  assert.equal(visible,true);
  assert.equal(tray.isReady(),true);
  assert.equal(menu.find(i=>i.label==='立即检查日报').enabled,false);
  tray.park();
  assert.equal(tray.isParked(),true);
  tray.setEnabled(true);
  assert.equal(menu.find(i=>i.label==='立即检查日报').enabled,true);
  menu.find(i=>i.label==='立即检查日报').click();
  assert.deepEqual([checks,quits,visible],[1,0,false]);
  icon.emit('click');
  assert.deepEqual([visible,minimized,focused,tray.isParked()],[true,false,true,false]);
  tray.setEnabled(false);
  tray.park();
  menu.find(i=>i.label==='后台设置').click();
  assert.deepEqual([created,settings,visible,destroyed],[1,1,true,false]);
  tray.park();
  menu.find(i=>i.label==='完全退出').click();
  assert.equal(quits,1);
  tray.dispose();
  assert.equal(destroyed,true);
  assert.equal(tray.isReady(),false);
});

test('unsuccessful tray setup never hides the window and can be retried', () => {
  let attempts=0, hides=0, destroyed=0;
  const tray=createBackgroundTray({window:{hide:()=>hides++}, buildMenu: template=>template, createIcon:()=>{
    attempts++;
    return {setToolTip(){if(attempts===1) throw Error('shell unavailable');},
      setContextMenu(){},on(){},destroy(){destroyed++;}};
  }});
  assert.throws(()=>tray.park(),/shell unavailable/);
  assert.deepEqual([hides,destroyed,tray.isReady()],[0,1,false]);
  tray.park();
  assert.deepEqual([hides,attempts,tray.isReady()],[1,2,true]);
});

test('Windows tray identity survives an update in place and isolates rollback and test profiles', () => {
  const exe='D:/current/App.exe';
  const id=trayGuid(exe);
  assert.match(id,/^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(trayGuid('d:/CURRENT/App.exe'),id);
  assert.notEqual(trayGuid('D:/previous/App.exe'),id);
  assert.notEqual(trayGuid(exe,'D:/qa'),id);
  assert.notEqual(trayGuid(exe,'D:/qa'),trayGuid(exe,'D:/qa2'));
});
