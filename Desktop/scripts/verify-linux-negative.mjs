import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { mkdtemp } from './test-profile.mjs';
const exe=resolve(process.argv[2]),output=resolve(process.argv[3]);await mkdir(output,{recursive:true});
const profile=await mkdtemp(join(output,'negative-profile-'));
await mkdir(join(profile,'step-runtime'),{recursive:true});
await writeFile(join(profile,'step-runtime/auth.json'),JSON.stringify({fixture:{type:'api_key',key:'synthetic-negative-only'}}));
const env={...process.env,DESKTOP_TEST_USER_DATA:profile,DESKTOP_TEST_NO_FOCUS:'1'};delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(exe,['--password-store=basic'],{env,stdio:['ignore','pipe','pipe']});
let text='';child.stdout.on('data',b=>text+=b);child.stderr.on('data',b=>text+=b);
let timer;try {await Promise.race([new Promise((r,j)=>{child.on('exit',r);child.on('error',j)}),new Promise((_,j)=>timer=setTimeout(()=>{child.kill();j(new Error('negative launch did not exit'))},30000))]);} finally {clearTimeout(timer);}
const logs=join(profile,'logs');const files=await readdir(logs);let crash='';for(const file of files) crash+=await readFile(join(logs,file),'utf8');
assert.match(crash,/System credential protection (requires an available Linux system keyring|is unavailable)/);
assert.match(await readFile(join(profile,'step-runtime/auth.json'),'utf8'),/synthetic-negative-only/);
await assert.rejects(readFile(join(profile,'step-runtime/auth.dpapi')),{code:'ENOENT'});
await writeFile(join(output,'negative-keyring.json'),JSON.stringify({exe,requestedBackend:'basic', rejection:'encryption unavailable or basic_text refused',rejected:true,plaintextNotMigrated:true,exitCode:child.exitCode},null,2));
console.log('Rejected basic_text before credential migration; normal executable exited.');
