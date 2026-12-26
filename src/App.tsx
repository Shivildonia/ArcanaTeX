import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityRail, Toolbar } from './ui/Toolbar';
import { Explorer } from './ui/Explorer';
import { SourceEditor, type FlushResult } from './ui/SourceEditor';
import { Preview } from './ui/Preview';
import {DocumentTelemetry} from './ui/DocumentTelemetry';
import { Diagnostics } from './ui/Diagnostics';
import { SplitHandle } from './ui/SplitHandle';
import { Icon } from './ui/Icon';
import { clamp, DEFAULT_LAYOUT } from './ui/types';
import type { Layout, NavSection } from './ui/types';
import { SAMPLE_FILES } from './ui/sample';
import { useLocalProject } from './project/useLocalProject';
import {useProjectAnalysis} from './project/useProjectAnalysis';
import { LocalExplorer } from './project/LocalExplorer';
import type {BuildView,BuildRequest,PdfJump,PdfSource} from '../electron/buildTypes';
import type {PdfPosition,ViewPosition} from '../electron/sessionTypes';
import { BuildDialog } from './ui/BuildDialog';
import { INITIAL_PDF } from './ui/PdfPanel';
import { CloseConfirmation,type CloseChoice } from './ui/CloseConfirmation';
const STORAGE_KEY = 'arcanatex.phase1.layout.v1';
function readLayout(): Layout {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_LAYOUT };
    const obj = raw as Record<string, unknown>;
    const parsed = { ...DEFAULT_LAYOUT };
    for (const key of ['explorer','editor','preview','pdf','telemetry','diagnostics'] as const) if (typeof obj[key] === 'boolean') parsed[key] = obj[key];
    for (const [key,min,max] of [['explorerWidth',175,410],['rightShare',0.28,0.72],['pdfShare',0.32,0.78],['logHeight',76,300]] as const) if (typeof obj[key]==='number' && Number.isFinite(obj[key])) parsed[key]=clamp(obj[key],min,max);
    if (!parsed.editor && !parsed.preview) parsed.editor = true;
    return parsed;
  } catch { return { ...DEFAULT_LAYOUT }; }
}
type BooleanLayoutKey = 'explorer' | 'editor' | 'preview' | 'pdf' | 'telemetry' | 'diagnostics';
type NativeClose={id:string;aborted:boolean;running:boolean};
export default function App() {
  const [layout,setLayout]=useState<Layout>(readLayout);
  const [nav,setNav]=useState<NavSection>('files');
  const [compiler,setCompiler]=useState('pLaTeX + pbibtex + dvipdfmx');
  const [tabs,setTabs]=useState(['main.tex','ch2.tex','ch3.tex']);
  const [active,setActive]=useState('ch2.tex');
  const [line,setLine]=useState(1);
  const [column,setColumn]=useState(1);
  const [target,setTarget]=useState<{file:string;line:number;id:number;column?:number;endLine?:number;endColumn?:number}|null>(null);
  const [sidebarEdit,setSidebarEdit]=useState<import('../electron/sidebarTypes').SidebarEdit|null>(null);
  const local=useLocalProject(); const project=local.state;
  const [pdfJump,setPdfJump]=useState<PdfJump|null>(null);
  const [build,setBuild]=useState<BuildView|null>(null);
  const [buildPreparing,setBuildPreparing]=useState(false);
  const [escape,setEscape]=useState<'restricted'|'strict'>('restricted');
  const [pdfPosition,setPdfPosition]=useState<PdfPosition>(INITIAL_PDF);
  const [buildDialog,setBuildDialog]=useState(false);
  const [mainFile,setMainFile]=useState('');
  const [telemetryTarget,setTelemetryTarget]=useState<{pid:string;file:string}|null>(null);
  const [stopOnError,setStopOnError]=useState(true),[forceBuild,setForceBuild]=useState(false),[draftBuild,setDraftBuild]=useState(false);
  const draftSupported=['pLaTeX + pbibtex + dvipdfmx','upLaTeX + upbibtex + dvipdfmx','プロジェクトの latexmkrc'].includes(compiler);
  const restoreStarted=useRef(false),views=useRef<Record<string,ViewPosition>>({});
  const [sessionReady,setSessionReady]=useState(false);
  const [restoreViews,setRestoreViews]=useState<Record<string,ViewPosition>>({});
  const scopedBuild=project&&build?.projectId===project.info.id?build:null;
  const editRevision=useRef(0),buildRevisions=useRef(new Map<string,number>());const [sourceRevision,setSourceRevision]=useState(0);
  const markProjectDirty:typeof local.markDirty=(pid,id,dirty)=>{if(dirty&&project?.info.id===pid&&project.documents[id]?.editable){editRevision.current++;setSourceRevision(editRevision.current);}local.markDirty(pid,id,dirty);};
  const buildRunning=buildPreparing||scopedBuild?.status==='BUILDING';
  useEffect(()=>{if(restoreStarted.current)return;restoreStarted.current=true;void local.restore().then(r=>{if(r){setTabs(r.tabs.map(t=>t.id));setActive(r.active);setCompiler(r.compiler);setEscape(r.escape);setPdfPosition(r.pdf);const v=Object.fromEntries(r.tabs.flatMap(t=>t.view?[[t.id,t.view]]:[]));views.current={...v};setRestoreViews(v);if(r.active)void local.read(r.active);for(const t of r.tabs)if(t.id!==r.active)void local.read(t.id);}setSessionReady(true);});},[]);
  const persistSession=()=>project&&sessionReady?window.arcanaSession?.save(project.info.id,{tabs:tabs.filter(id=>!!project.entries[id]).map(id=>({id,view:views.current[id]})),active,compiler,escape,pdf:pdfPosition}):undefined;
  const sessionPersistRef=useRef(persistSession);sessionPersistRef.current=persistSession;const viewSaveTimer=useRef<number|undefined>(undefined);
  useEffect(()=>()=>{if(viewSaveTimer.current!==undefined)window.clearTimeout(viewSaveTimer.current);},[]);
  useEffect(()=>{if(!project||!sessionReady)return;const timer=window.setTimeout(()=>void persistSession(),700);return()=>window.clearTimeout(timer);},[project?.info.id,tabs,active,line,column,compiler,escape,pdfPosition,sessionReady]);
  useEffect(()=>{if(!project){setBuild(null);return;}let alive=true;const update=()=>void window.arcanaBuild?.status(project.info.id).then(v=>{if(alive&&v)setBuild(v);}).catch(()=>{});update();const timer=buildRunning?window.setInterval(update,350):undefined;return()=>{alive=false;if(timer!==undefined)window.clearInterval(timer);};},[project?.info.id,buildRunning]);
  const flushRef=useRef<((lock?:boolean)=>Promise<FlushResult>)|null>(null);
  const [unlockEpoch,setUnlockEpoch]=useState(0);
  const unlockSerial=useRef(0);
  const unlockPending=useRef<number|null>(null);
  const [closeBusy,setCloseBusy]=useState(false);
  const saveInFlight=useRef(false);
  const closing=useRef(false),allowUnload=useRef(false);
  const nativeClose=useRef<NativeClose|null>(null);
  const analysis=useProjectAnalysis(project,project&&telemetryTarget?.pid===project.info.id?telemetryTarget.file:'',local.sidebarDirectory,local.busy||closeBusy||!!buildRunning);
  const [confirmation,setConfirmation]=useState<{count:number;scope:string;sampleOnly:boolean}|null>(null);
  const choiceRef=useRef<((choice:CloseChoice)=>void)|null>(null);
  const chooseClose=(choice:CloseChoice)=>{const resolve=choiceRef.current;if(!resolve)return;choiceRef.current=null;setConfirmation(null);resolve(choice);};
  function unlock(){unlockPending.current=++unlockSerial.current;setUnlockEpoch(unlockSerial.current);}
  function unlocked(epoch:number,ok:boolean){if(epoch!==unlockPending.current||allowUnload.current)return;unlockPending.current=null;closing.current=false;setCloseBusy(false);if(!ok)local.setNotice('エディタの入力再開を確認できません。編集内容を保持しています。再試行してください。');}
  async function reply(id:string,value:boolean|'choice'|'processing'){
    let timer:number|undefined;
    try{return await Promise.race([window.arcanaExit?.reply(id,value)??Promise.resolve(false),new Promise<false>(resolve=>{timer=window.setTimeout(()=>resolve(false),3000);})]);}
    catch{return false;}finally{if(timer!==undefined)window.clearTimeout(timer);}
  }
  const flush=async(lock=false)=>{
    const result=await flushRef.current?.(lock);
    if(!result){local.setNotice('終了・保存を保留しました。IME変換を確定し、エディタが応答可能な状態で再実行してください（編集上限超過の場合も保留します）。');return null;}
    if(project){
      // The parent has compared every acknowledged snapshot against the latest
      // disk receipt. The iframe may still be waiting for that save receipt.
      const ids=local.dirtyIds();if(ids.some(id=>!result.checkedFiles.includes(id))){local.setNotice('未保存状態を照合できません。編集内容を保持し、操作を中止しました。再試行してください。');return null;}
      return {...result,dirtyFiles:ids};
    }
    return result;
  };
  const saveAll=async()=>{
    if(saveInFlight.current||closing.current)return false;
    saveInFlight.current=true;
    try{if(await flush())return await local.saveAll();return false;}finally{saveInFlight.current=false;}
  };
  const startBuild=async()=>{
    if(!project||!window.arcanaBuild||closing.current||saveInFlight.current||local.busy||buildRunning||!mainFile)return;
    closing.current=true;setCloseBusy(true);setBuildDialog(false);setLayout(old=>({...old,preview:true,pdf:true,diagnostics:true}));
    try{if(!await local.settle()||!await flush(true)||!await local.settle()||!await local.saveAll()||!await flush(true)||!await local.settle()||local.hasDirty()){local.setNotice('保存を確認できないためビルドを中止しました。');return;}
      const presets:BuildRequest['preset'][]=['platex','uplatex','trusted-rc','pdflatex','lualatex','xelatex'];const index=['pLaTeX + pbibtex + dvipdfmx','upLaTeX + upbibtex + dvipdfmx','プロジェクトの latexmkrc','pdfLaTeX','LuaLaTeX','XeLaTeX'].indexOf(compiler);
      const revision=editRevision.current;setBuildPreparing(true);setTelemetryTarget({pid:project.info.id,file:mainFile});const result=await window.arcanaBuild.start(project.info.id,{fileId:mainFile,preset:presets[index]??'platex',mode:escape,stopOnError,force:forceBuild,draft:draftSupported&&draftBuild});if(!result){local.setNotice('ビルドを開始できませんでした。');return;}if(result.id&&!result.draft){buildRevisions.current.set(result.id,revision);while(buildRevisions.current.size>8)buildRevisions.current.delete(buildRevisions.current.keys().next().value!);}setBuild(result);
    }catch(e){local.setNotice('ビルド開始失敗: '+String(e));}finally{setBuildPreparing(false);unlock();}
  };
  const openBuild=()=>{if(!project)return;const tex=Object.values(project.entries).filter(e=>e.kind==='text'&&/\.tex$/i.test(e.name));const chosen=tex.find(e=>e.relative==='main.tex')??tex.find(e=>e.id===active)??tex[0];if(!chosen){local.setNotice('メインTeXファイルを選択してください。');return;}setMainFile(chosen.id);if(!draftSupported)setDraftBuild(false);setBuildDialog(true);};
  // Serialise tab/project/window closing. Lock the actual isolated editor
  // only after IME has committed, before presenting the confirmation.
  const protectClose=async(scope:string,action:()=>Promise<void>|void,file?:string,ticket?:NativeClose)=>{
    if(closing.current||saveInFlight.current||local.busy)return false;
    closing.current=true;setCloseBusy(true);if(ticket)ticket.running=true;
    try{
      if(!await local.settle()||ticket?.aborted)return false;
      const snapshot=await flush(true);if(!snapshot||!await local.settle()||ticket?.aborted)return false;
      const count=file?Number(snapshot.dirtyFiles.includes(file)):snapshot.dirtyFiles.length;
      if(count){
        if(ticket&&(!await reply(ticket.id,'choice')||ticket.aborted))return false;
        let renewal:number|undefined;
        const decision=new Promise<CloseChoice>(resolve=>{choiceRef.current=resolve;setConfirmation({count,scope,sampleOnly:!project});});
        if(ticket)renewal=window.setInterval(()=>{if(choiceRef.current&&!ticket.aborted)void reply(ticket.id,'choice').then(ok=>{if(!ok&&choiceRef.current&&nativeClose.current===ticket){ticket.aborted=true;chooseClose('cancel');}});},4000);
        let choice:CloseChoice;try{choice=await decision;}finally{if(renewal!==undefined)window.clearInterval(renewal);}
        if(choice==='cancel'||ticket?.aborted)return false;
        if(ticket&&(!await reply(ticket.id,'processing')||ticket.aborted))return false;
        if(choice==='save'){
          if(!project?.info.writable||!await local.saveAll()||!await flush(true)||!await local.settle()||local.hasDirty())return false;
        }else if(project&&!await local.preserveDirty(file))return false;
      }
      if(ticket?.aborted)return false;
      await action();return true;
    }catch{local.setNotice('終了処理に失敗しました。原本と編集状態を確認してください。');return false;}
    finally{if(!ticket&&!allowUnload.current)unlock();choiceRef.current=null;setConfirmation(null);}
  };
  const exitHandler=useRef<(id:string,aborted:boolean)=>void>(()=>{});
  useLayoutEffect(()=>{exitHandler.current=(id,aborted)=>{
    if(aborted){
      const t=nativeClose.current;if(t?.id===id){t.aborted=true;allowUnload.current=false;chooseClose('cancel');if(!t.running){nativeClose.current=null;unlock();}}
      local.setNotice('終了が中断されました。編集内容を維持しています。');return;
    }
    if(nativeClose.current||closing.current||saveInFlight.current||local.busy){void reply(id,false);return;}
    const ticket:NativeClose={id,aborted:false,running:true};nativeClose.current=ticket;
    void (async()=>{
    const accepted=await protectClose('終了',async()=>{
      await persistSession();
      allowUnload.current=true;
      try{if(!await reply(id,true)||ticket.aborted)throw Error('Close request no longer active');}
      catch(error){allowUnload.current=false;throw error;}
    },undefined,ticket);
    if(!accepted||ticket.aborted){allowUnload.current=false;await reply(id,false);if(nativeClose.current===ticket)nativeClose.current=null;ticket.running=false;unlock();}
    else ticket.running=false;
  })();};});
  useEffect(()=>window.arcanaExit?.onRequest((id,aborted)=>exitHandler.current(id,aborted)),[]);
  useEffect(()=>{
    const before=(e:BeforeUnloadEvent)=>{if(!allowUnload.current){e.preventDefault();e.returnValue='';}};
    window.addEventListener('beforeunload',before);return()=>window.removeEventListener('beforeunload',before);
  },[]);
  const coreRef=useRef<HTMLDivElement>(null);
  const rightRef=useRef<HTMLDivElement>(null);
  const areaRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{try{localStorage.setItem(STORAGE_KEY,JSON.stringify(layout));}catch{/* UI still works without persistence */}},[layout]);
  const toggle=(key:BooleanLayoutKey)=>setLayout(old=>{const next={...old,[key]:!old[key]};if(!next.editor&&!next.preview) {if(key==='editor')next.preview=true;else next.editor=true;}return next;});
  const navSelect=(section:NavSection)=>{ if(nav===section&&layout.explorer) toggle('explorer'); else {setNav(section);setLayout(old=>({...old,explorer:true}));} };
  const openFile=(file:string,requestedLine?:number,column?:number,endLine?:number,endColumn?:number)=>{let pending:Promise<void>|undefined;if(closing.current)return;if(project){const entry=project.entries[file];if(!entry||entry.kind==='directory'||entry.kind==='blocked'||local.busy)return;pending=local.read(file);}else if(!SAMPLE_FILES.some(f=>f.name===file))return; setTabs(old=>old.includes(file)?old:[...old,file]);setActive(file);setLine(project?1:requestedLine??1);setColumn(1);setTarget(requestedLine?{file,line:requestedLine,id:Date.now(),column,endLine,endColumn}:null);setLayout(old=>({...old,editor:true}));return pending;};
  const requestSidebarEdit=(text:string,expected?:string)=>{
    if(!project||!project.documents[active]?.editable||project.external[active]||local.busy||closing.current||saveInFlight.current||buildRunning||sidebarEdit){local.setNotice('編集可能なファイルを開き、IME・保存を確認してください。');return;}
    setSidebarEdit({projectId:project.info.id,fileId:active,requestId:crypto.randomUUID(),text,expected});
  };
  const sidebarEdited=(id:string,ok:boolean)=>{if(sidebarEdit?.requestId!==id)return;setSidebarEdit(null);local.setNotice(ok?'エディタを変更しました。Ctrl+Sで保存できます。':'編集を適用できませんでした。IMEや変更前の内容を確認し、再試行してください。');};
  const openDiagnostic=async(relative:string,requestedLine:number)=>{if(closing.current||!project||local.busy)return;const hit=await local.resolveDiagnostic(relative);if(closing.current)return;if(!hit){local.setNotice('診断のファイルを安全に確認できませんでした。');return;}setTabs(old=>old.includes(hit.id)?old:[...old,hit.id]);setActive(hit.id);setLine(1);setColumn(1);setTarget(hit.paged?null:{file:hit.id,line:requestedLine,id:Date.now()});setLayout(old=>({...old,editor:true}));if(hit.paged)local.setNotice('大容量ファイルは分割表示です。診断行 '+requestedLine+' をページ内で確認してください。');};
  const scopedRef=useRef({pid:project?.info.id,artifact:scopedBuild?.lastGood?.id});scopedRef.current={pid:project?.info.id,artifact:scopedBuild?.lastGood?.id};
  const jumpSerial=useRef(0);
  const jumpSource=async(pid:string,id:string,source:PdfSource)=>{const token=++jumpSerial.current;const state=local.snapshot();if(!state||state.info.id!==pid||scopedRef.current.artifact!==id||closing.current||local.busy||local.hasDirty()){local.setNotice('PDFとソースの状態が一致しません。保存して再コンパイルしてください。');return;}const hit=await local.resolveDiagnostic(source.relative);const next=local.snapshot();if(token!==jumpSerial.current||!hit||hit.paged||next?.info.id!==pid||scopedRef.current.artifact!==id||closing.current||local.hasDirty()||next.external[hit.id]||next.documents[hit.id]?.sha256!==source.sha256){local.setNotice('PDF位置に対応するソースを安全に確認できませんでした。');return;}setTabs(old=>old.includes(hit.id)?old:[...old,hit.id]);setActive(hit.id);setLine(1);setColumn(1);setTarget({file:hit.id,line:source.line,id:Date.now()});setLayout(old=>({...old,editor:true}));};
  const syncRef=useRef(jumpSource);syncRef.current=jumpSource;
  useEffect(()=>window.arcanaPdfNavigation?.onSource((pid,id,s)=>void syncRef.current(pid,id,s)),[]);
  const inversePdf=async(id:string,page:number,x:number,y:number)=>{if(!project||!window.arcanaPdfNavigation||local.hasDirty())return local.setNotice('保存して再コンパイルしてから位置連携してください。');const pid=project.info.id;const source=await window.arcanaPdfNavigation.inverse(pid,id,page,x,y);if(source)await jumpSource(pid,id,source);else local.setNotice('PDF位置情報が無いか、ソースが変更されています。');};
  const forwardSerial=useRef(0);
  const forwardPdf=async(file:string,line:number,column?:number)=>{const pid=project?.info.id,id=scopedBuild?.lastGood?.id,serial=++forwardSerial.current;const pending=openFile(file,line,column);if(!pending)return;await pending;const state=local.snapshot();if(!pid||!id||!window.arcanaPdfNavigation||state?.info.id!==pid||!state.documents[file]||state.external[file]||closing.current||serial!==forwardSerial.current||scopedRef.current.artifact!==id)return;if(local.hasDirty())return local.setNotice('保存して再コンパイルしてから位置連携してください。');const jump=await window.arcanaPdfNavigation.forward(pid,id,file,line);if(serial!==forwardSerial.current||local.hasDirty()||scopedRef.current.pid!==pid||scopedRef.current.artifact!==id)return;if(jump){setPdfJump(jump);setLayout(old=>({...old,preview:true,pdf:true}));if(jump.approximate)local.setNotice('近傍のPDF位置に移動しました。');}else local.setNotice('PDF位置情報が無いか、ソースが変更されています。');};
  const closeTab=async(file:string)=>{await protectClose('タブを閉じる',()=>{if(project)local.release(file);const next=tabs.filter(t=>t!==file);setTabs(next);if(active===file){const idx=tabs.indexOf(file);setActive(next[Math.min(idx,next.length-1)]??'');setLine(1);setColumn(1);setTarget(null);}},file);};
  const selectTab=(file:string)=>{if(closing.current)return;if(project){if(!project.entries[file]||local.busy)return;void local.read(file);}setActive(file);setTarget(null);setLine(1);setColumn(1);};
  const resetSelection=(sample:boolean)=>{setMainFile('');setPdfJump(null);jumpSerial.current++;setTelemetryTarget(null);setTabs(sample?['main.tex','ch2.tex','ch3.tex']:[]);setActive(sample?'ch2.tex':'');setLine(1);setColumn(1);setTarget(null);setNav('files');setLayout(old=>({...old,explorer:true,editor:true}));};
  const chooseProject=async()=>{if(closing.current||buildRunning)return;if(!project&&!window.confirm('サンプル内の編集内容はプロジェクト切替時に破棄されます。ローカルフォルダを選択しますか？'))return;await protectClose('プロジェクト切替',async()=>{if(await local.choose()){views.current={};setRestoreViews({});setPdfPosition(INITIAL_PDF);resetSelection(false);}});};
  const sampleProject=async()=>{if(project&&!buildRunning)await protectClose('プロジェクト切替',async()=>{if(await local.close()){await window.arcanaSession?.clear();views.current={};setRestoreViews({});setPdfPosition(INITIAL_PDF);resetSelection(true);}});};
  const update=(key:'explorerWidth' | 'rightShare' | 'pdfShare' | 'logHeight',delta:number,min:number,max:number)=>setLayout(old=>({...old,[key]:clamp(old[key]+delta,min,max)}));
  return <div className="app-shell" data-close-pending={closeBusy}>
    <Toolbar compiler={compiler} setCompiler={setCompiler} layout={layout} togglePane={toggle} settings={()=>{setNav('settings');setLayout(old=>({...old,explorer:true}));}} projectName={project?.info.name} openProject={()=>void chooseProject()} sampleProject={()=>void sampleProject()} projectBusy={local.busy||buildRunning||!sessionReady} build={project?.info.writable&&sessionReady?openBuild:undefined} buildRunning={!!buildRunning} cancelBuild={project?()=>void window.arcanaBuild?.cancel(project.info.id):undefined} saveAll={project?.info.writable?()=>void saveAll():undefined}/>
    <div className="app-body">
      <ActivityRail active={nav} open={layout.explorer} select={navSelect}/>
      <div className="work-area" ref={areaRef}>
        <div className="workspace">
          <div className={layout.explorer&&nav==='telemetry'?'explorer-frame':'telemetry-hidden'} hidden={!layout.explorer||nav!=='telemetry'} style={{width:layout.explorerWidth}}><DocumentTelemetry view={analysis.telemetry} build={scopedBuild} collapse={()=>toggle('explorer')}/></div>
          {layout.explorer&&<>{nav!=='telemetry'&&<div className="explorer-frame" style={{width:layout.explorerWidth}}>{project&&nav!=='settings'?<LocalExplorer key={project.info.id} state={project} section={nav} active={active} openFile={openFile} line={line} shared={analysis} build={scopedBuild} onPdfJump={(id,l,c)=>void forwardPdf(id,l,c)} snapshot={async()=>{if(closing.current||saveInFlight.current||local.busy)return null;const r=await flushRef.current?.(false);return r?local.snapshot():null;}} edit={requestSidebarEdit} disabled={!project.documents[active]?.editable||!!project.external[active]||local.busy||closeBusy||buildRunning||!!sidebarEdit} managementDisabled={local.busy||closeBusy||!!buildRunning} expand={id=>void local.expand(id)} collapse={()=>toggle('explorer')}/>:<Explorer section={nav} active={active} openFile={openFile} collapse={()=>toggle('explorer')} layout={layout} toggle={toggle} reset={()=>setLayout({...DEFAULT_LAYOUT})}/>}</div>}<SplitHandle direction="horizontal" label="エクスプローラーの幅変更" onDelta={dx=>update('explorerWidth',dx,175,Math.min(410,(areaRef.current?.clientWidth??1200)*0.32))}/></>}
          <div className="core-panes" ref={coreRef}>
            <SourceEditor key={project?.info.id??'sample'} project={project} readPage={(id,index)=>{if(!closing.current)void local.readPage(id,index);}} tabs={tabs} active={active} visible={layout.editor} openFile={openFile} selectTab={selectTab} closeTab={file=>void closeTab(file)} collapse={()=>toggle('editor')} target={target} restoreViews={restoreViews} selectPosition={(file,l,c,top,left)=>{if(project){views.current[file]={line:l,column:c,scrollTop:top??0,scrollLeft:left??0};if(viewSaveTimer.current!==undefined)window.clearTimeout(viewSaveTimer.current);viewSaveTimer.current=window.setTimeout(()=>void sessionPersistRef.current(),700);}if(file===active){setLine(l);setColumn(c);}}} flushRef={flushRef} unlockEpoch={unlockEpoch} onUnlock={unlocked} onProjectDirty={markProjectDirty} onProjectDraft={local.draft} onProjectSave={()=>void saveAll()} sidebarEdit={sidebarEdit} onSidebarEdited={sidebarEdited}/>
            {layout.editor&&layout.preview&&<SplitHandle direction="horizontal" label="エディタとPDFの幅変更" onDelta={dx=>update('rightShare',-dx/(coreRef.current?.clientWidth??1000),0.28,0.72)}/>}
            {(layout.preview||project)&&<div className="preview-frame" ref={rightRef} style={!layout.preview?{display:'none'}:layout.editor?{width:(layout.rightShare*100)+'%'}:undefined}><Preview key={project?.info.id??'sample'} localMode={!!project} build={scopedBuild} telemetry={analysis.telemetry} sourceRevision={sourceRevision} buildRevisions={buildRevisions.current} pdfPosition={pdfPosition} onPdfPosition={setPdfPosition} onValidated={setBuild} jumpRequest={pdfJump} onInverse={(id,p,x,y)=>void inversePdf(id,p,x,y)} onSeparate={project&&scopedBuild?.lastGood?()=>void window.arcanaPdfNavigation?.open(project.info.id,scopedBuild.lastGood!.id):undefined} layout={layout} toggle={toggle} collapse={()=>toggle('preview')} resize={dy=>update('pdfShare',dy/(rightRef.current?.clientHeight??600),0.32,0.78)}/></div>}
          </div>
        </div>
        <Diagnostics build={scopedBuild} project={project} localMode={!!project} expanded={layout.diagnostics} height={layout.logHeight} toggle={()=>toggle('diagnostics')} resize={dy=>update('logHeight',-dy,76,Math.min(300,(areaRef.current?.clientHeight??700)*0.42))} openFile={openFile} openDiagnostic={(file,line)=>void openDiagnostic(file,line)}/>
      </div>
    </div>
    <footer className="status-bar"><div className="status-left"><span className="local-mode"><span className="status-dot"/> LOCAL MODE</span><span>{project?(project.documents[active]?'UTF-8'+(project.documents[active].bom?' BOM':'')+' / '+project.documents[active].eol:'—'):'UTF-8'}</span><span>TeX Live 2026</span><span className={'demo-status'+(local.notice?' project-error':'')} title={local.notice} role="status">{local.notice|| (local.busy?'プロジェクト選択中…':project?(project.info.writable?'ローカル編集 · '+(scopedBuild?.status??'IDLE'):'読み取り専用 · 保存／ビルド未接続'):'サンプル編集 · 保存／ビルド未接続')}</span></div><div className="status-right"><span><Icon name="file" size={15}/>{project?(project.entries[active]?.relative||'—'):(active||'—')}</span><span>Ln {line}, Col {column}</span><span>記述モード：LaTeX</span></div></footer>
    {buildDialog&&project&&<BuildDialog files={Object.values(project.entries).filter(e=>e.kind==='text'&&/\.tex$/i.test(e.name))} main={mainFile} setMain={file=>{setMainFile(file);setTelemetryTarget({pid:project.info.id,file});}} mode={escape} setMode={setEscape} halt={stopOnError} setHalt={setStopOnError} force={forceBuild} setForce={setForceBuild} draft={draftBuild} setDraft={setDraftBuild} draftSupported={draftSupported} start={()=>void startBuild()} cancel={()=>setBuildDialog(false)}/>}
    {confirmation&&<CloseConfirmation {...confirmation} choose={chooseClose}/>}
  </div>;
}
