import {fork,type ChildProcess} from 'node:child_process';
import path from 'node:path';
import type {SidebarJob,SidebarResult} from './sidebarTypes';
const bad=(error:string):SidebarResult=>({ok:false,error});
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
export function validJob(v:unknown):v is SidebarJob {
  if(!v||typeof v!=='object')return false;const j=v as SidebarJob;
  if(!Array.isArray(j.files)||j.files.length>2000)return false;
  let chars=0;for(const f of j.files){if(!f||!uuid(f.id)||typeof f.relative!=='string'||f.relative.length>1024||typeof f.text!=='string'||f.text.length>=16*1048576)return false;chars+=f.text.length;if(chars>16*1048576)return false;}
  if(j.kind==='analyze')return typeof j.main==='string'&&j.main.length<=1024&&(j.telemetryMain===undefined||typeof j.telemetryMain==='string'&&j.telemetryMain.length<=1024);
  if(j.kind!=='search')return false;const o=j.options;
  return !!o&&typeof o.query==='string'&&o.query.length<=256&&typeof o.regex==='boolean'&&typeof o.caseSensitive==='boolean'&&typeof o.wholeWord==='boolean'&&typeof o.extension==='string'&&o.extension.length<=16&&(o.active===undefined||uuid(o.active))&&(o.replacement===undefined||typeof o.replacement==='string'&&o.replacement.length<=1024);
}
export class SidebarCompute {
  private current:{id:string;worker:ChildProcess;finish:(v:SidebarResult)=>void}|null=null;
  run(id:unknown,job:unknown):Promise<SidebarResult>{
    if(!uuid(id)||!validJob(job))return Promise.resolve(bad('解析上限または入力形式を確認してください。'));
    if(this.current)return Promise.resolve(bad('別の解析が実行中です。'));
    return new Promise(resolve=>{
      const env={...process.env};for(const key of Object.keys(env))if(/^(NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE)$/i.test(key))delete env[key];
      if(process.versions.electron)env.ELECTRON_RUN_AS_NODE='1';
      const worker=fork(path.join(__dirname,'sidebarWorker.js'),[],{env,execArgv:['--max-old-space-size=128'],serialization:'advanced',windowsHide:true,silent:true});
      worker.stdout?.resume();worker.stderr?.resume();
      let done=false;const finish=(v:SidebarResult)=>{if(done)return;done=true;clearTimeout(timer);this.current=null;worker.kill();resolve(v);};
      const timer=setTimeout(()=>finish(bad('解析時間上限に達しました。検索条件を絞ってください。')),6000);
      this.current={id:id as string,worker,finish};worker.once('message',finish);worker.once('error',()=>finish(bad('解析処理に失敗しました。')));worker.once('exit',()=>finish(bad('解析処理を中止しました。')));
      worker.send(job,error=>{if(error)finish(bad('解析処理を開始できませんでした。'));});
    });
  }
  cancel(id:unknown){const current=this.current;if(current&&current.id===id){current.finish(bad('キャンセルしました。'));return true;}return false;}
  dispose(){this.current?.finish(bad('終了しました。'));}
}

