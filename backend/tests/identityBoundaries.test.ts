import {it,expect} from 'vitest';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
/** Real sockets/parser/storage/SQLite. The child always allocates a fresh guarded
 * test profile; it never reads the active application's local .env or database. */
it('preserves authorization and accessibility across suspended uploads and explicit transfers',()=>{
 const root=path.resolve(__dirname,'../..');
 const run=spawnSync(process.execPath,[path.join(root,'backend/tests/run-identity-boundaries.cjs'),root,'--include-child-scope'],{cwd:root,env:process.env,encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024});
 expect(run.error?.message).toBeUndefined();
 expect(run.status,run.stdout+'\n'+run.stderr).toBe(0);
 const results=run.stdout.split(/\r?\n/).filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
 expect(results).toHaveLength(11);
},130000);
