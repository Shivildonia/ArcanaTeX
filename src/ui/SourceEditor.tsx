import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon, IconButton } from './Icon';
import { SAMPLE_FILES } from './sample';
import type { SampleFile } from './types';
import { EDITOR_ORIGIN, EDITOR_URL, parseEditorMessage, type UiMessage } from '../editor/bridge';
import type { WorkerState } from '../editor/monaco';
import type { LocalProjectState } from '../project/useLocalProject';
import type {ViewPosition} from '../../electron/sessionTypes';

type Target = { file: string; line: number; id: number;column?:number;endLine?:number;endColumn?:number } | null;
export type FlushResult = {dirtyFiles:string[];checkedFiles:string[]}|null;
type Props = {
  sidebarEdit?:import('../../electron/sidebarTypes').SidebarEdit|null;
  onSidebarEdited?:(id:string,ok:boolean)=>void;
  tabs: string[]; active: string; visible: boolean; openFile: (file: string) => void;
  selectTab: (file: string) => void; closeTab: (file: string) => void; collapse: () => void;
  target: Target; selectPosition: (file: string, line: number, column: number,scrollTop?:number,scrollLeft?:number) => void;
  restoreViews?:Record<string,ViewPosition>;
  project?:LocalProjectState|null;
  readPage?:(file:string,index:number)=>void;
  onProjectDirty?:(projectId:string,fileId:string,dirty:boolean)=>void;
  onProjectDraft?:(projectId:string,fileId:string,text:string,dirty:boolean)=>boolean;
  onProjectSave?:()=>void;
  flushRef?:{current:((lock?:boolean)=>Promise<FlushResult>)|null};
  unlockEpoch?:number;
  onUnlock?:(epoch:number,ok:boolean)=>void;
};
const workerText: Record<WorkerState, string> = {
  waiting: 'Worker：待機', starting: 'Worker：確認中', ready: 'Worker：ローカル確認済み', failed: 'Worker：起動確認失敗',
};

export function SourceEditor({ tabs, active, visible, openFile, selectTab, closeTab, collapse, target, selectPosition, restoreViews,project,readPage,onProjectDirty,onProjectDraft,onProjectSave,flushRef,unlockEpoch,onUnlock,sidebarEdit,onSidebarEdited }: Props) {
  const sidebarCallback=useRef(onSidebarEdited);sidebarCallback.current=onSidebarEdited;
  const sentEdit=useRef('');
  const [addMenu, setAddMenu] = useState(false);
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [worker, setWorker] = useState<WorkerState>('waiting');
  const [notice, setNotice] = useState(false);
  const [oversizedDrafts,setOversizedDrafts]=useState<Record<string,boolean>>({});
  const frame = useRef<HTMLIFrameElement>(null);
  const loaded = useRef(false);
  const acknowledged = useRef(false);
  const unexpectedReload = useRef(false);
  const sent=useRef(new Map<string,number>());
  const restored=useRef(new Set<string>()),jumped=useRef<number|null>(null);
  const hashes=useRef(new Map<string,string>());
  const sampleSent=useRef(new Set<string>());
  const flushes=useRef(new Map<string,{resolve:(result:FlushResult)=>void;received:Set<string>;expected:Set<string>}>());
  const unlockAck=useRef<{id:string;done:()=>void}|null>(null);
  const unlockCallback=useRef(onUnlock);useLayoutEffect(()=>{unlockCallback.current=onUnlock;},[onUnlock]);
  const sample: SampleFile | undefined = SAMPLE_FILES.find(f => f.name === active);
  const entry=project?.entries[active], document=project?.documents[active], projectId=project?.info.id;
  const hasText = project ? !!document : sample?.text !== undefined && sample.kind !== 'image';
  const latest = useRef({ active, hasText, target, selectPosition, document, projectId,project,restoreViews,onProjectDirty,onProjectDraft,onProjectSave });
  useLayoutEffect(() => { latest.current = { active, hasText, target, selectPosition, document, projectId,project,restoreViews,onProjectDirty,onProjectDraft,onProjectSave }; }, [active, hasText, target, selectPosition, document,projectId,project,restoreViews,onProjectDirty,onProjectDraft,onProjectSave]);
  function send(msg: UiMessage) {
    frame.current?.contentWindow?.postMessage(msg, EDITOR_ORIGIN);
  }
  function sendCurrent() {
    const state = latest.current;
    if(state.projectId){
      send({kind:'begin-project',projectId:state.projectId});
      if(state.document&&state.document.projectId===state.projectId&&state.document.fileId===state.active){
        const doc=state.document,index=doc.page?.index??-1;
        if(sent.current.get(state.active)!==index){
          send({kind:'load-project',projectId:state.projectId,fileId:state.active,text:doc.text,language:doc.language,page:index,startLine:doc.page?.startLine??1,editable:doc.editable,recovered:state.project?.recovered[state.active]});
          sent.current.set(state.active,index);
          hashes.current.set(state.active,doc.sha256);
        }
      }
      let view:ViewPosition|undefined,line:number|undefined;
      if(state.hasText&&state.target?.file===state.active&&jumped.current!==state.target.id){jumped.current=state.target.id;line=state.target.line;}
      else if(state.hasText&&!restored.current.has(state.active)&&state.restoreViews?.[state.active]){view=state.restoreViews[state.active];restored.current.add(state.active);}
      send({kind:'select-project',projectId:state.projectId,fileId:state.hasText?state.active:'',view,line,...(line!==undefined&&state.target?{column:state.target.column,endLine:state.target.endLine,endColumn:state.target.endColumn}:{})});return;
    }
    if(state.hasText)sampleSent.current.add(state.active);
    send({ kind: 'select', file: state.hasText ? state.active : '', line: state.target?.file === state.active ? state.target.line : undefined });
  }
  useLayoutEffect(() => {
    const receive = (event: MessageEvent<unknown>) => {
      if (event.origin !== EDITOR_ORIGIN || event.source !== frame.current?.contentWindow) return;
      const message = parseEditorMessage(event.data);
      if (!message) return;
      switch (message.kind) {
        case 'sidebar-edited':if(message.projectId===latest.current.projectId&&sentEdit.current===message.requestId)sidebarCallback.current?.(message.requestId,message.ok);break;
        case 'ready':
          if(!loaded.current||acknowledged.current||unexpectedReload.current)break;
          acknowledged.current=true;setReady(true);setFailed(false);break;
        case 'initialization-failed': setFailed(true); break;
        case 'worker': setWorker(message.state); break;
        case 'save-unavailable': setNotice(true); break;
        case 'project-dirty':if(message.projectId===latest.current.projectId&&latest.current.project?.documents[message.fileId]?.editable)latest.current.onProjectDirty?.(message.projectId,message.fileId,message.dirty);break;
        case 'project-draft':if(message.projectId===latest.current.projectId&&latest.current.project?.documents[message.fileId]?.editable){
          const pending=message.requestId?flushes.current.get(message.requestId):undefined;
          if(message.requestId&&(!pending||!pending.expected.has(message.fileId)))break;
          setOversizedDrafts(old=>old[message.fileId]?{...old,[message.fileId]:false}:old);if(latest.current.onProjectDraft?.(message.projectId,message.fileId,message.text,message.dirty))pending?.received.add(message.fileId);
        }break;
        case 'project-draft-too-large':if(message.projectId===latest.current.projectId&&latest.current.project?.documents[message.fileId]?.editable)setOversizedDrafts(old=>old[message.fileId]?old:{...old,[message.fileId]:true});break;
        case 'project-save':if(message.projectId===latest.current.projectId)latest.current.onProjectSave?.();break;
        case 'project-flushed':if(message.projectId===(latest.current.projectId??null)){
          const pending=flushes.current.get(message.requestId);if(!pending)break;
          const complete=message.ok&&message.checkedFiles.length===pending.expected.size&&message.checkedFiles.every(id=>pending.expected.has(id))&&(!message.projectId||message.checkedFiles.every(id=>pending.received.has(id)));
          pending.resolve(complete?{dirtyFiles:message.dirtyFiles,checkedFiles:message.checkedFiles}:null);flushes.current.delete(message.requestId);
        }break;
        case 'project-unlocked':if(message.projectId===(latest.current.projectId??null)&&unlockAck.current?.id===message.requestId)unlockAck.current.done();break;
        case 'dirty': if(!latest.current.projectId)setDirty(state => state[message.file] === message.dirty ? state : {...state,[message.file]:message.dirty});break;
        case 'position':
          if (message.file === latest.current.active) latest.current.selectPosition(message.file, message.line, message.column,message.scrollTop,message.scrollLeft);
          break;
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  useEffect(()=>{
    if(!flushRef)return;
    flushRef.current=(lock=false)=>{
      if(!ready||unexpectedReload.current)return Promise.resolve(null);
      const expected=new Set(projectId?[...sent.current.keys()].filter(id=>latest.current.project?.documents[id]?.editable):sampleSent.current);
      const requestId=crypto.randomUUID();return new Promise<FlushResult>(resolve=>{
        const timer=window.setTimeout(()=>{flushes.current.delete(requestId);resolve(null);},3000);
        flushes.current.set(requestId,{expected,received:new Set(),resolve:result=>{window.clearTimeout(timer);resolve(result);}});send({kind:'flush-project',projectId:projectId??null,requestId,lock});
      });
    };
    return ()=>{flushRef.current=null;for(const p of flushes.current.values())p.resolve(null);flushes.current.clear();};
  },[flushRef,projectId,ready]);
  useEffect(()=>{
    if(!ready||!projectId||!project)return;
    for(const [fileId,doc] of Object.entries(project.documents))if(sent.current.has(fileId)&&doc.editable&&hashes.current.get(fileId)!==doc.sha256){
      hashes.current.set(fileId,doc.sha256);send({kind:'saved-project',projectId,fileId,text:doc.text});
    }
  },[project,ready,projectId]);
  useEffect(() => {
    if (!ready && !failed) {
      const timeout = window.setTimeout(() => setFailed(true), 15000);
      return () => window.clearTimeout(timeout);
    }
  }, [ready, failed]);
  useEffect(()=>{
    if(projectId)for(const id of sent.current.keys())if(!tabs.includes(id)){
      send({kind:'release-project',projectId,fileId:id});sent.current.delete(id);hashes.current.delete(id);
    }
    if(!projectId)for(const id of sampleSent.current)if(!tabs.includes(id)){send({kind:'release-sample',file:id});sampleSent.current.delete(id);}
  },[tabs,projectId]);
  useEffect(() => { if(ready)sendCurrent(); setNotice(false); }, [active, hasText, target,document,projectId,ready,restoreViews]);
  useEffect(()=>{
    if(!sidebarEdit||sentEdit.current===sidebarEdit.requestId)return;
    sentEdit.current=sidebarEdit.requestId;
    if(!ready||unexpectedReload.current||sidebarEdit.projectId!==projectId||sidebarEdit.fileId!==active||!document?.editable){sidebarCallback.current?.(sidebarEdit.requestId,false);return;}
    send({kind:'sidebar-edit',...sidebarEdit});
    const timer=window.setTimeout(()=>sidebarCallback.current?.(sidebarEdit.requestId,false),3000);
    return ()=>window.clearTimeout(timer);
  },[sidebarEdit]);
  // After release/selection effects: an old tab must not become editable
  // between the user's discard decision and disposal of its model.
  useEffect(()=>{
    if(!unlockEpoch)return;
    if(!ready||unexpectedReload.current){unlockCallback.current?.(unlockEpoch,!acknowledged.current);return;}
    const id=crypto.randomUUID();let timer:number|undefined,attempts=0,finished=false;
    const finish=(ok:boolean)=>{if(finished)return;finished=true;if(timer!==undefined)window.clearTimeout(timer);if(unlockAck.current?.id===id)unlockAck.current=null;unlockCallback.current?.(unlockEpoch,ok);};
    const attempt=()=>{if(finished)return;if(attempts++>=3){finish(false);return;}send({kind:'unlock-project',projectId:projectId??null,requestId:id});timer=window.setTimeout(attempt,750);};
    unlockAck.current={id,done:()=>finish(true)};attempt();
    return ()=>{finished=true;if(timer!==undefined)window.clearTimeout(timer);if(unlockAck.current?.id===id)unlockAck.current=null;};
  },[unlockEpoch,ready,projectId]);
  const page=document?.page;
  const count = Object.values(project?.dirty??dirty).filter(Boolean).length;
  return <section className={'source-editor panel' + (visible ? '' : ' is-collapsed')} aria-label="LaTeXエディタ" aria-hidden={!visible}>
    <div className="tabs-bar">
      <div className="tabs" role="tablist" aria-label={project?'開いているファイル':'開いているサンプル'}>
        {tabs.map(tab => {const local=project?.entries[tab],name=local?.name??tab.split('/').at(-1)??tab;return <div key={tab} className={'file-tab ' + (tab === active ? 'active' : '')}><button role="tab" aria-selected={tab === active} className="tab-select" onClick={() => selectTab(tab)} title={(local?.relative??tab) + ((project?.dirty[tab]??dirty[tab]) ? '（未保存の変更あり）' : '')}><Icon name={/\.(png|jpe?g|webp|gif|svg)$/i.test(name) ? 'image' : 'file'} size={16}/><span>{name}</span>{project?.external[tab]&&<span className="external-change" title="外部変更またはアクセス不能。編集中の内容は保持されています。閉じて再読込してください。" aria-label="外部変更あり">⚠</span>}{(project?.dirty[tab]??dirty[tab]) && <i className="tab-dirty" aria-label="メモリ内に変更あり"/>}</button><IconButton icon="close" label={name+' を閉じる'} size={14} onClick={() => closeTab(tab)}/></div>;})}
      </div>
      <div className="tabs-actions"><div className="add-tab"><IconButton icon="plus" label={project?'一覧からファイルを開く':'サンプルタブを開く'} onClick={() => setAddMenu(!addMenu)}/>{addMenu && <div className="add-menu local-add-menu">{project?Object.values(project.entries).filter(f=>f.kind==='text'||f.kind==='binary').map(f=><button key={f.id} title={f.relative} onClick={()=>{openFile(f.id);setAddMenu(false);}}><Icon name="file" size={15}/>{f.relative}</button>):SAMPLE_FILES.map(f => <button key={f.name} onClick={() => {openFile(f.name);setAddMenu(false);}}><Icon name="file" size={15}/>{f.name}</button>)}</div>}</div><IconButton icon="editor" label="エディタを折りたたむ" onClick={collapse}/></div>
    </div>
    <div className="editor-hint"><span title="選択したローカルプロジェクト内のみ保存可能。" className={Object.values(oversizedDrafts).some(Boolean)?'worker-failed':''}>{Object.values(oversizedDrafts).some(Boolean)?'編集上限超過：復旧記録・保存不可（元の編集タブを保持）':notice ? 'Ctrl+S：保存機能は未実装' : project?(document?.editable?'編集可能'+(count?'（未保存 '+count+' 件）':''):'読み取り専用'):'サンプル編集・終了時破棄'+(count ? '（変更 '+count+' 件）' : '')}</span><span className={worker==='failed'||failed?'worker-failed':''}>{failed?'エディタ初期化失敗':!ready?'Monaco：初期化中':workerText[worker]}</span></div>
    {page&&document&&<div className="large-page-bar" aria-label="大容量ファイル表示">
      <div className="large-page-controls">
        <button type="button" aria-label="最初のページ" disabled={page.index===0||project?.fileStatus[active]==='\u8aad\u307f\u8fbc\u307f\u4e2d…'} onClick={()=>readPage?.(active,0)}>«</button>
        <button type="button" aria-label="前のページ" disabled={page.index===0||project?.fileStatus[active]==='\u8aad\u307f\u8fbc\u307f\u4e2d…'} onClick={()=>readPage?.(active,page.index-1)}>‹</button>
        <form onSubmit={e=>{e.preventDefault();const input=e.currentTarget.elements.namedItem('page') as HTMLInputElement;const n=Number(input.value);if(Number.isSafeInteger(n)&&n>=1&&n<=page.count)readPage?.(active,n-1);}}>
          <input key={page.index} name="page" type="number" min={1} max={page.count} defaultValue={page.index+1} aria-label="ページ番号" disabled={project?.fileStatus[active]==='\u8aad\u307f\u8fbc\u307f\u4e2d…'}/><span> / {page.count}</span><button type="submit" disabled={project?.fileStatus[active]==='\u8aad\u307f\u8fbc\u307f\u4e2d…'}>移動</button>
        </form>
        <button type="button" aria-label="次のページ" disabled={page.index===page.count-1||project?.fileStatus[active]==='\u8aad\u307f\u8fbc\u307f\u4e2d…'} onClick={()=>readPage?.(active,page.index+1)}>›</button>
        <button type="button" aria-label="最後のページ" disabled={page.index===page.count-1||project?.fileStatus[active]==='\u8aad\u307f\u8fbc\u307f\u4e2d…'} onClick={()=>readPage?.(active,page.count-1)}>»</button>
        <span>{(document.bytes/1048576).toFixed(2)} MiB</span>
      </div>
      <div className="large-page-range" role="status">バイト {page.startByte.toLocaleString()}–{page.endByte.toLocaleString()} / {document.bytes.toLocaleString()}（終了位置は含まない）・開始行 {page.startLine.toLocaleString()}{page.startsMidLine?'（行途中）':''}{page.endsMidLine?'・行途中で終了':''}</div>
      <div className="large-page-note">読み取り専用・検索と列番号は表示範囲内・構文強調なし{project?.fileStatus[active]?' / '+project.fileStatus[active]:''}</div>
    </div>}
    <div className={'monaco-frame-wrap'+(!hasText?' hidden-frame':'')}>
      <iframe ref={frame} className="monaco-frame" title={project?'隔離されたLaTeXエディタ':'隔離されたLaTeXサンプルエディタ'} src={EDITOR_URL} sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" onLoad={()=>{
        if(acknowledged.current){unexpectedReload.current=true;setReady(false);setFailed(true);return;}
        loaded.current=true;send({kind:'hello'});
      }}/>
    </div>
    {!hasText && <div className="editor-empty"><Icon name={project?'lock':sample?.kind === 'image' ? 'image' : 'editor'} size={44}/><strong>{project?entry?.name||'ファイルを選択してください':sample ? sample.name : 'ファイルを選択してください'}</strong><span>{project?(entry?.kind==='text'?project.fileStatus[active]||'読み込み待ち':entry?'この形式の内容表示は未対応です。ファイル名のみ表示します。':'左のファイルツリーから開けます。'):sample ? 'サンプル画像の一覧表示です。画像表示は後続フェーズで実装します。' : '左のファイルエクスプローラからサンプルを開けます。'}</span></div>}
  </section>;
}
