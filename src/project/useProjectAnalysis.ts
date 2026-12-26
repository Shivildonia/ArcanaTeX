import {useEffect,useMemo,useRef,useState} from 'react';
import type {LocalProjectState} from './useLocalProject';
import type {ProjectEntry} from './api';
import type {DocumentTelemetry,SidebarAnalysis,SidebarJob,SidebarSource,SidebarResult} from '../../electron/sidebarTypes';

const CAP=16*1048576, FILES=2000;
const delay=(ms=0)=>new Promise<void>(resolve=>window.setTimeout(resolve,ms));
const normalize=(text:string)=>text.replace(/\r\n?/g,'\n');
const EMPTY:SidebarSource[]=[];
const ENTRIES:ProjectEntry[]=[];
export type TelemetryView={status:'unknown'|'updating'|'complete'|'partial'|'error';document:DocumentTelemetry|null;reason?:string};
type Inventory={pid:string;files:SidebarSource[];entries:ProjectEntry[];missed:number;status:string;progress:boolean;failed:boolean};
type Worker={pid:string;id:string;kind:'analyze'|'search'};
export function deriveSources(files:SidebarSource[],state:LocalProjectState){
  const map=new Map(files.map(f=>[f.id,f]));
  for(const [id,doc] of Object.entries(state.documents)){if(doc.page||!state.entries[id])continue;map.set(id,{id,relative:state.entries[id].relative,text:normalize(state.recovered[id]??doc.text)});}
  let n=0,missed=0;const sources:SidebarSource[]=[];
  for(const f of map.values()){if(f.text.length>=CAP||sources.length>=FILES||n+f.text.length>CAP){missed++;continue;}n+=f.text.length;sources.push(f);}
  return {sources,missed};
}

// One project-wide inventory and one bounded compute worker, independent of
// whether the sidebar is mounted. No new filesystem or IPC capability.
export function useProjectAnalysis(state:LocalProjectState|null,buildMain:string,directory:(pid:string,id:string,entries:ProjectEntry[])=>void,paused:boolean){
  const pid=state?.info.id??'';
  const current=useRef(state),merge=useRef(directory),pauseRef=useRef(paused);current.current=state;merge.current=directory;pauseRef.current=paused;
  const [inventory,setInventory]=useState<Inventory|null>(null),[scan,setScan]=useState(0);
  const [rootChoice,setRootChoice]=useState({pid:'',root:''});const root=rootChoice.pid===pid?rootChoice.root:'';
  const [searchEpoch,advanceSearch]=useState(0),reservation=useRef<{pid:string;id:string}|null>(null);
  const job=useRef<Worker|null>(null);
  const cancellation=useRef<Promise<void>>(Promise.resolve());
  const [receipt,setReceipt]=useState<{pid:string;input:object;analysis:SidebarAnalysis|null;error:string}|null>(null);
  const live=inventory?.pid===pid?inventory:null;
  const files=live?.files??EMPTY,progress=!!pid&&(!live||live.progress);
  const documents=state?.documents,recovered=state?.recovered,entries=state?.entries;
  // A confirmed save updates the disk cache; drafts only overlay it.
  useEffect(()=>{if(!pid||!documents)return;setInventory(old=>{if(old?.pid!==pid)return old;let changed=false;const next=old.files.map(f=>{const d=documents[f.id];if(!d||d.page)return f;const text=normalize(d.text);if(text===f.text)return f;changed=true;return {...f,text};});return changed?{...old,files:next}:old;});},[pid,documents,files]);
  const overlay=useMemo(()=>state?deriveSources(files,state):{sources:EMPTY,missed:0},[pid,files,documents,recovered,entries]);
  const input=useMemo(()=>({files:overlay.sources,root,buildMain,missed:overlay.missed+(live?.missed??0),external:!!state&&Object.keys(state.external).length>0}),[overlay,root,buildMain,live?.missed,state?.external]);
  const cancel=(owner:Worker|null)=>{if(!owner||job.current!==owner)return cancellation.current;job.current=null;const request=window.arcanaProject?.sidebarCancel(owner.id);cancellation.current=Promise.all([cancellation.current,Promise.resolve(request).catch(()=>false)]).then(()=>{});return cancellation.current;};
  useEffect(()=>{if(!pid)return;let dead=false;const api=window.arcanaProject;
    const valid=()=>!dead&&current.current?.info.id===pid;
    const ready=async()=>{while(valid()&&pauseRef.current)await delay(60);return valid();};
    setInventory({pid,files:[],entries:[],missed:0,status:'プロジェクト解析中…',progress:true,failed:false});
    void(async()=>{
      if(!api)throw Error('API unavailable');
      let initial=current.current!.info.entries;
      if(scan>0){if(!await ready())return;const rootId=current.current!.info.root.id;let result=await api.listDirectory(pid,rootId);
        if(result.status==='error'&&result.code==='BUSY'){await delay(100);if(!await ready())return;result=await api.listDirectory(pid,rootId);}
        if(!valid())return;if(result.status!=='ok')throw Error('Root inventory refresh refused');initial=result.value;merge.current(pid,rootId,initial);}
      const queue=[...initial],found:ProjectEntry[]=[],texts:SidebarSource[]=[];let missed=0,chars=0,seen=0;
      await delay(100);
      while(queue.length&&seen<10000&&await ready()){
        const e=queue.shift()!;seen++;
        if(e.kind==='directory'){
          if(/^(?:\.git|\.svn|\.hg|node_modules)$/i.test(e.name))continue;
          let r=await api.listDirectory(pid,e.id);if(r.status==='error'&&r.code==='BUSY'){await delay(100);if(!await ready())break;r=await api.listDirectory(pid,e.id);}
          if(!valid())break;if(r.status==='ok'){merge.current(pid,e.id,r.value);queue.push(...r.value);}else missed++;continue;
        }
        if(e.kind==='blocked'){missed++;continue;}found.push(e);
        if(e.kind!=='text')continue;
        if(e.bytes>=CAP||texts.length>=FILES||chars+e.bytes>CAP){missed++;continue;}
        let r=await api.sidebarText(pid,e.id);if(r.status==='error'&&r.code==='BUSY'){await delay(100);if(!await ready())break;r=await api.sidebarText(pid,e.id);}
        if(!valid())break;
        if(r.status==='ok'&&chars+r.value.length<=CAP){chars+=r.value.length;texts.push({id:e.id,relative:e.relative,text:r.value});}else missed++;
        if(seen%12===0){setInventory(old=>old?.pid===pid?{...old,status:'解析中: '+seen+' 件'}:old);await delay();}
      }
      if(valid()){missed+=queue.length;setInventory({pid,files:texts,entries:found,missed,status:'テキスト '+texts.length+' 件 / ファイル '+found.length+' 件'+(missed?'（未取得 '+missed+' 件、上限・非対応・アクセス拒否等）':''),progress:false,failed:false});}
    })().catch(()=>{if(valid())setInventory({pid,files:[],entries:[],missed:1,status:'解析用の取得に失敗しました。再取得してください。',progress:false,failed:true});});
    return()=>{dead=true;};
  },[pid,scan]);
  useEffect(()=>()=>{const active=job.current;if(active?.pid===pid)void cancel(active);if(reservation.current?.pid===pid)reservation.current=null;},[pid]);
  // Search owns the worker from the user's request through completion,
  // including editor snapshot acquisition. Analysis never cancels a search.
  function beginSearch(){const token={pid,id:crypto.randomUUID()};reservation.current=token;advanceSearch(n=>n+1);if(job.current)void cancel(job.current);return token;}
  function endSearch(token:{pid:string;id:string}|null){if(!token||reservation.current!==token)return;reservation.current=null;advanceSearch(n=>n+1);if(job.current?.kind==='search'&&job.current.pid===token.pid)void cancel(job.current);}
  async function search(j:Extract<SidebarJob,{kind:'search'}>,token:{pid:string;id:string}):Promise<SidebarResult|null>{
    if(reservation.current!==token||current.current?.info.id!==pid)return null;
    const api=window.arcanaProject;if(!api)return null;
    const old=job.current;if(old)await cancel(old);await cancellation.current;
    if(reservation.current!==token||current.current?.info.id!==pid)return null;
    const owner:Worker={pid,id:crypto.randomUUID(),kind:'search'};job.current=owner;
    try{const r=await api.sidebarCompute(pid,owner.id,j);return job.current===owner&&reservation.current===token&&current.current?.info.id===pid?r:null;}
    finally{if(job.current===owner)job.current=null;}
  }
  useEffect(()=>{if(!pid||progress||live?.failed||paused||reservation.current?.pid===pid||receipt?.pid===pid&&receipt.input===input&&receipt.analysis)return;let alive=true,owner:Worker|null=null;
    const timer=window.setTimeout(()=>{void(async()=>{
      const api=window.arcanaProject;if(!api||!alive||reservation.current?.pid===pid||current.current?.info.id!==pid)return;
      if(job.current)await cancel(job.current);await cancellation.current;if(!alive||reservation.current?.pid===pid||current.current?.info.id!==pid)return;
      owner={pid,id:crypto.randomUUID(),kind:'analyze'};job.current=owner;
      try{const r=await api.sidebarCompute(pid,owner.id,{kind:'analyze',files:input.files,main:input.root||input.buildMain,telemetryMain:input.buildMain});
        if(alive&&job.current===owner&&current.current?.info.id===pid){if(r?.ok)setReceipt({pid,input,analysis:r.value as SidebarAnalysis,error:''});else setReceipt({pid,input,analysis:null,error:r&&!r.ok?r.error:'解析に失敗しました。'});}
      }catch{if(alive&&job.current===owner)setReceipt({pid,input,analysis:null,error:'解析に失敗しました。'});}
      finally{if(job.current===owner)job.current=null;}
    })();},250);
    return()=>{alive=false;window.clearTimeout(timer);if(owner)void cancel(owner);};
  },[pid,input,progress,live?.failed,paused,searchEpoch]);
  const scoped=receipt?.pid===pid?receipt:null,analysis=scoped?.analysis??null;
  const pending=progress||scoped?.input!==input;
  let telemetry:TelemetryView={status:'unknown',document:null};
  if(pid){if(live?.failed)telemetry={status:'error',document:null,reason:live.status};
    else if(pending)telemetry={status:'updating',document:analysis?.telemetry??null};
    else if(scoped?.error)telemetry={status:'error',document:null,reason:scoped.error};
    else if(analysis){const doc=analysis.telemetry,uncertain=[...doc.uncertain,...(input.missed?['unread-source']:[]),...(input.external?['external-change']:[])];telemetry={status:!doc.counts?'unknown':uncertain.length?'partial':'complete',document:{...doc,uncertain}};}}
  return {files,sources:overlay.sources,inventory:live?.entries??ENTRIES,progress,status:live?.status??'',analysis,analysisNote:scoped?.error??'',root,setRoot:(value:string)=>setRootChoice({pid,root:value}),refresh:()=>setScan(n=>n+1),telemetry,beginSearch,endSearch,search};
}
export type ProjectAnalysis=ReturnType<typeof useProjectAnalysis>;
