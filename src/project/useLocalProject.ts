import { useEffect,useRef,useState } from 'react';
import { projectError,type ProjectEntry,type ProjectInfo,type TextDocument } from './api';

export type LocalProjectState={info:ProjectInfo;entries:Record<string,ProjectEntry>;children:Record<string,ProjectEntry[]>;documents:Record<string,TextDocument>;fileStatus:Record<string,string>;folderStatus:Record<string,string>;dirty:Record<string,boolean>;recovered:Record<string,string>;external:Record<string,'changed'|'unavailable'>};
const mapEntries=(entries:ProjectEntry[])=>Object.fromEntries(entries.map(e=>[e.id,e]));
export function useLocalProject(){
  const [state,setState]=useState<LocalProjectState|null>(null);
  const ref=useRef<LocalProjectState|null>(null);
  const [busy,setBusy]=useState(false), [notice,setNotice]=useState('');
  const pending=useRef(new Set<string>()), busyRef=useRef(false);
  const fileOps=useRef(new Map<string,symbol>());
  const readQueue=useRef<Promise<void>>(Promise.resolve());
  const drafts=useRef(new Map<string,{text:string;dirty:boolean}>());
  const recoveryHashes=useRef(new Map<string,string>());
  const recoverySnapshots=useRef(new Map<string,{text:string;base:string}>());
  const recoveryPending=useRef(new Set<string>());
  const revisions=useRef(new Map<string,number>());
  // Native save can detect identity/metadata changes that a hash-only poll cannot.
  const saveConflicts=useRef(new Set<string>());
  function commit(next:LocalProjectState|null){ref.current=next;setState(next);}
  function update(projectId:string,change:(s:LocalProjectState)=>LocalProjectState){const current=ref.current;if(current?.info.id===projectId)commit(change(current));}
  async function choose():Promise<boolean>{
    if(busyRef.current)return false;
    if(!window.arcanaProject){setNotice('ローカル読み込みAPIを利用できません。');return false;}
    busyRef.current=true;setBusy(true);setNotice('');
    try{
      const r=await window.arcanaProject.selectProject();
      if(r.status==='cancelled')return false;
      if(r.status==='error'){setNotice(projectError(r.code));return false;}
      const info=r.value;
      pending.current.clear();fileOps.current.clear();drafts.current.clear();recoveryHashes.current.clear();recoverySnapshots.current.clear();recoveryPending.current.clear();revisions.current.clear();saveConflicts.current.clear();commit({info,entries:mapEntries([info.root,...info.entries]),children:{[info.root.id]:info.entries},documents:{},fileStatus:{},folderStatus:{},dirty:{},recovered:{},external:{}});
      return true;
    }catch{setNotice('プロジェクトを開けませんでした。');return false;}finally{busyRef.current=false;setBusy(false);}
  }
  async function restore(){
    if(busyRef.current||!window.arcanaSession)return null;
    busyRef.current=true;setBusy(true);
    try{const r=await window.arcanaSession.restore();if(!r)return null;
      const info=r.info;commit({info,entries:mapEntries([info.root,...info.entries,...Object.values(r.children).flat()]),children:{[info.root.id]:info.entries,...r.children},documents:{},fileStatus:{},folderStatus:{},dirty:{},recovered:{},external:{}});return r;
    }catch{setNotice('前回のセッションを復元できませんでした。');return null;}finally{busyRef.current=false;setBusy(false);}
  }
  async function close():Promise<boolean>{
    if(busyRef.current)return false;
    const current=ref.current;if(!current)return true;
    if(!window.arcanaProject)return false;
    busyRef.current=true;setBusy(true);
    try{const r=await window.arcanaProject.closeProject(current.info.id);if(r.status!=='ok'){setNotice(r.status==='error'?projectError(r.code):'操作を中止しました。');return false;}
      pending.current.clear();fileOps.current.clear();drafts.current.clear();recoveryHashes.current.clear();recoverySnapshots.current.clear();recoveryPending.current.clear();revisions.current.clear();saveConflicts.current.clear();commit(null);setNotice('');return true;
    }catch{setNotice('プロジェクトを閉じられませんでした。');return false;}finally{busyRef.current=false;setBusy(false);}
  }
  async function expand(id:string){
    const current=ref.current;if(!current||!window.arcanaProject||current.entries[id]?.kind!=='directory'||current.children[id]||busyRef.current)return;
    const pid=current.info.id,key=pid+':'+id;if(pending.current.has(key))return;pending.current.add(key);
    update(pid,s=>({...s,folderStatus:{...s.folderStatus,[id]:'読み込み中…'}}));
    try{const r=await window.arcanaProject.listDirectory(pid,id);
      if(r.status==='ok')update(pid,s=>({...s,entries:{...s.entries,...mapEntries(r.value)},children:{...s.children,[id]:r.value},folderStatus:{...s.folderStatus,[id]:''}}));
      else update(pid,s=>({...s,folderStatus:{...s.folderStatus,[id]:r.status==='error'?projectError(r.code):'中止'}}));
    }catch{update(pid,s=>({...s,folderStatus:{...s.folderStatus,[id]:'読み込みに失敗しました。'}}));}finally{pending.current.delete(key);}
  }
  // Merge only directory listings returned by the opaque-ID API.
  function sidebarDirectory(pid:string,id:string,entries:ProjectEntry[]){
    update(pid,s=>{const next={...s.entries,...mapEntries(entries)},current=new Set(entries.map(e=>e.id));
      for(const old of s.children[id]??[])if(old.kind==='binary'&&!current.has(old.id))delete next[old.id];
      return {...s,info:id===s.info.root.id?{...s.info,entries}:s.info,entries:next,children:{...s.children,[id]:entries}};});
  }
  // Resolve only a compiler-reported relative path through the existing
  // opaque-ID directory API; never pass a filesystem path across IPC.
  async function resolveDiagnostic(relative:string){
    const start=ref.current;if(!start||busyRef.current||typeof relative!=='string'||relative.length>1024)return null;
    const parts=relative.split('/');if(parts.length>32||parts.some(n=>!n||n==='.'||n==='..'||/[\\:\x00-\x1f]/.test(n)))return null;
    const pid=start.info.id;let folder=start.info.root.id;
    for(let i=0;i<parts.length;i++){
      if(ref.current?.info.id!==pid)return null;
      await expand(folder);const current=ref.current;if(current?.info.id!==pid)return null;
      const entry=current.children[folder]?.find(e=>e.name===parts[i]);if(!entry)return null;
      if(i===parts.length-1){if(entry.kind!=='text'||entry.relative!==relative)return null;await load(entry.id);const last=ref.current;if(last?.info.id!==pid||!last.documents[entry.id])return null;return {id:entry.id,paged:!!last.documents[entry.id].page};}
      if(entry.kind!=='directory')return null;folder=entry.id;
    }return null;
  }
  async function load(id:string,index?:number){
    const current=ref.current,api=window.arcanaProject;
    if(!current||!api||current.entries[id]?.kind!=='text'||busyRef.current)return;
    if(index===undefined&&current.documents[id])return;
    if(index!==undefined&&!current.documents[id]?.page)return;
    const pid=current.info.id,key=pid+':'+id;
    if(fileOps.current.has(key))return;
    const token=Symbol();fileOps.current.set(key,token);
    const alive=()=>fileOps.current.get(key)===token;
    update(pid,s=>({...s,fileStatus:{...s.fileStatus,[id]:'\u8aad\u307f\u8fbc\u307f\u4e2d…'}}));
    try{
      // Serialize body reads without losing rapid ordinary tab-open actions.
      const task=index===undefined?readQueue.current.then(async()=>{
        if(!alive())return null;const result=await api.readTextFile(pid,id);
        if(result.status==='ok'&&result.value.editable){
          const rec=await api.readRecovery(pid,id);
          if(!alive())return null;
          if(rec.status!=='ok'){await api.releaseFile(pid,id);return {status:'error',code:rec.status==='error'?rec.code:'SAVE_UNCERTAIN'} as const;}
          if(rec.value.reconciled==='uncertain'||rec.value.reconciled==='conflict'){await api.releaseFile(pid,id);setNotice('保存中断記録の照合に失敗しました。原本・復旧・バックアップを保持します。');return {status:'error',code:'SAVE_UNCERTAIN'} as const;}
          if(rec.value.reconciled==='aborted')setNotice('中断した保存を検出：原本の保存前状態を確認しました。');
          if(rec.value.reconciled==='committed')setNotice('中断した保存を検出：原本の保存後状態とバックアップを確認しました。');
          if(rec.value.exists&&rec.value.sha256!==result.value.sha256){
            const sameBase=rec.value.baseSha256===result.value.sha256;
            // Do not silently rebase a pre-crash draft onto a changed disk
            // version. Until a conflict comparison UI exists, keep both copies.
            if(!sameBase){await api.releaseFile(pid,id);setNotice('FILE_CHANGED: 原本と復旧記録の基準が異なります。両方を保持し、編集を中止しました。');return {status:'error',code:'FILE_CHANGED'} as const;}
            if(!window.confirm('未保存の復旧記録があります。\n復旧文を編集タブに読み込みますか？（原本は変更されません。キャンセル時は記録を保持して開きません。）')){await api.releaseFile(pid,id);return {status:'cancelled'} as const;}
            const text=rec.value.text.replace(/\r\n/g,'\n');drafts.current.set(id,{text,dirty:true});recoveryHashes.current.set(id,rec.value.sha256);
            recoverySnapshots.current.set(id,{text,base:rec.value.baseSha256});
            update(pid,s=>({...s,recovered:{...s.recovered,[id]:text},dirty:{...s.dirty,[id]:true}}));
          }else if(rec.value.exists)recoveryHashes.current.set(id,rec.value.sha256);
        }
        return result;
      }):api.readPage(pid,id,index);
      if(index===undefined)readQueue.current=task.then(()=>{},()=>{});
      const r=await task;
      if(!alive()||!r)return;
      if(r.status==='ok'&&r.value.projectId===pid&&r.value.fileId===id)
        update(pid,s=>({...s,documents:{...s.documents,[id]:r.value},fileStatus:{...s.fileStatus,[id]:''}}));
      else update(pid,s=>({...s,fileStatus:{...s.fileStatus,[id]:r.status==='error'?projectError(r.code):'\u8aad\u307f\u8fbc\u307f\u3092\u4e2d\u6b62\u3057\u307e\u3057\u305f\u3002'}}));
    }catch{if(alive())update(pid,s=>({...s,fileStatus:{...s.fileStatus,[id]:projectError('READ_REFUSED')}}));}
    finally{if(alive())fileOps.current.delete(key);}
  }
  function release(id:string){
    const current=ref.current;if(!current)return;
    const pid=current.info.id;fileOps.current.delete(pid+':'+id);
    drafts.current.delete(id);recoveryHashes.current.delete(id);recoverySnapshots.current.delete(id);revisions.current.delete(id);saveConflicts.current.delete(id);
    update(pid,s=>{const documents={...s.documents},fileStatus={...s.fileStatus},dirty={...s.dirty},recovered={...s.recovered};delete documents[id];delete fileStatus[id];delete dirty[id];delete recovered[id];const external={...s.external};delete external[id];return {...s,documents,fileStatus,dirty,recovered,external};});
    if(current.entries[id]?.kind==='text')void window.arcanaProject?.releaseFile(pid,id).catch(()=>{});
  }
  // One bounded, hash-only check per tick, serialized with editor operations.
  // Never reload or rebase buffers automatically, even if they are clean.
  useEffect(()=>{let alive=true,checking=false,cursor=0;const timer=window.setInterval(()=>{
    const current=ref.current,api=window.arcanaProject;
    if(!alive||checking||busyRef.current||!current||!api||document.hidden)return;
    const files=Object.keys(current.documents);if(!files.length)return;
    const id=files[cursor++%files.length],pid=current.info.id,baseline=current.documents[id].sha256;
    checking=true;const task=readQueue.current.then(async()=>{
      if(!alive||busyRef.current||ref.current?.info.id!==pid||ref.current.documents[id]?.sha256!==baseline)return;
      const r=await api.checkText(pid,id);
      if(!alive||r.status!=='ok')return;
      update(pid,s=>{if(s.documents[id]?.sha256!==baseline||saveConflicts.current.has(id))return s;const external={...s.external};if(r.value==='unchanged')delete external[id];else external[id]=r.value;
        return external[id]===s.external[id]?s:{...s,external};});
    }).catch(()=>{}).finally(()=>{checking=false;});readQueue.current=task;
  },2000);return()=>{alive=false;window.clearInterval(timer);};},[]);
  function markDirty(pid:string,id:string,dirty:boolean){if(ref.current?.info.id!==pid||!ref.current.documents[id]?.editable)return;revisions.current.set(id,(revisions.current.get(id)??0)+1);if(Boolean(ref.current.dirty[id])!==dirty)update(pid,s=>({...s,dirty:{...s.dirty,[id]:dirty}}));}
  function draft(pid:string,id:string,text:string,_dirty:boolean){
    const current=ref.current;if(current?.info.id!==pid||!current.documents[id]?.editable)return false;
    // The authoritative baseline is the latest confirmed disk receipt, not the
    // iframe's possibly older baseline during an asynchronous save.
    const dirty=text!==current.documents[id].text.replace(/\r\n/g,'\n');
    drafts.current.set(id,{text,dirty});markDirty(pid,id,dirty);
    update(pid,s=>{const recovered={...s.recovered};if(dirty)recovered[id]=text;else delete recovered[id];return {...s,recovered};});
    if(recoveryPending.current.has(id))return true;recoveryPending.current.add(id);
    const task=readQueue.current.then(async()=>{
      recoveryPending.current.delete(id);const s=ref.current,d=drafts.current.get(id),api=window.arcanaProject;
      if(!s||s.info.id!==pid||!d||!api||!s.documents[id]?.editable)return;
      if(!d.dirty&&!recoveryHashes.current.has(id))return;
      if(!await ensureRecovery(pid,id,s.documents[id].sha256,d.text))setNotice('復旧記録に失敗しました。編集内容は閉じず、保存を確認してください。');
    }).catch(()=>setNotice('復旧記録に失敗しました。'));
    readQueue.current=task;return true;
  }
  async function ensureRecovery(pid:string,id:string,base:string,text:string,verify=false){
    const api=window.arcanaProject,previous=recoverySnapshots.current.get(id);
    if(!api||ref.current?.info.id!==pid)return false;
    if(previous?.base===base&&previous.text===text&&recoveryHashes.current.has(id)){
      if(!verify)return true;
      const observed=await api.readRecovery(pid,id);
      // Do not rely on a stale receipt at the point of an explicit save/exit.
      // If another process has replaced the record, preserve both the
      // current editor and that record instead of silently clearing it.
      return observed.status==='ok'&&observed.value.exists&&observed.value.sha256===recoveryHashes.current.get(id)&&observed.value.baseSha256===base&&observed.value.text.replace(/\r\n/g,'\n')===text&&observed.value.reconciled!=='uncertain'&&observed.value.reconciled!=='conflict';
    }
    const r=await api.recordRecovery(pid,id,base,text);
    if(r.status!=='ok'||ref.current?.info.id!==pid)return false;
    recoveryHashes.current.set(id,r.value);recoverySnapshots.current.set(id,{base,text});return true;
  }
  async function saveAll():Promise<boolean>{
    const current=ref.current,api=window.arcanaProject;if(!current?.info.writable||!api||busyRef.current)return false;
    busyRef.current=true;setBusy(true);setNotice('保存中…');
    try{
      const pid=current.info.id;const task=readQueue.current.then(async()=>{
        let succeeded=0;const errors:string[]=[];
        for(const [id,snapshot] of [...drafts.current]){
          if(!snapshot.dirty)continue;const s=ref.current,doc=s?.documents[id];if(s?.info.id!==pid||!doc?.editable){errors.push(id);continue;}
          const revision=revisions.current.get(id);
          // Never start replacement before the exact buffer has a verified
          // durable recovery record. A failed recovery write is a failed save.
          if(!await ensureRecovery(pid,id,doc.sha256,snapshot.text,true)){errors.push((s.entries[id]?.name??id)+': 復旧記録失敗');continue;}
          const result=await api.saveText(pid,id,doc.sha256,snapshot.text);
          if(result.status!=='ok'){
            if(result.status==='error'&&result.code==='FILE_CHANGED'){
              saveConflicts.current.add(id);
              update(pid,old=>old.documents[id]?.sha256===doc.sha256?{...old,external:{...old.external,[id]:'changed'}}:old);
            }
            errors.push((s.entries[id]?.name??id)+': '+(result.status==='error'?result.code:'CANCELLED'));continue;
          }
          saveConflicts.current.delete(id);
          succeeded++;const latest=drafts.current.get(id),stillDirty=revisions.current.get(id)!==revision||latest!==snapshot&&latest?.text!==snapshot.text;
          if(!stillDirty)drafts.current.set(id,{text:snapshot.text,dirty:false});
          update(pid,old=>{const recovered={...old.recovered},external={...old.external};delete external[id];if(!stillDirty)delete recovered[id];return {...old,recovered,external,documents:{...old.documents,[id]:result.value.document},dirty:{...old.dirty,[id]:Boolean(stillDirty)}};});
          if(!result.value.pruned)errors.push((s.entries[id]?.name??id)+': 保存済み・履歴整理未完了');
          const rec=recoveryHashes.current.get(id);if(!stillDirty&&rec===result.value.sha256){const cleared=await api.clearRecovery(pid,id,rec);if(cleared.status==='ok'){recoveryHashes.current.delete(id);recoverySnapshots.current.delete(id);}else errors.push((s.entries[id]?.name??id)+': 復旧記録整理未完了');}
        }
        setNotice(errors.length?'保存 '+succeeded+' 件 / 要確認: '+errors.join('、'):'保存完了: '+succeeded+' 件');return !errors.length;
      });readQueue.current=task.then(()=>{},()=>{});return await task;
    }catch{setNotice('保存結果を確認できません。元の編集タブを維持してください。');return false;}finally{busyRef.current=false;setBusy(false);}
  }
  function hasDirty(id?:string){const s=ref.current;return id?Boolean(s?.dirty[id]):Object.values(s?.dirty??{}).some(Boolean);}
  function dirtyCount(id?:string){return id?Number(hasDirty(id)):Object.values(ref.current?.dirty??{}).filter(Boolean).length;}
  function dirtyIds(){return Object.entries(ref.current?.dirty??{}).filter(([,dirty])=>dirty).map(([id])=>id);}
  async function preserveDirty(id?:string){
    const current=ref.current;if(!current)return true;
    try{
      for(const [file,dirty] of Object.entries(current.dirty)){
        if(!dirty||(id&&id!==file))continue;
        const draft=drafts.current.get(file),doc=current.documents[file];
        if(!draft?.dirty||!doc?.editable||!await ensureRecovery(current.info.id,file,doc.sha256,draft.text,true)){
          setNotice('復旧記録を確認できないため終了・破棄を中止しました。');return false;
        }
      }
      return true;
    }catch{setNotice('復旧記録の確認に失敗しました。');return false;}
  }
  async function settle(){let tail:Promise<void>;do{tail=readQueue.current;await tail;}while(tail!==readQueue.current);return !busyRef.current;}
  return {state,busy,notice,choose,restore,close,expand,sidebarDirectory,snapshot:()=>ref.current,resolveDiagnostic,read:(id:string)=>load(id),readPage:(id:string,index:number)=>load(id,index),release,markDirty,draft,saveAll,hasDirty,dirtyCount,dirtyIds,preserveDirty,settle,setNotice};
}
