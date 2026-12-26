import path from 'node:path';
import { spawn,type ChildProcess } from 'node:child_process';
import { lstat,mkdir,writeFile } from 'node:fs/promises';
import { createReadStream,createWriteStream,type WriteStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { buildArguments,classifyBuild,parseBuildLog,presetConfig,validMain } from './buildPlan';
import { approvedRc } from './buildRc';
import type { BuildRequest,BuildView,PdfArtifact } from './buildTypes';
import { checkedDirectory,managedDirectory,readManaged,sha,uuid,writeManagedJson } from './managedStorage';
import type { ProjectService } from './projectService';
import {retireBuildArtifact} from './pdfExport';
import {parseSync,decompressSync,decodeIndex,inverse,forward,SYNC_MAX,type SyncIndex} from './pdfSync';
import type {PdfJump} from './buildTypes';
import {TexInstallation} from './texInstallation';
import {BuildCache,ProjectBuildLease,cacheKey,snapshotInputs,cacheChanges,verifyInputs,verifyDependencies,sameInventory,retentionRows,RETAIN_SUCCESSFUL_RUNS,type RetentionHistory,type CacheReceipt,type CacheRow} from './buildCache';
type Attempt={run:string;runId:string;source:string;stagedSource:string;cacheDir:string;main:string;files:Map<string,string>;inputs:Map<string,string>;key:string;texRoot:string;draft:boolean;args:string[];env:NodeJS.ProcessEnv;warm:boolean;changes:number;staged?:CacheRow[];prior?:CacheReceipt;envelope?:CacheRow[];stagingRemoved?:boolean;planHash?:string;logName:string;allowReuse:boolean};
const MAX_PDF=128*1048576,MAX_LOG=2*1048576,MAX_RAW_LOG=64*1048576,MAX_BUILD_MS=5*60*1000;
const empty=(projectId:string):BuildView=>({projectId,id:null,status:'IDLE',stage:'',log:'',diagnostics:[],elapsed:0,exitCode:null,candidate:null,lastGood:null,partial:null});
function request(value:unknown):BuildRequest{
 if(!value||typeof value!=='object')throw Error('INVALID_BUILD_REQUEST');const v=value as Record<string,unknown>;
 if(!['fileId,force,mode,preset,stopOnError','draft,fileId,force,mode,preset,stopOnError'].includes(Object.keys(v).sort().join(','))||!uuid(v.fileId)||!['platex','uplatex','pdflatex','lualatex','xelatex','trusted-rc'].includes(String(v.preset))||!['restricted','strict'].includes(String(v.mode))||typeof v.force!=='boolean'||typeof v.stopOnError!=='boolean'||(v.draft!==undefined&&typeof v.draft!=='boolean'))throw Error('INVALID_BUILD_REQUEST');return v as unknown as BuildRequest;
}
type ResultFile={artifact:PdfArtifact;filename:string;run:string;sync?:SyncIndex;generated?:string;syncFile?:string};
export class BuildService{
 private view:BuildView=empty('');private child:ChildProcess|null=null;private cancelled=false;private started=0;private locked=false;
 private candidate:ResultFile|null=null;private good:ResultFile|null=null;private partial:ResultFile|null=null;private workspace='';private key='';
 private projectLease:ProjectBuildLease|null=null;
 // Durable receipts authorize cleanup only. Incremental receipts remain
 // Main-memory-only; never use retention data to seed a compiler.
 private history:RetentionHistory|null=null;private refusedRuns=new Set<string>();
 private activeCache:CacheReceipt|null=null;private pendingCache:CacheReceipt|null=null;private attempt:Attempt|null=null;private rawLog:WriteStream|null=null;private logBytes=0;private logFailed=false;private pdfTimer:ReturnType<typeof setTimeout>|undefined;
 constructor(private readonly runner:string,private readonly storageRoot:string,private readonly projects:ProjectService,private readonly confirm:(title:string,detail:string)=>Promise<boolean>,private readonly tex=new TexInstallation(runner,storageRoot,confirm)){}
 get busy(){return this.locked;}
 private cacheHelper(){return new BuildCache(path.join(path.dirname(this.runner),'ProjectReader.exe'),this.storageRoot);}
 private get retentionProject(){return this.key.slice('last-good-'.length);}
 private async sweepRetention(){
    const history=this.history,lease=this.projectLease;if(!history||!lease?.held||history.runs.length<=RETAIN_SUCCESSFUL_RUNS||history.runs.at(-1)?.run!=='build-'+this.good?.artifact.id)return;
    const start=performance.now(),helper=this.cacheHelper(),project=this.retentionProject;
    const protectedRuns=new Set([this.activeCache?.run,this.pendingCache?.run,...[this.good,this.partial,this.candidate].map(r=>r&&path.basename(r.run)),this.attempt&&path.basename(this.attempt.run),this.attempt&&path.basename(path.dirname(this.attempt.source))]);
    const removed=new Set<string>();
    for(const entry of history.runs.slice(0,-RETAIN_SUCCESSFUL_RUNS)){
       if(!lease.held||this.projectLease!==lease||this.cancelled)break;
       if(!entry.rows||protectedRuns.has(entry.run)||this.refusedRuns.has(entry.run))continue;
       try{await helper.cleanRetained(project,history,entry.run);removed.add(entry.run);this.append('\nCache: reclaimed obsolete verified build '+entry.run+'\n');}
       catch{this.refusedRuns.add(entry.run);this.append('\nCache: obsolete run cleanup refused; retained for safety: '+entry.run+'\n');}
    }
    if(removed.size&&lease.held&&this.projectLease===lease){try{this.history=await helper.saveRetention(project,history,history.runs.filter(r=>!removed.has(r.run)));}catch{this.history=null;this.append('\nCache retention record update refused; further cleanup disabled for this selection.\n');}}
    this.append('\nCache retention cleanup ms: '+Math.round(performance.now()-start)+'; removed '+removed.size+'\n');
 }
 private async rememberSuccess(c:ResultFile){
    if(!this.history||!this.projectLease?.held)return;
    const a=this.attempt,history=this.history,run=path.basename(c.run);if(!a)return;
    try{
       let entries=[...history.runs];
       // The stable source may be older than the latest five publications.
       // Only update its recorded source inventory after a verified build.
       const stable=this.pendingCache;
       if(stable&&stable.run!==run)entries=entries.map(e=>e.run===stable.run&&e.rows?{run:e.run,rows:retentionRows(e.rows.filter(r=>r.rel!=='source'&&!r.rel.startsWith('source/')),stable.rows)}:e);
       let receipt:CacheRow[]|null=null;
       try{receipt=retentionRows(a.envelope,stable?.run===run?stable.rows:a.warm&&a.stagingRemoved?null:undefined);}catch{/* unverified envelope/source retained, never deletion authority */}
       entries.push({run,rows:receipt});
       this.history=await this.cacheHelper().saveRetention(this.retentionProject,history,entries);
       await this.sweepRetention();
    }catch{this.history=null;this.append('\nCache retention record refused; existing runs retained, further cleanup disabled for this selection.\n');}
 }
 private assertProject(id:unknown){if(!uuid(id)||id!==this.view.projectId)throw Error('STALE_PROJECT');return id;}
 async select(id:string){if(this.locked)throw Error('BUSY');this.activeCache=this.pendingCache=null;this.history=null;this.refusedRuns.clear();this.projectLease?.release();this.projectLease=null;const location=this.projects.sessionLocation(id);this.view=empty(id);this.good=this.partial=this.candidate=null;
  try{this.workspace=await managedDirectory(this.storageRoot,'workspace');this.key='last-good-'+sha(location.root.toUpperCase()+'\0'+location.rootId);
    this.projectLease=await ProjectBuildLease.acquire(path.join(path.dirname(this.runner),'ProjectReader.exe'),sha(this.workspace.toUpperCase()+'\0'+this.key));
    if(!this.projectLease?.held){this.view.log='BUILD_PROJECT_IN_USE: 別のArcanaTeXがこのプロジェクトのコンパイル領域を使用中か、使用権を確認できません。別のウィンドウを閉じて再試行してください。';return;}
    const stored=JSON.parse((await readManaged(path.join(this.workspace,this.key+'.json'),4096)).toString('utf8')) as PdfArtifact;
    if(!uuid(stored.id)||stored.partial!==false||!Number.isInteger(stored.pages)||stored.pages!<1||stored.pages!>100000||!Number.isInteger(stored.bytes)||stored.bytes<5||stored.bytes>MAX_PDF||!/^[A-F0-9]{64}$/.test(stored.sha256))throw Error('INVALID_STATE');
    const run=path.join(this.workspace,'build-'+stored.id),filename=path.join(run,'published.pdf');await checkedDirectory(run);const body=await readManaged(filename,MAX_PDF);if(body.length!==stored.bytes||sha(body)!==stored.sha256)throw Error('FILE_CHANGED');this.good={artifact:stored,filename,run};if(typeof stored.generatedName==='string'&&stored.generatedName===path.basename(stored.generatedName)&&stored.generatedName.toLowerCase().endsWith('.pdf')&&validMain(stored.generatedName.slice(0,-4)+'.tex'))this.good.generated=path.join(run,'source','arcanatex-result',stored.generatedName);this.view.lastGood=stored;if(typeof stored.syncSha256==='string'&&/^[A-F0-9]{64}$/.test(stored.syncSha256)){try{const data=await readManaged(path.join(run,'sync-index.json'),SYNC_MAX);if(sha(data)===stored.syncSha256)this.good.sync=decodeIndex(data);}catch{/* Old or invalid mapping cannot grant navigation. */}}
   }catch{/* Missing/invalid cached result never grants access or replaces source. */}
   if(this.projectLease?.held)try{const h=await this.cacheHelper().loadRetention(this.retentionProject);if(h.runs.length&&h.runs.at(-1)?.run!=='build-'+this.good?.artifact.id)throw Error('RETENTION_LAST_GOOD_CHANGED');this.history=h;}catch{this.append('\nCache retention record unavailable or inconsistent; existing runs retained.\n');}
 }
 status(id:unknown){this.assertProject(id);return {...this.view,elapsed:this.locked?Math.round(performance.now()-this.started):this.view.elapsed};}
 async inverse(projectId:unknown,id:unknown,page:unknown,x:unknown,y:unknown){this.assertProject(projectId);const good=this.good;if(this.locked||!good?.sync||good.artifact.id!==id||typeof page!=='number'||!Number.isSafeInteger(page)||page<1||page>(good.artifact.pages??0)||typeof x!=='number'||typeof y!=='number'||![x,y].every(v=>Number.isFinite(v)&&v>=0&&v<=20000))return null;
    const location=inverse(good.sync,page,x,y);if(!location||!await this.projects.verifySyncSource(projectId,location.relative,location.sha256)||this.good!==good||this.view.projectId!==projectId)return null;return location;}
 async forward(projectId:unknown,id:unknown,fileId:unknown,line:unknown):Promise<PdfJump|null>{this.assertProject(projectId);const good=this.good;if(this.locked||!good?.sync||good.artifact.id!==id||typeof line!=='number'||!Number.isSafeInteger(line)||line<1||line>10000000)return null;const relative=this.projects.sessionRelative(projectId,fileId),hash=new Map(good.sync.files).get(relative);if(!hash||!await this.projects.verifySyncSource(projectId,relative,hash)||this.good!==good||this.view.projectId!==projectId)return null;
    const point=forward(good.sync,relative,line);return point&&point.page<=(good.artifact.pages??0)?{...point,artifactId:good.artifact.id,serial:randomUUID()}:null;}
 // Retire only exact known artifacts from this application's build directory.
 // Never recurse into a TeX-created directory, touch source, or remove on failure.
 private async retire(result:ResultFile|null){if(!this.projectLease?.held||!result||!result.artifact.partial||result===this.good||result===this.candidate||result===this.partial)return;const helper=path.join(path.dirname(this.runner),'ProjectReader.exe');const run='build-'+result.artifact.id;
   const remove=async(name:string,hash:string)=>{await retireBuildArtifact(helper,this.storageRoot,[run,name],hash);};
  try{await remove('published.pdf',result.artifact.sha256);if(result.generated&&this.activeCache?.run!==run&&this.pendingCache?.run!==run)await retireBuildArtifact(helper,this.storageRoot,[run,'source','arcanatex-result',path.basename(result.generated)],result.artifact.sha256);if(result.artifact.syncSha256)await remove('sync-index.json',result.artifact.syncSha256);}catch{/* Refused or locked files remain intact. */}}

 private append(msg:string){this.view.log=(this.view.log+msg);if(this.view.log.length>MAX_LOG)this.view.log='[earlier log omitted; raw log stored in build folder]\n'+this.view.log.slice(-MAX_LOG+100);}
 private record(bytes:Buffer,decoder:StringDecoder){this.logBytes+=bytes.length;if(this.logBytes>MAX_RAW_LOG){if(!this.logFailed){this.logFailed=true;this.append('\nRaw log limit exceeded; build stopped.\n');this.child?.kill();}return;}if(!this.logFailed&&this.rawLog&&!this.rawLog.write(bytes)){const c=this.child;c?.stdout?.pause();c?.stderr?.pause();this.rawLog.once('drain',()=>{c?.stdout?.resume();c?.stderr?.resume();});}this.append(decoder.write(bytes));}
 private finish(status:BuildView['status'],stage=''){if(this.pdfTimer)clearTimeout(this.pdfTimer);this.pdfTimer=undefined;this.pendingCache=null;this.attempt=null;this.view.status=status;this.view.stage=stage;this.view.elapsed=Math.round(performance.now()-this.started);this.locked=false;}
 cancel(id:unknown){this.assertProject(id);if(!this.locked)return false;this.cancelled=true;if(this.child)this.child.kill();else if(this.view.stage==='PDF検証待ち'){this.candidate=null;this.view.candidate=null;this.finish('CANCELLED');}return true;}
 dispose(){this.cancelled=true;this.child?.kill();if(this.pdfTimer)clearTimeout(this.pdfTimer);this.projectLease?.release();this.projectLease=null;}
 async start(projectId:unknown,raw:unknown){const id=this.assertProject(projectId);if(this.locked)throw Error('BUSY');const opts=request(raw);if(!this.projectLease?.held){await this.select(id);if(!this.projectLease?.held){this.view.status="FAILED";return this.status(id);}}this.locked=true;this.cancelled=false;this.started=performance.now();this.candidate=null;this.pendingCache=null;this.attempt=null;if(!opts.draft){const previousPartial=this.partial;this.partial=null;await this.retire(previousPartial);}const buildId=randomUUID();this.view={...empty(id),id:buildId,status:'BUILDING',stage:'準備',lastGood:this.good?.artifact??null,partial:this.partial?.artifact??null,draft:!!opts.draft};
  try{
    this.workspace=await managedDirectory(this.storageRoot,'workspace');this.view.stage='TeX Live 構成検証';const install=await this.tex.ensure(),texBin=path.join(install.root,'bin','windows');if(this.cancelled)throw Error('CANCELLED');
    if(!await this.confirm('信頼済みプロジェクトのコンパイル','TeX・Lua・依存ツールは完全なOSサンドボックスではありません。信頼できるソースだけを実行してください。元のフォルダではなく新規作業コピーで実行します。\nShell Escape: '+opts.mode)){this.finish('CANCELLED');return this.status(id);}
    if(this.cancelled)throw Error('CANCELLED');const run=path.join(this.workspace,'build-'+buildId),runName=path.basename(run),guard=this.cacheHelper();
     await this.sweepRetention();
     const usageStart=performance.now();
     // Serialize the pre-admission count and new directory reservation across
     // cooperating projects. This is an admission watermark, not a disk quota.
     const admission=await ProjectBuildLease.acquire(path.join(path.dirname(this.runner),'ProjectReader.exe'),sha(this.workspace.toUpperCase()+'\0RETENTION-ADMISSION'));
     if(!admission?.held)throw Error('CACHE_ADMISSION_BUSY');let runId:string;
     try{
       const usage=await guard.usage(runName);this.append('Cache capacity: '+usage.runs+' runs; '+usage.bytes+' logical bytes; '+usage.blocked+' blocked entries; ms='+Math.round(performance.now()-usageStart)+'\n');
       if(usage.runs>=384||usage.bytes>=6*1024**3)this.append('CACHE_CAPACITY_WARNING: コンパイル作業領域の容量が上限に近づいています。\n');
       if(this.cancelled||!admission.held||!this.projectLease?.held)throw Error('CANCELLED');await mkdir(run);await checkedDirectory(run);const created=await guard.auditRun(runName);if(created.length!==1)throw Error('CACHE_NEW_RUN_CHANGED');runId=created[0].id;
     }catch(e){const reason=e instanceof Error?e.message:'CACHE_CAPACITY_UNVERIFIED';this.append('Cache admission refused: '+reason+'\n');if(reason.includes('CACHE_CAPACITY_BLOCKED'))this.append('\u691c\u8a3c\u3067\u304d\u306a\u3044\u30ad\u30e3\u30c3\u30b7\u30e5\u9805\u76ee\u304c\u3042\u308b\u305f\u3081\u3001\u30b3\u30f3\u30d1\u30a4\u30eb\u3092\u4e2d\u6b62\u3057\u307e\u3057\u305f\u3002\n');this.append('コンパイル作業領域の容量上限に達したか、安全に確認できませんでした。既存のPDFを保持し、不明な領域は自動削除しません。ログを確認してください。\n');throw e;}finally{admission.release();}
    const source=path.join(run,'source'),cache=path.join(run,'cache');await mkdir(source);await mkdir(cache);
    this.view.stage='スナップショット';const snapshotStart=performance.now();const snapshot=await this.projects.buildSnapshot(id,opts.fileId,source,()=>this.cancelled);
    this.append('Snapshot preparation ms: '+Math.round(performance.now()-snapshotStart)+'\n');if(!validMain(snapshot.main))throw Error('INVALID_MAIN_NAME');if(this.cancelled)throw Error('CANCELLED');
    let preset=opts.preset,config='';
    if(preset==='trusted-rc'){
      if(snapshot.rcs.size!==1)throw Error('RC_MISSING_OR_AMBIGUOUS');const rc=[...snapshot.rcs.entries()][0];this.view.stage='rc確認';
      let result:ReturnType<typeof approvedRc>;try{result=approvedRc(rc[1].text);}catch(e){await this.confirm('未対応のlatexmkrc（コンパイル不可）',rc[0]+'\nSHA-256: '+rc[1].sha256+'\n'+rc[1].text+'\n理由: '+String((e as Error).message));throw e;}
      if(!await this.confirm('latexmkrcの信頼確認',rc[0]+'\nSHA-256: '+rc[1].sha256+'\n'+rc[1].text+'\n許可済み宣言を作業領域に再生成します。元のPerlコードは実行しません。')){this.finish('CANCELLED');return this.status(id);}
      preset=result.preset;config=result.config;
    }else config=presetConfig(preset);
    if(this.cancelled)throw Error('CANCELLED');if(config)await writeFile(path.join(source,'arcanatex-generated.latexmkrc'),config,{flag:'wx'});
    const resultDir=path.join(source,'arcanatex-result');await mkdir(resultDir);
    const manifest={buildId,main:snapshot.main,files:[...snapshot.files],bytes:snapshot.bytes,skipped:snapshot.skipped,preset,escape:opts.mode,draft:!!opts.draft,texRelease:install.release,texFingerprint:install.fingerprint};await writeFile(path.join(run,'source-manifest.json'),JSON.stringify(manifest),{flag:'wx'});
    const args=buildArguments({...opts,preset,main:snapshot.main});args.splice(args.length-1,0,'-outdir=arcanatex-result');
    this.append('Snapshot: '+snapshot.files.size+' files, '+snapshot.bytes+' bytes; skipped '+snapshot.skipped+' non-input/generated entries.\n'+args.join(' ')+'\n');
    this.view.stage='コンパイル';const systemRoot=process.env.SystemRoot??'C:\\Windows';const env={SystemRoot:systemRoot,WINDIR:systemRoot,ComSpec:path.join(systemRoot,'System32','cmd.exe'),PATH:texBin+';'+path.join(systemRoot,'System32'),ARCANA_TEX_ROOT:install.root,ARCANA_TEX_FINGERPRINT:install.fingerprint,PATHEXT:'.COM;.EXE;.BAT;.CMD',TEMP:cache,TMP:cache,HOME:cache,USERPROFILE:cache,TEXMFHOME:cache,TEXMFVAR:cache,TEXMFCONFIG:cache,TEXMFCACHE:cache,openin_any:'p',openout_any:'p'};
    const inputs=snapshotInputs(snapshot.files,config),key=cacheKey(this.projects.sessionLocation(id),{preset,requestedPreset:opts.preset,main:snapshot.main,mode:opts.mode,stopOnError:opts.stopOnError,rcs:[...snapshot.rcs].map(([n,r])=>[n,r.sha256]).sort()},config,install,snapshot.files);
    const previous=this.activeCache;this.activeCache=null;
    const a:Attempt={run,runId,source,stagedSource:source,cacheDir:cache,main:snapshot.main,files:snapshot.files,inputs,key,texRoot:install.root,draft:!!opts.draft,args,env,warm:false,changes:0,logName:'compiler-output.log',allowReuse:!opts.draft};
    this.attempt=a;
    const prep=performance.now(),changes=previous?cacheChanges(previous.inputs,inputs):null;
    if(!opts.force&&!opts.draft&&previous&&previous.key===key&&changes!==null){
      try{
        const helper=this.cacheHelper(),stageName=path.basename(run);
        a.staged=await helper.audit(stageName);verifyInputs(a.staged,inputs,false);
        const current=await helper.audit(previous.run);if(!sameInventory(current,previous.rows))throw Error('CACHE_TREE_CHANGED');
        const stable=path.join(this.workspace,previous.run,'source');
        await verifyDependencies(stable,install.root,current,snapshot.main);
        const synchronized=changes.length?await helper.sync(previous,stageName,a.staged,inputs,changes):current;
        verifyInputs(synchronized,inputs,true);
        if(this.cancelled)throw Error('CANCELLED');
        const plan=Buffer.from(JSON.stringify({run:previous.run,stage:stageName,expected:synchronized,inputs:[...inputs.keys()]}));
        if(plan.length>=8*1024*1024)throw Error('CACHE_PLAN_LIMIT');
        await writeFile(path.join(run,'cache-plan.json'),plan,{flag:'wx'});
        a.source=stable;a.warm=true;a.changes=changes.length;a.prior=previous;a.planHash=sha(plan);
        this.append('Cache: incremental; '+changes.length+' changed input(s); stable work tree verified.\n');
      }catch(e){this.append('Cache: full fallback — '+(e instanceof Error?e.message:'CACHE_REFUSED')+'\n');}
    }else this.append('Cache: full — '+(opts.force?'explicit full compile':opts.draft?'draft isolated':!previous?'no verified session receipt':previous.key!==key?'configuration or input topology changed':'unsupported input change')+'\n');
     // Even a superseded stable tree is retained with its publication until
     // the authenticated history proves it is outside the newest five.
    this.append('Cache preparation ms: '+Math.round(performance.now()-prep)+'\n');
    if(this.cancelled)throw Error('CANCELLED');
    this.launch(a);
    return this.status(id);
  }catch(e){this.append('\n'+(e instanceof Error?e.message:'BUILD_FAILED'));this.activeCache=null;this.finish(this.cancelled?'CANCELLED':'FAILED');return this.status(id);}
 }
 private launch(a:Attempt){ if(!this.projectLease?.held)throw Error("BUILD_PROJECT_LEASE_LOST");
    this.logBytes=0;this.logFailed=false;
    const env={...a.env,...(a.warm?{ARCANA_CACHE_PLAN_RUN:path.basename(a.run),ARCANA_CACHE_PLAN_HASH:a.planHash}:{} )};
    const raw=createWriteStream(path.join(a.run,a.logName),{flags:'wx'});this.rawLog=raw;raw.on('error',()=>{this.logFailed=true;this.child?.kill();});
    const child=spawn(this.runner,a.args,{cwd:a.source,env,stdio:['ignore','pipe','pipe'],windowsHide:true,shell:false});this.child=child;
    const out=new StringDecoder('utf8'),err=new StringDecoder('utf8');child.stdout!.on('data',(d:Buffer)=>this.record(d,out));child.stderr!.on('data',(d:Buffer)=>this.record(d,err));
    const timer=setTimeout(()=>{this.cancelled=true;this.append('\nBuild time limit exceeded.\n');child.kill();},MAX_BUILD_MS);
    child.on('error',()=>{this.append('\nBuild launcher failed.\n');});child.once('close',code=>{clearTimeout(timer);this.child=null;this.append(out.end()+err.end());const complete=()=>{this.rawLog=null;void this.completed(a,code);};if(raw.destroyed)complete();else raw.end(complete);});
 }
 private async fallback(a:Attempt,reason:string){
    this.append('\nCache: full fallback — '+reason+'\n');const expected=a.staged;a.warm=false;a.source=a.stagedSource;a.logName='compiler-fallback.log';a.staged=undefined;a.prior=undefined;
    // Fresh staging tree was never used by TeX. Do not execute a fallback if
    // that tree changed while the incremental attempt ran.
    const current=await this.cacheHelper().audit(path.basename(a.run));if(!expected||!sameInventory(current,expected))throw Error('FALLBACK_SNAPSHOT_CHANGED');verifyInputs(current,a.inputs,false);
    if(this.cancelled)throw Error('CANCELLED');this.launch(a);
 }
 private async completed(a:Attempt,exitCode:number|null){ if(!this.projectLease?.held){this.activeCache=null;this.finish("FAILED","BUILD_PROJECT_LEASE_LOST");return;}
    const {run,source,main,files,draft}=a,resultDir=path.join(source,'arcanatex-result');
    this.view.exitCode=exitCode;this.view.diagnostics=parseBuildLog(this.view.log,new Set(files.keys()),source);if(this.cancelled){this.finish('CANCELLED');return;}
    try{
      if(this.logFailed)throw Error('LOG_LIMIT_OR_WRITE_FAILURE');
      const logPath=path.join(run,a.logName),stat=await lstat(logPath);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size!==this.logBytes)throw Error('LOG_INTEGRITY_FAILURE');
      const known=new Set(files.keys()),diagnostics=new Map<string,BuildView['diagnostics'][number]>();let engineRuns=0,bibRuns=0;const input=createReadStream(logPath,{encoding:'utf8'});const lines=createInterface({input,crlfDelay:Infinity});try{for await(const row of lines){if(this.cancelled)break;if(/Run number \d+ of rule '(?:latex|pdflatex|lualatex|xelatex)'/.test(row))engineRuns++;if(/Run number \d+ of rule '(?:bibtex|biber)(?: [^']*)?'/.test(row))bibRuns++;for(const d of parseBuildLog(row,known,source)){diagnostics.set(JSON.stringify(d),d);if(diagnostics.size>10000)throw Error('DIAGNOSTIC_LIMIT');}}}finally{lines.close();input.destroy();}this.view.diagnostics=[...diagnostics.values()];if(this.cancelled){this.finish('CANCELLED');return;}
      if(exitCode===126){this.tex.invalidate();throw Error('TEX_INSTALL_CHANGED_REAPPROVAL_REQUIRED: 設定または次回BUILDで再検証・再承認してください。');}
            this.append('TeX engine runs: '+engineRuns+'; bibliography runs: '+bibRuns+'\n');
      if(exitCode===124&&a.warm){await this.fallback(a,'native cache guard refused');return;}
      if(exitCode===null||exitCode===125||exitCode===124)throw Error('COMPILER_LAUNCH_FAILED');
      if(a.warm&&(exitCode!==0||this.view.diagnostics.some(d=>d.severity==='error'))){throw Error('INCREMENTAL_FAILED: last good PDF retained; next build is full');}
      if(a.warm&&a.changes>0&&engineRuns===0){await this.fallback(a,'changed inputs but no TeX engine execution');return;}
      if(a.warm&&a.changes===0&&engineRuns===0&&a.prior)this.view.diagnostics=[...a.prior.diagnostics,...this.view.diagnostics];
      if(draft){await checkedDirectory(resultDir);const filename=path.basename(main,path.extname(main));const pdfPath=path.join(resultDir,filename+'.pdf');try{await lstat(pdfPath);throw Error('UNEXPECTED_DRAFT_PDF');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
        if(exitCode!==0||this.view.diagnostics.some(d=>d.severity==='error')){this.finish('FAILED','ドラフト失敗・正常PDF保持');return;}
        const dvi=await readManaged(path.join(resultDir,filename+'.dvi'),MAX_PDF);if(dvi.length<2||dvi[0]!==247||dvi[1]!==2)throw Error('DRAFT_DVI_INVALID');
        this.finish(this.view.diagnostics.some(d=>d.severity==='warning')?'DRAFT_WARNING':'DRAFT','ドラフト確認完了・PDF未更新');return;
      }const publishStart=performance.now();await checkedDirectory(resultDir);const name=path.basename(main,path.extname(main))+'.pdf';const body=await readManaged(path.join(resultDir,name),MAX_PDF);if(!body.subarray(0,5).equals(Buffer.from('%PDF-'))||!body.subarray(-2048).includes(Buffer.from('%%EOF')))throw Error('PDF_INVALID');
      const status=classifyBuild(exitCode,this.view.diagnostics,true,false);const art:PdfArtifact={id:this.view.id!,sha256:sha(body),bytes:body.length,partial:status==='PARTIAL',...(a.warm?{}:{generatedName:name})};
      const filename=path.join(run,'published.pdf');await writeFile(filename,body,{flag:'wx'});if(this.cancelled){this.finish('CANCELLED');return;}
      const generated=path.join(resultDir,name),syncFile=path.join(resultDir,path.basename(main,path.extname(main))+'.synctex.gz');let sync:SyncIndex|undefined;
      if(status!=='PARTIAL'){try{const compressed=await readManaged(syncFile,SYNC_MAX);sync=parseSync(await decompressSync(compressed),source,files);const encoded=Buffer.from(JSON.stringify(sync));if(encoded.length>SYNC_MAX)throw Error('SYNC_LIMIT');await writeFile(path.join(run,'sync-index.json'),encoded,{flag:'wx'});art.syncSha256=sha(encoded);}catch{sync=undefined;this.append('\nSyncTeX位置情報を取得できませんでした。PDF表示は可能です。');}}
      if(this.cancelled){this.finish('CANCELLED');return;}
      if(a.allowReuse&&status!=='PARTIAL'&&sync){
        try{
          const helper=this.cacheHelper(),runName=path.basename(path.dirname(source));
          const inventory=await helper.audit(runName);verifyInputs(inventory,a.inputs,true);
          await verifyDependencies(source,a.texRoot,inventory,main);
          const pdf=inventory.find(r=>r.rel==='arcanatex-result/'+name);
          if(pdf?.sha256!==art.sha256)throw Error('CACHE_PDF_CHANGED');
          this.pendingCache={run:runName,key:a.key,rows:inventory,inputs:new Map(a.inputs),diagnostics:[...this.view.diagnostics]};
          this.append('Cache: verified receipt pending PDF.js validation.\n');
        }catch(e){this.append('Cache: not eligible for reuse — '+(e instanceof Error?e.message:'CACHE_REFUSED')+'\n');}
      }
     if(a.warm&&a.staged){try{await this.cacheHelper().clean(path.basename(run),a.staged);a.stagingRemoved=true;}catch{this.append('Cache: unused staging cleanup refused; retained.\n');}}
      // Capture only a completed run, not a failed or abandoned run. Its
      // source is managed separately and must be absent for envelope removal.
      if(status!=='PARTIAL'&&!this.cancelled){try{const envelope=await this.cacheHelper().auditRun(path.basename(run));if(envelope[0].id!==a.runId||envelope.find(r=>r.rel==='published.pdf')?.sha256!==art.sha256)throw Error('CACHE_RUN_CHANGED');a.envelope=envelope;}catch{this.append('Cache: run cleanup receipt unavailable; retained.\n');}}
      if(this.cancelled){this.finish('CANCELLED');return;}
      if(a.warm&&a.changes===0&&engineRuns===0){const old=a.prior?.rows.find(r=>r.rel==='arcanatex-result/'+name);this.append(old?.sha256===art.sha256?'Cache: unchanged inputs; latexmk did not rerun TeX. Existing PDF bytes revalidated and published for this request.\n':'Cache: unchanged inputs; latexmk updated PDF without rerunning TeX.\n');}
      this.append('PDF/cache publication ms: '+Math.round(performance.now()-publishStart)+'\n');
      this.candidate={artifact:art,filename,run,sync,generated:a.warm?undefined:generated,syncFile};this.view.candidate=art;this.view.stage='PDF検証待ち';
      this.pdfTimer=setTimeout(()=>{if(this.candidate?.artifact.id===art.id){this.candidate=null;this.view.candidate=null;this.finish('FAILED','PDF検証応答なし');}},120000);
    }catch(e){this.append('\n'+(e instanceof Error?e.message:'PDF_INVALID'));this.finish(this.cancelled?'CANCELLED':'FAILED');}
 }
 async pdf(projectId:unknown,id:unknown){this.assertProject(projectId);if(!this.projectLease?.held||!uuid(id))return null;const found=[this.candidate,this.good,this.partial].find(p=>p?.artifact.id===id);if(!found)return null;try{const data=await readManaged(found.filename,MAX_PDF);if(data.length!==found.artifact.bytes||sha(data)!==found.artifact.sha256)return null;return new Uint8Array(data);}catch{return null;}}
 async validate(projectId:unknown,id:unknown,pages:unknown,valid:unknown){this.assertProject(projectId);if(!this.locked||this.view.stage!=='PDF検証待ち'||this.candidate?.artifact.id!==id||typeof valid!=='boolean')throw Error('INVALID_PDF_RECEIPT');
  const c=this.candidate!;this.candidate=null;this.view.candidate=null;
  if(!this.projectLease?.held||this.cancelled||!valid||typeof pages!=='number'||!Number.isSafeInteger(pages)||pages<1||pages>100000){this.finish(this.cancelled?'CANCELLED':'FAILED','PDF.js検証失敗');return this.status(projectId);}
  c.artifact={...c.artifact,pages};const status=classifyBuild(this.view.exitCode,this.view.diagnostics,true,false);
  if(status==='PARTIAL'){this.partial=c;this.view.partial=c.artifact;}
   else {try{await writeManagedJson(this.workspace,this.key+'.json',c.artifact);this.good=c;this.view.lastGood=c.artifact;this.activeCache=this.pendingCache;await this.rememberSuccess(c);}catch{this.append('\n正常版の記録に失敗。前の正常版を保持。');this.finish('FAILED');return this.status(projectId);}}
  this.finish(status);return this.status(projectId);
 }
}
