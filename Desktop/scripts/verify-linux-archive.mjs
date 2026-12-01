import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { mkdtemp } from './test-profile.mjs';
import { closeDesktopFixtureAndWait } from './close-desktop-fixture.mjs';
const exe = resolve(process.argv[2]);
const output = resolve(process.argv[3]); await mkdir(output,{recursive:true});
const profile = await mkdtemp(join(output,'profile-'));
const root = join(profile,'step-runtime'); const workspace = join(profile,'CaseSensitive 项目');
await mkdir(join(root,'plugins'),{recursive:true}); await mkdir(workspace);
await writeFile(join(root,'plugins/.stepcode-preinstalled'),'["steppage"]');
await writeFile(join(profile,'preferences.json'),JSON.stringify({language:'en',theme:'light',workspace,workspaces:[workspace],autoCheckUpdates:false,autoGenerateSessionTitles:false}));
await writeFile(join(root,'config.toml'),'defaultProvider = "fixture"\ndefaultModel = "fixture"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n');
let requests=0;
const server=createServer(async(req,res)=>{ let body='';for await(const chunk of req) body+=chunk; JSON.parse(body);requests++;
 const chunk=(delta,finish_reason=null)=>`data: ${JSON.stringify({id:'linux-fixture',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}]})}\n\n`;
 res.writeHead(200,{'content-type':'text/event-stream'});res.end(chunk({role:'assistant',content:'ARCHIVE_RUNTIME_REPLY_270'})+chunk({},'stop')+'data: [DONE]\n\n'); });
await new Promise(r=>server.listen(0,'127.0.0.1',r));
await writeFile(join(root,'models.json'),JSON.stringify({providers:{fixture:{api:'openai-completions',baseUrl:`http://127.0.0.1:${server.address().port}/v1`,apiKey:'synthetic-local-only',models:[{id:'fixture',name:'Offline fixture',input:['text'],contextWindow:32768,maxTokens:1024}]}}}));
// Only synthetic credentials, stored via the real disposable session keyring.
await writeFile(join(root,'auth.json'),JSON.stringify({fixture:{type:'api_key',key:'synthetic-local-only'}}));
const env={...process.env,DESKTOP_TEST_USER_DATA:profile,DESKTOP_TEST_NO_FOCUS:'1'};delete env.ELECTRON_RUN_AS_NODE;
let app;const checks=[];
async function launch(){
 app=await electron.launch({chromiumSandbox:true,executablePath:exe,args:['--password-store=gnome-libsecret'],env,timeout:60000});
 const page=await app.firstWindow();
 await page.waitForFunction(()=>!!window.desktop,undefined,{timeout:60000});
 return page;
}
try {
 console.log('launch',exe);let page=await launch();
 const security=await app.evaluate(({BrowserWindow,safeStorage})=>({rendererPid:BrowserWindow.getAllWindows()[0].webContents.getOSProcessId(),web:BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences(),keyring:safeStorage.getSelectedStorageBackend(),available:safeStorage.isEncryptionAvailable(),argv:process.argv}));
 assert.equal(security.web.sandbox,true);assert.equal(security.web.contextIsolation,true);assert.equal(security.web.nodeIntegration,false);assert.equal(security.keyring,'gnome_libsecret');assert.ok(!security.argv.includes('--no-sandbox'));
 const rendererStatus=await readFile(`/proc/${security.rendererPid}/status`,'utf8');
 assert.match(rendererStatus,/NoNewPrivs:\s+1/);assert.match(rendererStatus,/Seccomp:\s+2/);
 checks.push('sandbox, renderer NoNewPrivs=1/Seccomp=2 and real disposable libsecret keyring');
 await page.waitForFunction(async()=>{const s=await window.desktop.snapshot();return !!s.runtimeId},undefined,{timeout:60000});
 console.log('runtime ready');
 await page.locator('.composer-input').fill('Return local archive fixture reply.');
 await page.locator('.composer-input').press('Enter');
 await page.getByText('ARCHIVE_RUNTIME_REPLY_270',{exact:true}).first().waitFor({timeout:60000});
 console.log('reply received');
 const snapshot=await page.evaluate(()=>window.desktop.snapshot());const sessionId=snapshot.state.sessionId;
 checks.push('bundled v017 runtime local simulated model conversation');
 const terminal=await page.evaluate(id=>window.desktop.terminalCreate(id),snapshot.runtimeId);
 await page.evaluate(id=>window.desktop.terminalWrite(id,"printf 'ARCHIVE_PTY_%s\\n' OK\r"),terminal.id);
 await page.waitForFunction(async()=>JSON.stringify(await window.desktop.terminalList()).includes('ARCHIVE_PTY_OK'),undefined,{timeout:15000});
 await page.evaluate(id=>window.desktop.terminalClose(id),terminal.id);console.log('PTY closed');checks.push('native PTY Bash input/output and close');
 const encrypted=await readFile(join(root,'auth.dpapi'));assert.ok(!encrypted.includes(Buffer.from('synthetic-local-only')));assert.equal((await stat(join(root,'auth.dpapi'))).mode & 0o777,0o600);
 checks.push('synthetic credential migration encrypted with mode 0600');
 {const closing=app,child=app.process();app=undefined;await closeDesktopFixtureAndWait(closing);assert.equal(child.exitCode,0);}checks.push('clean exit');
 console.log('first clean exit');page=await launch();
 await page.waitForFunction(()=>!!window.desktop,undefined,{timeout:60000});
 await page.evaluate(id=>window.desktop.switchSession(id),sessionId);
 await page.reload();
 console.log('restarted session selected');
 await page.getByText('ARCHIVE_RUNTIME_REPLY_270',{exact:true}).first().waitFor({timeout:60000});
 checks.push('same-profile restart restores conversation');
 {const closing=app,child=app.process();app=undefined;await closeDesktopFixtureAndWait(closing);assert.equal(child.exitCode,0);}
 assert.equal(requests,1);
 await writeFile(join(output,'result.json'),JSON.stringify({exe,checks,requests,security:{sandbox:security.web.sandbox,contextIsolation:security.web.contextIsolation,nodeIntegration:security.web.nodeIntegration,keyring:security.keyring}},null,2));
 console.log(JSON.stringify({checks,requests}));
} finally {if(app) await closeDesktopFixtureAndWait(app);await new Promise(r=>server.close(r));}
