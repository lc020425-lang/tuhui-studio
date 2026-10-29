const { verifyDatabase, verifyRedis } = require('./verification-environment.cjs');
if (process.env.AGENT_VERIFY_ISOLATED !== 'true') throw new Error('必须显式确认隔离验收环境');
verifyDatabase(process.env.DATABASE_URL);
verifyRedis(process.env.REDIS_URL);
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const { prisma } = require('../../dist/utils/prisma');
const { acceptAgentTurn } = require('../../dist/services/agent/turn-repository');
const { getAgentSession } = require('../../dist/services/agent/session-service');
const { cancelAgentMessage } = require('../../dist/services/agent/turn-service');
const runtime = require('../../dist/services/agent/runtime');
const events = require('../../dist/services/agent/events');
const results = [];
async function check(name, run) { await run(); results.push({ name, passed: true }); }
async function childPublish(notice) {
  const script = "require('./dist/services/agent/events').publishAgentEvent(JSON.parse(process.argv[1]),true).then(()=>process.exit(0),()=>process.exit(1))";
  await new Promise((resolve,reject) => { const p=spawn(process.execPath,['-e',script,JSON.stringify(notice)],{cwd:process.cwd(),env:process.env,stdio:'ignore',windowsHide:true});p.on('error',reject);p.on('exit',code=>code===0?resolve():reject(new Error('cross-process notification failed'))); });
}
(async()=>{
  const user=await prisma.user.create({data:{username:'agent-verify-'+randomUUID(),password:'not-a-login-credential'}});
  const other=await prisma.user.create({data:{username:'other-verify-'+randomUUID(),password:'not-a-login-credential'}});
  const session=await prisma.agentChatSession.create({data:{userId:user.id}});
  const plan={sessionId:session.id,userId:user.id,text:'verification',requestId:randomUUID(),resolved:{selection:'fixture::text',model:'text'}};
  let accepted;
  await check('concurrent retries accept one user/assistant pair',async()=>{const turns=await Promise.all([acceptAgentTurn(plan),acceptAgentTurn(plan)]);accepted=turns[0];assert.equal(turns[0].assistantMessageId,turns[1].assistantMessageId);assert.equal(await prisma.agentChatMessage.count({where:{sessionId:session.id}}),2);assert.equal(turns.filter(t=>!t.replay).length,1);});
  await check('same request key cannot replace content',async()=>{await assert.rejects(acceptAgentTurn({...plan,text:'different'}),e=>e.statusCode===409);});
  await check('another user cannot read or cancel a turn',async()=>{await assert.rejects(cancelAgentMessage(other.id,session.id,accepted.assistantMessageId),e=>e.statusCode===404);await assert.rejects(getAgentSession(other.id,session.id),e=>e.statusCode===404);});
  await events.startAgentEvents();
  await check('cancellation notification crosses process boundaries',async()=>{const controller=new AbortController();runtime.registerActiveRun(accepted.assistantMessageId,{controller,userId:user.id,sessionId:session.id});await childPublish({type:'cancel',messageId:accepted.assistantMessageId,sessionId:session.id});const deadline=Date.now()+3000;while(!controller.signal.aborted&&Date.now()<deadline)await new Promise(r=>setTimeout(r,25));assert.equal(controller.signal.aborted,true);runtime.unregisterActiveRun(accepted.assistantMessageId);});
  await check('persisted cancellation is idempotent and recoverable',async()=>{const a=await cancelAgentMessage(user.id,session.id,accepted.assistantMessageId);const b=await cancelAgentMessage(user.id,session.id,accepted.assistantMessageId);assert.equal(a.status,'cancelled');assert.equal(b.status,'cancelled');const row=await prisma.agentChatMessage.findUnique({where:{id:accepted.assistantMessageId}});assert.ok(row.cancelRequestedAt);await assert.rejects(runtime.assertAgentTurnActive(row.id,user.id),e=>e.statusCode===499);});
  await check('late cancellation cannot overwrite completed text',async()=>{const turn=await acceptAgentTurn({...plan,requestId:randomUUID()});await prisma.agentChatMessage.update({where:{id:turn.assistantMessageId},data:{status:'completed',content:'done',completedAt:new Date()}});assert.equal((await cancelAgentMessage(user.id,session.id,turn.assistantMessageId)).status,'completed');});
  await check('expired lease becomes interrupted without replaying generation',async()=>{const turn=await acceptAgentTurn({...plan,requestId:randomUUID()});await prisma.agentChatMessage.update({where:{id:turn.assistantMessageId},data:{leaseExpiresAt:new Date(Date.now()-1000)}});await runtime.reconcileAgentTurns(session.id);const row=await prisma.agentChatMessage.findUnique({where:{id:turn.assistantMessageId}});assert.equal(row.status,'failed');assert.match(row.error,/中断/);assert.equal(await prisma.generatedImage.count({where:{userId:user.id}}),0);});
  await check('database marker stops a holder when the notification is missed',async()=>{
    const turn=await acceptAgentTurn({...plan,requestId:randomUUID()});
    const controller=new AbortController();runtime.registerActiveRun(turn.assistantMessageId,{controller,userId:user.id,sessionId:session.id});
    const stop=runtime.watchAgentTurn(turn.assistantMessageId,user.id,controller,()=> 'checkpoint');
    try { await prisma.agentChatMessage.update({where:{id:turn.assistantMessageId},data:{cancelRequestedAt:new Date()}});const deadline=Date.now()+3000;while(!controller.signal.aborted&&Date.now()<deadline)await new Promise(r=>setTimeout(r,25));assert.equal(controller.signal.aborted,true); }
    finally { await stop();runtime.unregisterActiveRun(turn.assistantMessageId);await cancelAgentMessage(user.id,session.id,turn.assistantMessageId); }
  });
  if (process.env.AGENT_REDIS_TEST_CONTAINER) await check('Redis outage returns explicit failure after persisting cancellation',async()=>{
    const id=process.env.AGENT_REDIS_TEST_CONTAINER;
    assert.match(id,/^[a-f0-9]{64}$/);
    const turn=await acceptAgentTurn({...plan,requestId:randomUUID()});
    const controller=new AbortController();runtime.registerActiveRun(turn.assistantMessageId,{controller,userId:user.id,sessionId:session.id});
    const stop=runtime.watchAgentTurn(turn.assistantMessageId,user.id,controller,()=> 'checkpoint');
    const cp=require('node:child_process');
    const label=cp.execFileSync(process.env.AGENT_TEST_DOCKER,['inspect','--format','{{index .Config.Labels "codex.task"}}',id],{encoding:'utf8',windowsHide:true}).trim();assert.equal(label,'agent-framework-20261025');
    cp.execFileSync(process.env.AGENT_TEST_DOCKER,['stop',id],{stdio:'ignore',windowsHide:true});
    try {
      await assert.rejects(cancelAgentMessage(user.id,session.id,turn.assistantMessageId),e=>e.statusCode===503&&e.message.includes('已保存'));
      const row=await prisma.agentChatMessage.findUnique({where:{id:turn.assistantMessageId}});assert.ok(row.cancelRequestedAt);assert.equal(row.status,'cancelled');
      const deadline=Date.now()+3000;while(!controller.signal.aborted&&Date.now()<deadline)await new Promise(r=>setTimeout(r,25));assert.equal(controller.signal.aborted,true);
    } finally { await stop();runtime.unregisterActiveRun(turn.assistantMessageId);cp.execFileSync(process.env.AGENT_TEST_DOCKER,['start',id],{stdio:'ignore',windowsHide:true}); }
  });
  await fs.writeFile(process.env.AGENT_VERIFY_REPORT,JSON.stringify({database:'isolated temporary verification database',postgresql:true,redis:true,results},null,2)+'\n');
  console.log(JSON.stringify({passed:results.length,failed:0}));
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{await events.stopAgentEvents();await prisma.$disconnect();});
