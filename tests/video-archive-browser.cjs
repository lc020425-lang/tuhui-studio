'use strict';
// Pass an installed Playwright module and Chromium binary; no npm/browser downloads.
// The built SPA uses only local mock data; block every non-GET request and any
// non-fixture origin. Run in an unshare -n namespace with loopback enabled.
const assert = require('node:assert/strict');
const fs = require('node:fs'), http = require('node:http'), path = require('node:path'), os = require('node:os');
assert(Object.values(os.networkInterfaces()).flat().every(a => a.internal), 'loopback-only namespace required');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
process.env.PREVIEW_PORT = '14319';
const fixture = require('../scripts/ui-preview-fixtures.cjs');
const root = path.resolve(__dirname,'../.release/frontend/dist');
const rows = ['missing','waiting','ready'].map((name,i)=>({id:'video-'+name,userId:fixture.profile.id,provider:'fixture',model:'fixture',prompt:name,mode:'text',status:'completed',progress:100,
 createdAt:new Date(2020,0,i+1).toISOString(),completedAt:new Date(2020,0,i+1).toISOString(),width:1280,height:720,numFrames:121,frameRate:24,keyframeUrls:[],
 videoUrl:['https://unreachable.invalid/asset?private=fixture','','/videos/ready.mp4?access_token=fixture'][i],mediaState:['needs_review','pending_archive','available'][i],reviewRequired:i===0}));
const auth=JSON.stringify({state:{token:'fixture-offline',username:'preview',userId:fixture.profile.id,permissions:fixture.permissions,quota:fixture.quota},version:2});
let browser;
const server=http.createServer((req,res)=>{
 try {
  const p=new URL(req.url,'http://127.0.0.1').pathname;
  if(!['GET','HEAD'].includes(req.method)){res.writeHead(405).end();return;}
  const overrides={'/api/videos':{items:rows},'/api/config/public/profile':{edition:'team',teamName:'fixture'},'/api/maintenance-status':{enabled:false},'/api/generate/tasks':{items:[]},'/api/diagnostics/ping':{ok:true,frontendBuild:'fixture'}};
  const override=overrides[p]||rows.find(r=>p==='/api/videos/'+r.id);if(override){res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(override));return;}
  if(p.startsWith('/api/')){const q=http.request({hostname:'127.0.0.1',port:14319,path:req.url},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res)});q.on('error',()=>res.writeHead(502).end());q.end();return;}
  if(p==='/videos/ready.mp4'){res.writeHead(200,{'Content-Type':'video/mp4'}).end();return;}
  const file=path.resolve(root,path.extname(p)?'.'+decodeURIComponent(p):'index.html');assert(file.startsWith(root+path.sep));const b=fs.readFileSync(file);
  res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.woff2':'font/woff2'})[path.extname(file)]||'application/octet-stream');res.end(b);
 }catch{res.writeHead(404).end();}
});
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE,headless:true,args:['--no-sandbox']});
 const result=[];
 for(const width of [390,1440]){
  const page=await browser.newPage({viewport:{width,height:900},reducedMotion:'reduce'});let mediaEgress=0, generationCalls=0;
  await page.addInitScript(({auth})=>{localStorage.setItem('ai-draw-user',auth);sessionStorage.setItem('ai-draw-hello-seen:preview','1');localStorage.setItem('ai-draw:announcement:seen','preview-1')},{auth});
  await page.route('**/*',r=>{const u=new URL(r.request().url());if(u.hostname==='unreachable.invalid')mediaEgress++;
   if(r.request().method()==='POST' && ['/api/videos','/api/generate'].includes(u.pathname))generationCalls++;
   return u.origin===origin&&['GET','HEAD'].includes(r.request().method())?r.continue():r.abort()});
  await page.goto(origin+'/video');const panel=page.getByRole('region',{name:'视频结果'});
  await panel.locator('.video-stage-message').filter({hasText:'原片待核对'}).waitFor();
  assert.equal(await panel.locator('video').count(),0);assert.equal(await panel.getByRole('link',{name:'下载视频'}).count(),0);
  await panel.getByRole('button',{name:/waiting/}).click();await panel.locator('.video-stage-message').filter({hasText:'待归档'}).waitFor();
  assert.equal(await panel.locator('video').count(),0);assert.equal(await panel.getByRole('link',{name:'打开视频'}).count(),0);
  await panel.getByRole('button',{name:/ready/}).click();await panel.locator('video').waitFor();
  assert.equal(await panel.getByRole('link',{name:'下载视频'}).getAttribute('href'),rows[2].videoUrl);
  await panel.getByRole('button',{name:/missing/}).click();await page.getByRole('button',{name:'刷新视频任务'}).click();
  assert.equal(await panel.locator('video').count(),0);assert.equal(mediaEgress,0);assert.equal(generationCalls,0);
  result.push({width,unavailableShowsNoPlayer:true,archiveOnlyLocalLinks:true,remoteMediaRequests:mediaEgress,generationRequests:generationCalls});await page.close();
 }
 console.log(JSON.stringify({passed:true,scope:'built SPA/loopback fixtures',result}));
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await browser?.close();server.close();fixture.server.close();});
