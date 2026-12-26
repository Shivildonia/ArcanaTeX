// Build the fixed local helper with the compiler already present in Windows.
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
if (process.platform !== 'win32') throw new Error('Windows required');
const framework = path.join(process.env.SystemRoot || 'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319');
const compiler = path.join(framework,'csc.exe');
const target = path.join(root,'dist-electron','native');
fs.mkdirSync(target,{recursive:true});
const output = path.join(target,'ProjectReader.exe');
const result = spawnSync(compiler,['/nologo','/target:exe','/platform:x64','/optimize+','/checked+','/codepage:65001','/reference:System.Web.Extensions.dll','/reference:System.Security.dll','/out:'+output,path.join(root,'native','ProjectReader.cs'),path.join(root,'native','ProjectWrite.cs'),path.join(root,'native','ProjectImages.cs'),path.join(root,'native','BuildCache.cs')],{cwd:root,stdio:'inherit',windowsHide:true,shell:false});
if (result.error || result.status!==0) throw new Error('Native reader build failed: '+(result.error?.message || result.status));
console.log('Local Windows project-reader built.');

const buildRunner=spawnSync(compiler,['/nologo','/target:exe','/platform:x64','/optimize+','/codepage:65001','/out:'+path.join(target,'BuildRunner.exe'),'/main:BuildRunner','/reference:System.Web.Extensions.dll','/reference:System.Security.dll',path.join(root,'native','BuildRunner.cs'),path.join(root,'native','ProjectReader.cs'),path.join(root,'native','ProjectWrite.cs'),path.join(root,'native','ProjectImages.cs'),path.join(root,'native','BuildCache.cs')],{cwd:root,stdio:'inherit',windowsHide:true,shell:false});
if(buildRunner.error||buildRunner.status!==0)throw Error('Build runner compilation failed');
console.log('Local Windows job-controlled build runner built.');
