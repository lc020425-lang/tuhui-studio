'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {checkDocuments,checkRepository,REQUIRED_DOCUMENTS,homepageReadmeConflicts}=require('../docs/check.cjs');
function fixture(files){const root=fs.mkdtempSync(path.join(os.tmpdir(),'aip-docs-'));for(const [name,text] of Object.entries(files)){const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text,{flag:'wx'});}return root;}
const check=(root,files)=>checkDocuments(root,{documentPaths:files.filter(x=>x.endsWith('.md')),repositoryPaths:files});
test('relative, encoded, directory and reference-style targets are checked without following web links',()=>{
 const files={'README.md':'# Readme\n[Guide](docs/guide.md#section)\n[Space](<docs/a b.md>)\n[Encoded](docs/a%20b.md)\n[Module](src/)\n[ref][guide]\n[guide]: docs/guide.md\n[web](https://example.invalid/never-requested)\n','docs/guide.md':'# Guide','docs/a b.md':'# Space','src/main.ts':'export {}'};
 assert.deepEqual(check(fixture(files),Object.keys(files)).errors,[]);
});
test('missing, wrong-case and ignored private targets fail even when a local file exists',()=>{
 const root=fixture({'README.md':'# Root\n[missing](absent.md)\n[case](GUIDE.md)\n[private](.local/secret.md)','guide.md':'# Guide','.local/secret.md':'PRIVATE_CONTENT_NOT_TO_PRINT'});
 const result=check(root,['README.md','guide.md']);assert.equal(result.errors.length,3);assert.deepEqual(result.errors.map(x=>x.line),[2,3,4]);assert.ok(!JSON.stringify(result).includes('PRIVATE_CONTENT_NOT_TO_PRINT'));
});
test('fenced examples, inline code, HTML comments and external anchors do not create false links',()=>{
 const text='# Root\n```md\n[example](missing.md)\n```\n~~~~md\n[example](missing.md)\n~~~~\n`[inline](missing.md)`\n<!-- [comment](missing.md) -->\n[local section](#root)\n';
 assert.deepEqual(check(fixture({'README.md':text}),['README.md']).errors,[]);
});
test('absolute paths, encoded traversal and credential-bearing web links are rejected without echoing contents',()=>{
 const text='# Root\n[x](../outside.md)\n[y](%2e%2e/outside.md)\n[z](D:/private.md)\n[t](https://user:DO_NOT_PRINT@fixture.invalid/page)';
 const result=check(fixture({'README.md':text}),['README.md']);assert.equal(result.errors.length,4);assert.ok(!JSON.stringify(result).includes('DO_NOT_PRINT'));
});
test('unclosed Markdown fences are reported',()=>{
 const result=check(fixture({'README.md':'# Root\n```sh\necho example\n'}),['README.md']);assert.equal(result.errors[0].code,'UNCLOSED_FENCE');
});
test('linked directories cannot redirect document reads or local targets outside the checkout',()=>{
 const root=fixture({'README.md':'# Root\n[x](linked/guide.md)'}),outside=fixture({'guide.md':'PRIVATE_CONTENT_NOT_TO_PRINT'});
 fs.symlinkSync(outside,path.join(root,'linked'),process.platform==='win32'?'junction':'dir');
 const result=checkDocuments(root,{documentPaths:['README.md','linked/guide.md'],repositoryPaths:['README.md','linked/guide.md']});assert.equal(result.errors.length,2);assert.ok(!JSON.stringify(result).includes('PRIVATE_CONTENT_NOT_TO_PRINT'));
});
test('the real repository has a complete documentation entry set and valid local Markdown targets',()=>{
 const result=checkRepository(path.resolve(__dirname,'../..'));assert.deepEqual(result.errors,[]);assert.ok(result.documentsChecked>=REQUIRED_DOCUMENTS.length);
});

test('private directory spellings are rejected across platform case conventions',()=>{
 const root=fixture({'README.md':'# Root\n[x](.LOCAL/secret.md)','.LOCAL/secret.md':'PRIVATE_CONTENT_NOT_TO_PRINT'});
 const result=check(root,['README.md','.LOCAL/secret.md']);assert.equal(result.errors.length,2);assert.ok(!JSON.stringify(result).includes('PRIVATE_CONTENT_NOT_TO_PRINT'));
});
test('fence-looking text inside a multi-line HTML comment is not executable Markdown',()=>{
 const root=fixture({'README.md':'# Root\n<!--\n\x60\x60\x60sh\n[x](missing.md)\n-->\n'});assert.deepEqual(check(root,['README.md']).errors,[]);
});

function currentExamples(language) {
 const files=['README.md','CONTRIBUTING.md','docs/development.md','docs/testing.md','docs/release/command-deployment.md'];
 return files.flatMap(file=>[...fs.readFileSync(path.resolve(__dirname,'../..',file),'utf8').matchAll(new RegExp('^```'+language+'\\r?\\n([\\s\\S]*?)^```\\s*$','gm'))].map(match=>({file,text:match[1]})));
}
function syntaxEnvironment() {
 const env={};for(const key of ['PATH','SystemRoot','WINDIR','ComSpec','PATHEXT','TEMP','TMP'])if(process.env[key])env[key]=process.env[key];return env;
}
test('current PowerShell examples parse under the Windows launcher shell without executing any example', {skip:process.platform!=='win32'},()=>{
 const examples=currentExamples('powershell');assert.ok(examples.length>=6);
 const harness=String.raw`
[Console]::InputEncoding=[Text.Encoding]::UTF8
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$examples=[Console]::In.ReadToEnd() | ConvertFrom-Json
$failed=$false
foreach($example in $examples) {
 $tokens=$null; $errors=$null
 $null=[Management.Automation.Language.Parser]::ParseInput([string]$example.text,[ref]$tokens,[ref]$errors)
 foreach($error in $errors) { Write-Output ($example.file+':'+$error.Extent.StartLineNumber+' '+$error.ErrorId); $failed=$true }
}
if($failed){exit 1}
`;
 const result=require('node:child_process').spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',harness],{input:JSON.stringify(examples),encoding:'utf8',env:syntaxEnvironment(),timeout:15000,windowsHide:true});
 assert.equal(result.status,0,(result.stdout||'')+(result.stderr||'')+(result.error?.message||''));
});
const bash=process.platform==='win32'?path.join(process.env.ProgramFiles||'C:\\Program Files','Git/bin/bash.exe'):'/bin/bash';
test('current Bash examples parse without installing or contacting any service',{skip:!fs.existsSync(bash)},()=>{
 const examples=currentExamples('bash');assert.ok(examples.length>=4);
 const result=require('node:child_process').spawnSync(bash,['--noprofile','--norc','-n'],{input:examples.map(x=>x.text).join('\n'),encoding:'utf8',env:syntaxEnvironment(),timeout:15000,windowsHide:true});
 assert.equal(result.status,0,(result.stdout||'')+(result.stderr||'')+(result.error?.message||''));
});

test('CRLF or CR documentation is parsed in memory without rewriting source bytes',()=>{
 for(const newline of ['\r\n','\r']){
  const contents='\ufeff# Root'+newline+'```bash'+newline+'echo example'+newline+'```';
  const root=fixture({'README.md':contents}),file=path.join(root,'README.md');const before=fs.readFileSync(file);
  assert.deepEqual(check(root,['README.md']).errors,[]);assert.ok(fs.readFileSync(file).equals(before));
 }
});


test('a workflow manual cannot shadow the project README on the GitHub homepage',()=>{
 const paths=['README.md','docs/README.md','.github/WORKFLOWS.md','.github/PULL_REQUEST_TEMPLATE.md','.github/README.md','.github/readme.txt','.github/README'];
 assert.deepEqual(homepageReadmeConflicts(paths),['.github/README','.github/README.md','.github/readme.txt']);
 assert.deepEqual(homepageReadmeConflicts(['README.md','docs/README.md','.github/WORKFLOWS.md']),[]);
 const result=checkRepository(path.resolve(__dirname,'../..'));
 assert.ok(!result.errors.some(error=>error.code==='HOMEPAGE_README_SHADOWED'));
});
