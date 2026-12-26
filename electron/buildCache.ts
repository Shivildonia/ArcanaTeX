import path from 'node:path';
import {spawn,type ChildProcess} from 'node:child_process';
import {readManaged,sha} from './managedStorage';
import type {BuildDiagnostic} from './buildPlan';

// Only a completed, PDF.js-confirmed build in this Main process can issue a
// reuse receipt. No disk metadata can promote itself to a trusted receipt.
export type CacheRow={rel:string;id:string;sha256:string;size:number;dir:boolean;mtime:string};
export type CacheReceipt={run:string;key:string;rows:CacheRow[];inputs:Map<string,string>;diagnostics:BuildDiagnostic[]};
export type RetentionEntry={run:string;rows:CacheRow[]|null};
export type RetentionHistory={digest:string;runs:RetentionEntry[]};
export const RETAIN_SUCCESSFUL_RUNS=5;
export const CACHE_FORMAT=1;
// Only cooperating v0.5 instances can publish/retire artifacts for a selected
// project. A failed lease is not permission to compile or load shared PDF state.
export class ProjectBuildLease {
 private live=true;
 private constructor(private child:ChildProcess){child.once('exit',()=>{this.live=false;});child.once('error',()=>{this.live=false;});}
 get held(){return this.live&&this.child.exitCode===null&&!this.child.killed;}
 release(){this.live=false;this.child.stdin?.end();}
 static acquire(helper:string,key:string):Promise<ProjectBuildLease|null>{
  if(!/^[A-F0-9]{64}$/.test(key))return Promise.resolve(null);
  return new Promise(resolve=>{
   const child=spawn(helper,['--project-build-lease',key],{windowsHide:true,shell:false,stdio:['pipe','pipe','pipe'],env:{SystemRoot:process.env.SystemRoot??'C:\\Windows',ARCANA_PROJECT_BUILD_LEASE:key}});
   let done=false,out='';
   const finish=(lease:ProjectBuildLease|null)=>{if(done)return;done=true;clearTimeout(timer);if(!lease){child.stdin?.end();child.kill();}resolve(lease);};
   const timer=setTimeout(()=>finish(null),5000);
   child.once('error',()=>finish(null));child.once('exit',()=>finish(null));child.stdin?.on('error',()=>finish(null));child.stderr?.resume();
   child.stdout?.on('data',(b:Buffer)=>{if(done)return;out+=b.toString('ascii');if(out.length>32){finish(null);return;}if(!out.includes('\n'))return;
    if(out.trim()!=='READY'){finish(null);return;}const lease=new ProjectBuildLease(child);child.unref();
    // Keep stdin open but let a QA Node process / Electron quit without waiting
    // on the idle child. OS pipe closure is the crash-release signal.
    for(const stream of [child.stdin,child.stdout,child.stderr]){(stream as unknown as {unref?:()=>void}|null)?.unref?.();}
    finish(lease);
   });
  });
 }
}
const runName=/^build-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hash=/^[A-F0-9]{64}$/;
const safeRel=(rel:string)=>rel===''||rel.length<=2048&&rel.split('/').every(s=>s&&s!=='.'&&s!=='..'&&!/[\\:*?"<>|\x00-\x1f]|[. ]$/.test(s));
const sorted=(rows:CacheRow[])=>[...rows].sort((a,b)=>a.rel<b.rel?-1:a.rel>b.rel?1:0);
function rows(value:unknown):CacheRow[]{
 if(!Array.isArray(value)||!value.length||value.length>8192)throw Error('CACHE_INVENTORY_INVALID');
 const seen=new Set<string>();let total=0;
 for(const r of value){if(!r||typeof r.rel!=='string'||!safeRel(r.rel)||seen.has(r.rel.toUpperCase())||typeof r.id!=='string'||!/^[A-F0-9]{8}:[A-F0-9]{16}$/.test(r.id)||typeof r.dir!=='boolean'||!Number.isSafeInteger(r.size)||r.size<0||r.size>128*1048576||!(r.dir?r.sha256===''&&r.mtime===''&&r.size===0:hash.test(r.sha256)&&typeof r.mtime==='string'&&/^\d{1,19}$/.test(r.mtime)))throw Error('CACHE_INVENTORY_INVALID');
 seen.add(r.rel.toUpperCase());total+=r.size;if(total>2*1024*1048576)throw Error('CACHE_INVENTORY_LIMIT');}
 const result=sorted(value as CacheRow[]);if(result[0].rel!==''||!result[0].dir)throw Error('CACHE_ROOT_INVALID');return result;
}
function same(a:CacheRow,b:CacheRow){return a.rel===b.rel&&a.id===b.id&&a.sha256===b.sha256&&a.size===b.size&&a.dir===b.dir&&a.mtime===b.mtime;}
export function sameInventory(a:CacheRow[],b:CacheRow[]){return a.length===b.length&&a.every((r,i)=>same(r,b[i]));}
function retentionHistory(value:unknown):RetentionHistory{
 const h=value as RetentionHistory;if(!h||typeof h.digest!=='string'||(h.digest!==''&&!hash.test(h.digest))||!Array.isArray(h.runs)||h.runs.length>512||(!h.digest&&h.runs.length))throw Error('RETENTION_INVALID');
 const seen=new Set<string>();return {digest:h.digest,runs:h.runs.map(r=>{if(!r||typeof r.run!=='string'||!runName.test(r.run)||seen.has(r.run))throw Error('RETENTION_INVALID');seen.add(r.run);return {run:r.run,rows:r.rows===null?null:rows(r.rows)};})};
}
// Full envelope + separately verified source inventory. A null source means
// it was proved absent; undefined means it is unknown and cannot be reclaimed.
export function retentionRows(envelope:CacheRow[]|undefined,source:CacheRow[]|null|undefined):CacheRow[]|null{
 if(!envelope||source===undefined)return null;
 return rows([...envelope,...(source??[]).map(r=>({...r,rel:r.rel?'source/'+r.rel:'source'}))]);
}
export function cacheKey(identity:unknown,options:unknown,config:string,install:unknown,files:Map<string,string>){
 return sha(JSON.stringify([CACHE_FORMAT,identity,options,sha(config),install,[...files.keys()].sort()]));
}
// RC files are parsed into application-owned constants; original rc bytes are
// never present in the compiled source tree.
export function snapshotInputs(files:Map<string,string>,config:string){
 const result=new Map([...files].filter(([rel])=>!/^\.?latexmkrc$/i.test(rel.split('/').at(-1)!)));
 if(config)result.set('arcanatex-generated.latexmkrc',sha(config));return result;
}
export function cacheChanges(before:Map<string,string>,after:Map<string,string>):string[]|null{
 if(before.size!==after.size||[...after].some(([r])=>!before.has(r)))return null;
 const changes=[...after].filter(([r,h])=>before.get(r)!==h).map(([r])=>r);
 // New class/package/program/config bytes deserve a clean build. Ordinary
 // content changes are handled by latexmk's dependency scheduler.
 return changes.every(r=>/\.(tex|bib|png|jpe?g|pdf|eps|ps|svg|tikz|csv|tsv|dat|txt)$/i.test(r))?changes:null;
}
export class BuildCache {
 constructor(private helper:string,private root:string){}
 private call(op:'cache-audit'|'cache-sync'|'cache-clean'|'run-audit'|'run-clean'|'cache-usage'|'retention-load'|'retention-save'|'retention-clean',run:string,plan?:object):Promise<unknown>{
  if(!(op.startsWith('retention-')?hash:runName).test(run))return Promise.reject(Error('INVALID_CACHE_RUN'));
  const body=plan?Buffer.from(JSON.stringify(plan)):Buffer.alloc(0);
  if(body.length>=8*1024*1024)return Promise.reject(Error('CACHE_PLAN_LIMIT'));
  return new Promise((resolve,reject)=>{
   const child=spawn(this.helper,[],{windowsHide:true,shell:false,stdio:['pipe','pipe','pipe'],env:{SystemRoot:process.env.SystemRoot??'C:\\Windows',ARCANA_CACHE_OPERATION:op+'|'+run}});
   const chunks:Buffer[]=[];let size=0,done=false;
   const finish=(e?:Error,value?:unknown)=>{if(done)return;done=true;clearTimeout(timer);if(e)reject(e);else resolve(value);};
   const timer=setTimeout(()=>{child.kill();},60000);
   child.on('error',()=>finish(Error('CACHE_HELPER_LAUNCH')));child.stdin.on('error',()=>child.kill());child.stderr.resume();
   child.stdout.on('data',(b:Buffer)=>{size+=b.length;if(size>8*1024*1024)child.kill();else chunks.push(b);});
   child.on('close',code=>{try{if(code!==0||size>8*1024*1024)throw Error('CACHE_HELPER_FAILED');const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(value.ok!==true)throw Error('CACHE_REFUSED:'+String(value.code??'UNKNOWN'));finish(undefined,op==='cache-usage'?value.usage:op.startsWith('retention-')?value.history:value.rows);}catch(e){finish(e instanceof Error?e:Error('CACHE_HELPER_FAILED'));}});
   child.stdin.end(Buffer.concat([Buffer.from(JSON.stringify({op,root:this.root,parts:[run],bodyBytes:body.length})+'\n'),body]));
  });
 }
 async audit(run:string){return rows(await this.call('cache-audit',run));}
 async clean(run:string,expected:CacheRow[]){await this.call('cache-clean',run,{run,expected});}
 async auditRun(run:string){return rows(await this.call('run-audit',run));}
 async cleanRun(run:string,expected:CacheRow[]){await this.call('run-clean',run,{run,expected});}
 async loadRetention(project:string){return retentionHistory(await this.call('retention-load',project));}
 async saveRetention(project:string,history:RetentionHistory,runs:RetentionEntry[]){return retentionHistory(await this.call('retention-save',project,{digest:history.digest,runs}));}
 async cleanRetained(project:string,history:RetentionHistory,run:string){await this.call('retention-clean',project,{digest:history.digest,run});}
 async usage(run:string){
   const info=await this.call('cache-usage',run) as {runs:number;bytes:number;entries:number;blocked:number};
   if(!info||![info.runs,info.bytes,info.entries,info.blocked].every(n=>Number.isSafeInteger(n)&&n>=0))throw Error('CACHE_CAPACITY_UNVERIFIED');
   // Fail closed even if an inconsistent/older native helper reports success.
   if(info.blocked>0)throw Error('CACHE_CAPACITY_BLOCKED');
   if(info.runs>=512)throw Error('CACHE_CAPACITY_RUNS');
   if(info.bytes>=8*1024**3)throw Error('CACHE_CAPACITY_BYTES');
   if(info.entries>100000)throw Error('CACHE_CAPACITY_ENTRIES');
   return info;
 }
 async sync(previous:CacheReceipt,stage:string,staged:CacheRow[],wanted:Map<string,string>,changes:string[]){
  const newRows=rows(await this.call('cache-sync',previous.run,{run:previous.run,stage,expected:previous.rows,staged,changes}));
  const changed=new Set(changes);
  if(newRows.length!==previous.rows.length)throw Error('CACHE_SYNC_TREE_CHANGED');
  for(let i=0;i<newRows.length;i++){const a=previous.rows[i],b=newRows[i];
   if(changed.has(b.rel)){if(a.rel!==b.rel||a.id!==b.id||b.dir||b.sha256!==wanted.get(b.rel)||BigInt(b.mtime)/10000000n<=BigInt(a.mtime)/10000000n)throw Error('CACHE_SYNC_UNVERIFIED');}
   else if(!same(a,b))throw Error('CACHE_SYNC_UNEXPECTED_CHANGE');
  }return newRows;
 }
}
const resultPath=(rel:string)=>rel==='arcanatex-result'||rel.startsWith('arcanatex-result/');
const outputExt=/\.(?:aux|bbl|toc|lof|lot|fdb_latexmk|fls|log|pdf|dvi|xdv|synctex\.gz|out|blg|idx|ind|ilg|nav|snm|vrb)$/i;
export function verifyInputs(inventory:CacheRow[],inputs:Map<string,string>,allowOutputs:boolean){
 const remaining=new Set(inputs.keys());
 for(const r of inventory){
  if(r.dir)continue;
  if(inputs.has(r.rel)){if(r.sha256!==inputs.get(r.rel))throw Error('CACHE_INPUT_CHANGED');remaining.delete(r.rel);}
  else if(!resultPath(r.rel)||!allowOutputs||!outputExt.test(r.rel))throw Error('CACHE_UNEXPECTED_FILE');
 }
 if(remaining.size)throw Error('CACHE_INPUT_MISSING');
}
// Dependency records may refer only to the exact work tree or to the approved
// TeX installation. Do not seed arbitrary latexmk rule names, paths or output
// destinations from a document. Unknown formats merely disable acceleration.
export async function verifyDependencies(source:string,texRoot:string,inventory:CacheRow[],main:string){
 const toSlash=(s:string)=>s.replace(/\\/g,'/');
 const base=toSlash(source).toLowerCase().replace(/\/$/,'')+'/',tex=toSlash(texRoot).toLowerCase().replace(/\/$/,'')+'/';
 const known=new Set(inventory.map(r=>r.rel.toLowerCase()));
 const validPath=(raw:string,output=false)=>{
  let s=toSlash(raw).replace(/^\.\//,'');if(!s||s.includes('\0')||s.split('/').some(v=>v==='..'||v==='.'))return false;
  const lower=s.toLowerCase();
  if(lower.startsWith(base))s=s.slice(base.length);
  else if(lower.startsWith(tex))return !output&&safeRel(s.slice(tex.length));
  else if(/^[a-z]:|^\//i.test(s))return false;
  return safeRel(s)&&(output?resultPath(s)&&known.has(s.toLowerCase()):known.has(s.toLowerCase()));
 };
 const stem=path.basename(main,path.extname(main));
 const read=async(ext:string)=>{const rel='arcanatex-result/'+stem+ext,row=inventory.find(r=>r.rel===rel&&!r.dir);if(!row||row.size>8*1024*1024)throw Error('CACHE_DEPENDENCIES_MISSING');const data=await readManaged(path.join(source,...rel.split('/')),8*1024*1024);if(sha(data)!==row.sha256)throw Error('CACHE_DEPENDENCIES_CHANGED');return new TextDecoder('utf-8',{fatal:true}).decode(data);};
 for(const line of (await read('.fls')).split(/\r?\n/)){
  if(!line)continue;
  if(line.startsWith('PWD ')){if(toSlash(line.slice(4)).toLowerCase().replace(/\/$/,'')+'/'!==base)throw Error('CACHE_EXTERNAL_CWD');}
  else if(line.startsWith('INPUT ')){if(!validPath(line.slice(6)))throw Error('CACHE_EXTERNAL_INPUT');}
  else if(line.startsWith('OUTPUT ')){if(!validPath(line.slice(7),true))throw Error('CACHE_EXTERNAL_OUTPUT');}
  else throw Error('CACHE_UNKNOWN_FLS');
 }
 const ruleAllowed=(name:string)=>{if(/^(?:latex|pdflatex|lualatex|xelatex|dvipdf)$/.test(name))return true;const match=/^(?:bibtex|biber|makeindex) (.+)$/.exec(name);return !!match&&safeRel(match[1])&&resultPath(match[1])&&match[1].split('/').every(part=>/^[\p{L}\p{N}_ .-]+$/u.test(part));};
 const fdb=(await read('.fdb_latexmk')).split(/\r?\n/);if(fdb.shift()!=='# Fdb version 4')throw Error('CACHE_UNKNOWN_FDB');
 let section='';for(const line of fdb){
  if(!line.trim())continue;
  if(line.startsWith('["')){
   const m=/^\["([^"]+)"\] [\d.]+ "([^"]+)" "([^"]+)" "([^"]+)" [\d.]+ [\d-]+$/.exec(line);
   if(!m||!ruleAllowed(m[1])||!validPath(m[2])||!validPath(m[3],true)||!safeRel(m[4]))throw Error('CACHE_UNKNOWN_RULE');
   section='input';continue;
  }
  if(/^\s+\(generated\)$/.test(line)){section='generated';continue;}
  if(/^\s+\(rewritten before read\)$/.test(line)){section='rewritten';continue;}
  const m=/^\s+"([^"]+)"(?: [\d.]+ \d+ [a-fA-F0-9]+ "([^"]*)")?$/.exec(line);
  if(!m||!section||(m[2]&&!ruleAllowed(m[2]))||!validPath(m[1],section!=='input'))throw Error('CACHE_EXTERNAL_RULE_PATH');
 }
}
