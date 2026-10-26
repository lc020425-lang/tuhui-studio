'use strict';
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const cp = require('node:child_process');
const root = path.resolve(__dirname, '..');
const runtime = path.join(root, '.aiproject', 'local');
const statePath = path.join(runtime, 'pids.json');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const endpoints = { api: 'http://127.0.0.1:3001/api/health', frontend: 'http://localhost:5173/', proxy: 'http://localhost:5173/api/health' };
async function checks() {
  const results=Object.fromEntries(await Promise.all(Object.entries(endpoints).map(async ([name,url]) => {
    try { const response=await fetch(url,{signal:AbortSignal.timeout(3000)}); await response.arrayBuffer(); return [name,response.ok || (name==='proxy' && response.status===401)]; }
    catch { return [name,false]; }
  })));
  let redis;
  try {
    const env=readJson(path.join(runtime,'environment.json'));
    const state=readJson(statePath);
    const worker=state.processes.find(entry=>entry.name==='worker');
    const Redis=require(path.join(root,'backend','node_modules','ioredis'));
    redis=new Redis(env.REDIS_URL,{lazyConnect:true,connectTimeout:1500,maxRetriesPerRequest:0,retryStrategy:()=>null});
    redis.on('error',()=>{});
    await redis.connect();
    const members=await redis.zrangebyscore('generation:workers:heartbeat',Date.now()+1,'+inf');
    results.worker=Boolean(worker && members.some(member=>member.startsWith(`tuhui-local-dev:${worker.pid}:`)));
  } catch { results.worker=false; }
  finally { if(redis) redis.disconnect(); }
  return results;
}
async function freePort(port) {
  await new Promise((resolve,reject) => {
    const server=net.createServer();
    server.once('error',()=>reject(new Error(`Port ${port} is already in use. Run scripts/stop-local.ps1 first.`)));
    server.listen(port,'0.0.0.0',()=>server.close(resolve));
  });
}
async function start() {
  const config=readJson(path.join(runtime,'runtime.json'));
  const env={...process.env,...readJson(path.join(runtime,'environment.json'))};
  for (const port of [3001,3088,5173]) await freePort(port);
  for (const name of config.containers) {
    const running=cp.execFileSync(config.dockerPath,['inspect','--format','{{.State.Running}}',name],{encoding:'utf8',windowsHide:true}).trim();
    if(running!=='true') cp.execFileSync(config.dockerPath,['start',name],{windowsHide:true,stdio:'ignore'});
  }
  fs.mkdirSync(path.join(runtime,'logs'),{recursive:true});
  const processes=[];
  const save=()=>fs.writeFileSync(statePath,JSON.stringify({root,startedAt:new Date().toISOString(),mode:'development',processes},null,2));
  function spawn(name,script,cwd,args,extra={},nodeArgs=[]) {
    if(!fs.existsSync(script)) throw new Error(`Missing dependency: ${script}`);
    const log=fs.openSync(path.join(runtime,'logs',name+'.log'),'a');
    const startedAt=new Date().toISOString();
    const child=cp.spawn(process.execPath,[...nodeArgs,script,...args],{cwd,env:{...env,...extra},stdio:['ignore',log,log],detached:true,windowsHide:true});
    fs.closeSync(log);
    child.unref();
    processes.push({name,pid:child.pid,script,startedAt}); save();
  }
  try {
    const backend=path.join(root,'backend');
    const register=path.join(backend,'node_modules','ts-node','register','transpile-only.js');
    spawn('api',path.join(backend,'src','server.ts'),backend,[],{},['--require',register]);
    spawn('worker',path.join(backend,'src','worker.ts'),backend,[],{GENERATION_WORKER_ID:'tuhui-local-dev'},['--require',register]);
    spawn('frontend',path.join(root,'frontend','node_modules','vite','bin','vite.js'),path.join(root,'frontend'),['--host','127.0.0.1','--port','5173','--strictPort'],{BACKEND_PORT:'3001',FRONTEND_PORT:'5173'});
    for(let attempt=0;attempt<30;attempt++) {
      const result=await checks();
      if(Object.values(result).every(Boolean)) { console.log(JSON.stringify({started:true,url:'http://localhost:5173',checks:result,processes})); return; }
      await delay(1000);
    }
    throw new Error('Local services did not become ready. See .aiproject/local/logs/.');
  } catch(error) {
    for(const entry of processes) { try{cp.execFileSync('taskkill.exe',['/PID',String(entry.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});}catch{} }
    throw error;
  }
}
(async()=>{
  const command=process.argv[2]||'start';
  if(command==='status') { console.log(JSON.stringify({checks:await checks(),runtime})); return; }
  if(command!=='start') throw new Error('Usage: node scripts/local-runtime.cjs [start|status]');
  await start();
})().catch(error=>{console.error(error.message);process.exitCode=1;});

