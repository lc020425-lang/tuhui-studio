#!/usr/bin/env node
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const DAY_MS = 86400000;
const INTERVAL_MS = 3 * DAY_MS;
const HEARTBEAT_MS = 60000;
const STATE_FILE = '/data/maintenance/image-retention-v2.json';
const HEARTBEAT_FILE = '/tmp/image-retention-last-success';
const SELECT = { id:true, status:true, lifecycle:true, imageUrl:true, thumbnailUrl:true, storageDir:true, completedAt:true, createdAt:true, isFavorite:true, favorites:{select:{id:true}} };
function expiresBefore(row, cutoff) { return new Date(row.completedAt || row.createdAt).getTime() < cutoff.getTime(); }
function eligible(row, cutoff) {
  return row.status === 'completed' && expiresBefore(row, cutoff) && !row.isFavorite
    && !row.favorites?.length && Boolean(row.imageUrl || row.thumbnailUrl);
}
function due(state, now=Date.now()) {
  const when=Date.parse(state?.lastSuccess || '');
  return !Number.isFinite(when) || now-when >= INTERVAL_MS;
}
// Only generated originals/thumbnails and their study copy are in scope. Do not
// age-scan the entire uploads tree: it also holds presets and shared references.
function fileTargets(row, root) {
  if (!/^[a-f0-9-]{36}$/i.test(row.id)) throw new Error('Invalid image id');
  if (row.storageDir && path.resolve(row.storageDir)!==path.resolve(root)) throw new Error('Unexpected image storage root');
  const targets=[];
  for (const [url,prefix] of [[row.imageUrl,'/uploads/'],[row.thumbnailUrl,'/uploads/thumbnails/']]) {
    if (!url) continue;
    if (!url.startsWith(prefix)) throw new Error('Unexpected media URL');
    const name=url.slice(prefix.length);
    if (!(new RegExp('^'+row.id+'(?:-[a-f0-9-]{36})?\\.(?:png|jpg|jpeg|webp)$','i')).test(name)) throw new Error('Unexpected generated filename');
    targets.push(path.join(root,prefix.includes('thumbnails')?'thumbnails':'',name));
  }
  targets.push(path.join(root,'study-references',row.id+'.webp'));
  return [...new Set(targets)];
}
async function safeRemove(file, root) {
  let stat;
  try { stat=await fs.lstat(file); } catch(e) { if(e.code==='ENOENT')return 0;throw e; }
  if(!stat.isFile())throw new Error('Refusing non-regular media file');
  const realRoot=await fs.realpath(root), realFile=await fs.realpath(file);
  if(!realFile.startsWith(realRoot+path.sep))throw new Error('Media escaped storage root');
  await fs.unlink(file);return stat.size;
}
function ageWhere(cutoff) { return {OR:[{completedAt:{lt:cutoff}},{completedAt:null,createdAt:{lt:cutoff}}]}; }
async function cleanup({apply=false,prisma,root,now=new Date()}={}) {
  const cutoff=new Date(now.getTime()-INTERVAL_MS);
  const where={status:'completed',isFavorite:false,favorites:{none:{}},AND:[ageWhere(cutoff),{OR:[{imageUrl:{not:''}},{thumbnailUrl:{not:''}}]}]};
  const summary={startedAt:now.toISOString(),cutoff:cutoff.toISOString(),apply,retentionDays:3,intervalDays:3,scanned:0,candidates:0,discarded:0,deletedBytes:0,failures:0};
  let cursor;
  for (;;) {
    const batch=await prisma.generatedImage.findMany({where,select:SELECT,take:200,orderBy:{id:'asc'},...(cursor?{cursor:{id:cursor},skip:1}:{})});
    if(!batch.length)break;
    cursor=batch.at(-1).id;
    for(const row of batch) {
      summary.scanned++;
      if(!eligible(row,cutoff))continue;
      try {
        fileTargets(row,root); // validate before claiming
        summary.candidates++;
        if(!apply)continue;
        // FOR UPDATE conflicts with the favorite guard's FOR KEY SHARE. Read
        // favorites in a separate statement AFTER acquiring the row lock.
        const claimed=await prisma.$transaction(async tx=>{
          await tx.$queryRaw`SELECT id FROM "GeneratedImage" WHERE id=${row.id} FOR UPDATE`;
          const live=await tx.generatedImage.findUnique({where:{id:row.id},select:SELECT});
          if(!live || !eligible(live,cutoff))return null;
          fileTargets(live,root);
          await tx.generatedImage.update({where:{id:live.id},data:{lifecycle:'discarded',discardedAt:live.lifecycle==='discarded'?undefined:now,isPublic:false}});
          return live;
        },{timeout:10000});
        if(!claimed)continue;
        // Keep URLs until all file deletes succeed, so a crash or I/O error is
        // retried next run. A discarded row cannot receive new favorites.
        for(const file of fileTargets(claimed,root))summary.deletedBytes+=await safeRemove(file,root);
        await prisma.$transaction(async tx=>{
          const finalized=await tx.generatedImage.updateMany({where:{id:claimed.id,lifecycle:'discarded',imageUrl:claimed.imageUrl,thumbnailUrl:claimed.thumbnailUrl,isFavorite:false,favorites:{none:{}}},data:{imageUrl:'',thumbnailUrl:''}});
          if(finalized.count!==1)throw new Error('Claim changed; refusing to clear related references');
          await tx.agentShot.updateMany({where:{generationId:claimed.id},data:{imageUrl:''}});
        });
        summary.discarded++;
      } catch(e) { summary.failures++; console.error(JSON.stringify({imageId:row.id,error:e.message})); }
    }
  }
  return {...summary,finishedAt:new Date().toISOString()};
}
async function saveState(state,file=STATE_FILE) {
  await fs.mkdir(path.dirname(file),{recursive:true});
  const tmp=file+'.tmp';await fs.writeFile(tmp,JSON.stringify(state)+'\n',{mode:0o600});await fs.rename(tmp,file);
}
async function readState(file=STATE_FILE) {
  try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return {};throw e;}
}
async function main() {
  const args=new Set(process.argv.slice(2));
  for(const a of args)if(!['--apply','--watch'].includes(a))throw new Error('Unknown argument: '+a);
  const {prisma}=require(path.join(process.cwd(),'dist/utils/prisma'));
  const {getUploadDirectory,setUploadDirectory}=require(path.join(process.cwd(),'dist/services/imageStorage'));
  async function run(apply) {
    const cfg=await prisma.siteConfig.findUnique({where:{key:'upload_dir'}});setUploadDirectory(cfg?.value||'');
    if(apply){const guards=await prisma.$queryRaw`SELECT 1 FROM pg_trigger WHERE tgrelid='public."GalleryFavorite"'::regclass AND tgname='draw_guard_live_favorite' AND NOT tgisinternal AND tgenabled IN ('O','A')`;if(!guards.length)throw new Error('Favorite concurrency guard missing; refusing deletion');}
    const result=await cleanup({apply,prisma,root:getUploadDirectory()});console.log(JSON.stringify(result));return result;
  }
  if(!args.has('--watch')){try{const r=await run(args.has('--apply'));if(r.failures)process.exitCode=1;}finally{await prisma.$disconnect();}return;}
  let stopping=false,timer;
  const stop=()=>{stopping=true;clearTimeout(timer);void prisma.$disconnect();};
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
  const tick=async()=>{
    try {
      let state=await readState();
      if(due(state)) {
        const result=await run(true);
        if(result.failures)throw new Error('Cleanup incomplete; will retry without advancing schedule');
        state={lastSuccess:new Date().toISOString(),lastResult:result};await saveState(state);
        console.log(JSON.stringify({nextCleanupAt:new Date(Date.parse(state.lastSuccess)+INTERVAL_MS).toISOString()}));
      }
      // Liveness heartbeat while sleeping; no media/DB scan between cleanup runs.
      await fs.writeFile(HEARTBEAT_FILE,new Date().toISOString());
    }catch(e){console.error(JSON.stringify({error:e.message,at:new Date().toISOString()}));}
    if(!stopping)timer=setTimeout(tick,HEARTBEAT_MS);
  };
  await tick();
}
module.exports={expiresBefore,eligible,due,fileTargets,safeRemove,cleanup,readState,saveState,INTERVAL_MS};
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
