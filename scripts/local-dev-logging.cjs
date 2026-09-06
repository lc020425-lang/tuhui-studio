'use strict';
const fs=require('node:fs'),path=require('node:path');
const {Transform}=require('node:stream');const {StringDecoder}=require('node:string_decoder');
function createLogRedactor(getSecrets) {
  const decoder=new StringDecoder('utf8');let pending='';
  const secrets=()=>getSecrets().filter(value=>typeof value==='string'&&value.length>0);
  const redact=(text,values)=>values.reduce((value,secret)=>value.split(secret).join('[REDACTED]'),text);
  return new Transform({
    transform(chunk,_encoding,callback){
      const values=secrets();pending=redact(pending+decoder.write(chunk),values);
      // Only retain a suffix that COULD be the start of a secret in the next
      // chunk. Ordinary complete log lines are written immediately, not buffered
      // until PowerShell or the development service exits.
      let hold=0;
      for(const secret of values) for(let size=Math.min(secret.length-1,pending.length);size>hold;size--) if(pending.endsWith(secret.slice(0,size))){hold=size;break;}
      const boundary=pending.length-hold;this.push(pending.slice(0,boundary));pending=pending.slice(boundary);callback();
    },
    flush(callback){this.push(redact(pending+decoder.end(),secrets()));pending='';callback();}
  });
}
function createLocalLogs(root,service,stdoutPath,stderrPath) {
  if(!['backend','frontend'].includes(service))throw new Error('Invalid local log service');
  const base=path.join(path.resolve(root),'.local','logs');
  const targets=[stdoutPath,stderrPath].map(file=>{
    const resolved=path.resolve(file||'');
    if(path.dirname(resolved)!==base||!resolved.endsWith('.log'))throw new Error('Expected project-local log paths');
    return resolved;
  });
  if(targets[0]===targets[1])throw new Error('Distinct local log files required');
  fs.mkdirSync(base,{recursive:true});
  if(fs.lstatSync(base).isSymbolicLink()||fs.realpathSync(base).toLowerCase()!==base.toLowerCase())throw new Error('Linked local log directory refused');
  const sinks=targets.map(file=>{
    if(fs.existsSync(file)&&(!fs.lstatSync(file).isFile()||fs.lstatSync(file).isSymbolicLink()||fs.realpathSync(file).toLowerCase()!==file.toLowerCase()))throw new Error('Unsafe local log target');
    return fs.createWriteStream(file,{fd:fs.openSync(file,'a'),autoClose:true});
  });
  let values=[];
  return {
    setSecrets(input){if(input.some(value=>typeof value==='string'&&value.length>4096))throw new Error('Local secret exceeds safe logging limit');values=input.filter(value=>typeof value==='string'&&value.length);},
    attach(child){
      child.stdout.pipe(createLogRedactor(()=>values)).pipe(sinks[0]);
      child.stderr.pipe(createLogRedactor(()=>values)).pipe(sinks[1]);
    },
    info(message){sinks[0].write(message+'\n');},
    error(message){sinks[1].write(message+'\n');},
    close(){for(const sink of sinks)sink.end();},
  };
}
module.exports={createLocalLogs,createLogRedactor};
