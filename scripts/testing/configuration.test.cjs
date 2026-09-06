'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'../..');

test('Docker context explicitly excludes local data and npm credentials',()=>{
 const patterns=fs.readFileSync(path.join(root,'.dockerignore'),'utf8').split(/\r?\n/).map(x=>x.trim());
 for(const value of ['.local','**/.npmrc','**/*.db','**/*.sqlite','**/*.pem','**/*.key']) assert.ok(patterns.includes(value),value);
});
test('reviewable env examples never contain usable credentials',()=>{
 for(const file of ['.env.example','backend/.env.example','frontend/.env.example']) {
  const source=fs.readFileSync(path.join(root,file),'utf8');
  for(const line of source.split(/\r?\n/)) if(/^[A-Z_]*(?:KEY|SECRET|PASSWORD)=/.test(line)) assert.equal(line.split('=').slice(1).join(''),'');
 }
});

test('root command manifest is JSON consumable without BOM workarounds',()=>{
 assert.doesNotThrow(()=>JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')));
});

test('compose ports default to loopback rather than all network interfaces',()=>{
 const compose=fs.readFileSync(path.join(root,'compose.yaml'),'utf8');
 assert.ok(compose.includes('APP_BIND_HOST:-127.0.0.1'));
});
