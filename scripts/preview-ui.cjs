const fs=require('node:fs');const fsp=require('node:fs/promises');const path=require('node:path');const http=require('node:http');
const root=path.resolve(__dirname,'../frontend/dist');
const permissions={canUseWorkspace:true,canUseProductTools:true,canUseProductSuite:true,canUseGallery:true,canUseSharedPresets:true};
const quota={used:0,limit:50,remaining:50,site:{used:0,limit:100,remaining:100}};
const profile={id:'migration-preview',username:'preview',displayName:'本地界面预览',createdAt:'2026-10-24',dailyGenerationQuota:50,permissions,quota};
const runtime={active:0,limit:4,queued:0,images:{active:0,queued:0},degraded:false,redis:'ok',worker:'ok',workers:1};
const site={site_name:'图绘 · 界面预览',site_desc:'本地整合版 · 使用演示数据',max_daily_gen:'100',max_ai_concurrency:'4',allow_public:'true',announcement_enabled:'false'};
const provider={provider:'preview-image',label:'演示绘图渠道',models:['image-preview'],isActive:true,apiProtocol:'openai-images',apiKeyConfigured:false,apiKey:'',baseUrl:'',aspectRatios:{'image-preview':['1:1','3:4','4:3','16:9']},capabilities:{'image-preview':{textToImage:true,imageToImage:true,maskEditing:true,strength:false}}};
const range={start:'2026-10-11',end:'2026-10-24',days:14};
const fixtures={
 '/api/user-auth/me':profile,'/api/config/site':site,'/api/runtime-status':runtime,'/api/config/providers/image':[provider],'/api/config/providers/video':[],
 '/api/skills':{skills:[]},'/api/admin/skills':{skills:[],builtinIds:[],workspaces:['workspace','canvas','video','suite']},
 '/api/admin/dashboard':{range,todayImages:0,rangeSummary:{total:0,imageSuccess:0,kept:0,failed:0,pending:0,keepRate:0},providers:[provider],recentImages:[]},
 '/api/admin/usage/model-trends':{range,models:[],points:[]},'/api/admin/users/usage':{items:[],total:0,page:1,totalPages:1},
 '/api/admin/usage/models':{models:[],rankings:[],filter:null},'/api/admin/logs':{items:[],total:0,page:1,totalPages:1},
 '/api/admin/site-config':site,'/api/admin/storage-info':{uploadDir:'data/uploads',videoUploadDir:'data/videos',imageCount:0,videoCount:0,totalSize:0},
 '/api/admin/outbound-proxy':{url:'',username:'',enabled:false,passwordConfigured:false},'/api/config/admin/all':[provider],
 '/api/config/admin/language-providers':{providers:[],models:[],labels:{},defaultModel:''},'/api/config/admin/language':{group:'language',apiKey:'',apiKeyConfigured:false,models:[],model:'',baseUrl:''},
 '/api/admin/feedback':[],'/api/prompt-library/sources':[],'/api/prompt-library/admin/sources':[],'/api/prompt-library':{items:[],total:0},
 '/api/image-chat/models':{models:[]},'/api/image-chat/sessions':{sessions:[]},'/api/videos':{videos:[]},'/api/gallery':{items:[],total:0,nextCursor:null},'/api/gallery/folders':{folders:[],total:0},'/api/gallery/groups':[]
};
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.woff2':'font/woff2'};
const server=http.createServer(async(req,res)=>{try{const u=new URL(req.url,'http://localhost');if(u.pathname.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');if(u.pathname==='/api/prompt/multi-scene'){res.writeHead(404).end(JSON.stringify({error:'多场景提示词功能已移除'}));return;}if(req.method!=='GET'){res.writeHead(503).end(JSON.stringify({error:'此页面使用演示数据，尚未连接真实生成服务。'}));return;}if(u.pathname.startsWith('/api/config/admin/routing')){res.writeHead(404).end(JSON.stringify({error:'模型路由已移除'}));return;}if(u.pathname.startsWith('/api/open-webui')||u.pathname.startsWith('/api/agent')){res.writeHead(404).end(JSON.stringify({error:'Agent 已移除'}));return;}res.end(JSON.stringify(fixtures[u.pathname]??{}));return;}
 const rel=path.extname(u.pathname)?'.'+decodeURIComponent(u.pathname):'index.html';const file=path.resolve(root,rel);if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return;}let data=await fsp.readFile(file);if(path.extname(file)==='.html'&&u.searchParams.get('preview')==='1') {const script=`<script>localStorage.setItem('ai-draw-user',${JSON.stringify(JSON.stringify({state:{token:'preview-fixture-token',username:'preview',userId:profile.id,permissions,quota},version:2}))});localStorage.setItem('ai-draw-admin',${JSON.stringify(JSON.stringify({state:{token:'preview-admin-fixture',username:'preview'},version:0}))});</script>`;data=Buffer.from(data.toString().replace('<head>','<head>'+script));}res.setHeader('Content-Type',mime[path.extname(file)]||'application/octet-stream');res.setHeader('Cache-Control','no-store');res.end(data);
 }catch(e){res.writeHead(404).end('Not found');}});
const previewPort = Number(process.env.PREVIEW_PORT || 4319);
server.listen(previewPort,'127.0.0.1',()=>console.log('Local preview (fixture data): http://127.0.0.1:' + previewPort + '/workspace?preview=1'));
