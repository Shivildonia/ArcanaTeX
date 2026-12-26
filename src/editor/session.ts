import { configureMonaco, monaco, observeWorker, startEditorWorkerCheck, type WorkerState } from './monaco';
import { SampleModels } from './models';
import { editorOptions } from './theme';

import type {ViewPosition} from '../../electron/sessionTypes';
export type EditorSelection = { file: string; line?: number; requestId?: number;view?:ViewPosition;column?:number;endLine?:number;endColumn?:number };
export type EditorEvents = {
  position: (file: string, line: number, column: number,scrollTop?:number,scrollLeft?:number) => void;
  dirty: (file: string, dirty: boolean) => void;
  worker: (state: WorkerState) => void;
  notice: () => void;
  projectDirty:(projectId:string,fileId:string,dirty:boolean)=>void;
  projectDraft:(projectId:string,fileId:string,text:string,dirty:boolean,requestId?:string)=>void;
  projectDraftTooLarge:(projectId:string,fileId:string)=>void;
  projectSave:(projectId:string)=>void;
  projectFlushed:(projectId:string|null,requestId:string,ok:boolean,dirtyFiles:string[],checkedFiles:string[])=>void;
};

export class EditorSession {
  private readonly store = new SampleModels();
  private readonly editor: monaco.editor.IStandaloneCodeEditor;
  private readonly disposables: monaco.IDisposable[] = [];
  private readonly cleanups: (() => void)[] = [];
  private active = '';
  private composing = false;
  private domComposing = false;
  private compositionSequence=0;
  // A native focus change may cancel an unfinished composition before the
  // close IPC arrives. Treat ambiguous composition completion as unsafe.
  private compositionUncertain = false;
  private isComposing(){return this.composing||this.domComposing||this.compositionUncertain;}
  private pending: EditorSelection | null = null;
  private pendingView: {file:string;model:monaco.editor.ITextModel;view:ViewPosition}|null=null;
  private viewFrame:number|undefined;
  private workerChecked = false;
  private disposed = false;
  private projectId:string|null=null;
  private locked=false;
  private pendingDrafts=new Set<string>();
  private debounce:number|undefined;
  private maxDelay:number|undefined;
  private finishComposition(){
    this.composing=false;
    if(this.pendingDrafts.size)this.scheduleDrafts();
    const next=this.pending;this.pending=null;if(next)this.select(next);
  }
  constructor(private readonly element: HTMLElement, private readonly events: EditorEvents) {
    configureMonaco();
    this.editor = monaco.editor.create(element, editorOptions);
    this.cleanups.push(this.store.observe(events.dirty), observeWorker(events.worker));
    this.disposables.push(
      this.editor.onDidChangeCursorPosition(event => {
        if (!this.pendingView && this.active && this.editor.getModel()) events.position(this.active, event.position.lineNumber+this.store.startLine(this.active)-1, event.position.column,this.editor.getScrollTop(),this.editor.getScrollLeft());
      }),
      this.editor.onDidScrollChange(()=>{const p=this.editor.getPosition();if(!this.pendingView&&p&&this.active&&this.editor.getModel())events.position(this.active,p.lineNumber+this.store.startLine(this.active)-1,p.column,this.editor.getScrollTop(),this.editor.getScrollLeft());}),
      this.editor.onDidCompositionStart(() => { this.composing = true; }),
      this.editor.onDidCompositionEnd(() => {this.finishComposition();}),
      this.editor.onKeyDown(event => {
        if (this.composing || this.domComposing || event.browserEvent.isComposing) return;
        if(this.pendingView)this.cancelView();
        this.compositionUncertain=false;
        if ((event.ctrlKey || event.metaKey) && event.keyCode === monaco.KeyCode.KeyS) {
          event.preventDefault(); event.stopPropagation();
          if(this.projectId){if(!this.locked&&this.flushDrafts())events.projectSave(this.projectId);}else events.notice();
        }
      }),
    );
    const observer=new ResizeObserver(()=>{if(this.pendingView)this.scheduleView();else this.layoutVisible();});
    observer.observe(element);
    this.cleanups.push(()=>{observer.disconnect();this.cancelView();});
    // Native text paste stays available; file-drop navigation is not part of this phase.
    const preventDrop = (event: DragEvent) => { event.preventDefault(); event.stopPropagation(); };
    const compositionStart=()=>{this.cancelView();this.compositionSequence++;this.domComposing=true;this.compositionUncertain=true;};
    const compositionEnd=(e:CompositionEvent)=>{
      const sequence=++this.compositionSequence;this.domComposing=false;this.compositionUncertain=!e.data;
      // The textarea's real completion event is authoritative after Monaco
      // has processed it. Do not leave a stale Monaco flag on native focus
      // changes, and never clear an active/new composition.
      queueMicrotask(()=>{if(!this.disposed&&sequence===this.compositionSequence&&!this.domComposing)this.finishComposition();});
    };
    const committedInput=(e:Event)=>{if(e instanceof InputEvent&&!e.isComposing&&e.data&&!this.domComposing)this.compositionUncertain=false;};
    const resume=()=>{this.cancelView();if(!this.composing&&!this.domComposing)this.compositionUncertain=false;};
    element.addEventListener('compositionstart',compositionStart,true);
    element.addEventListener('compositionend',compositionEnd,true);
    element.addEventListener('input',committedInput,true);
    element.addEventListener('pointerdown',resume,true);
    element.addEventListener('dragover', preventDrop);
    element.addEventListener('drop', preventDrop);
    this.cleanups.push(() => {
      element.removeEventListener('dragover', preventDrop);
      element.removeEventListener('drop', preventDrop);
      element.removeEventListener('compositionstart',compositionStart,true);
      element.removeEventListener('compositionend',compositionEnd,true);
      element.removeEventListener('input',committedInput,true);
      element.removeEventListener('pointerdown',resume,true);
    });
  }
  beginProject(projectId:string){
    if(this.disposed||this.projectId!==null)return;
    this.cancelView();this.editor.setModel(null);this.active='';this.pending=null;
    if(this.store.beginProject(projectId)){this.projectId=projectId;this.editor.updateOptions({readOnly:true,domReadOnly:true});}
  }
  loadProject(projectId:string,fileId:string,text:string,language:'tex'|'bib'|'plain',page:number,startLine:number,editable=false,recovered?:string){
    if(this.projectId!==projectId)return;
    if(this.store.get(fileId)&&this.store.page(fileId)===page)return;
    if(this.active===fileId){this.cancelView();this.editor.setModel(null);this.active='';}
    this.store.loadProject(projectId,fileId,text,language,page,startLine,editable,recovered,()=>{
      // Even after a save acknowledgement has scheduled a snapshot, every
      // new mutation must immediately make the parent aware of unsaved text.
      this.events.projectDirty(projectId,fileId,true);
      this.pendingDrafts.add(fileId);this.scheduleDrafts();
    });
  }
  private scheduleDrafts(){
    if(this.debounce!==undefined)window.clearTimeout(this.debounce);
    this.debounce=window.setTimeout(()=>this.flushDrafts(),450);
    if(this.maxDelay===undefined)this.maxDelay=window.setTimeout(()=>this.flushDrafts(),2000);
  }
  private flushDrafts(){
    if(this.debounce!==undefined)window.clearTimeout(this.debounce);if(this.maxDelay!==undefined)window.clearTimeout(this.maxDelay);this.debounce=this.maxDelay=undefined;
    if(this.composing||this.domComposing)return false;
    if(!this.projectId)return true;
    let ok=true;
    for(const file of this.pendingDrafts){const draft=this.store.snapshot(file);if(!draft)continue;
      if(draft.tooLarge){ok=false;this.events.projectDirty(this.projectId,file,true);this.events.projectDraftTooLarge(this.projectId,file);continue;}
      this.events.projectDraft(this.projectId,file,draft.text,draft.dirty);this.pendingDrafts.delete(file);
    }return ok;
  }
  flushProject(projectId:string|null,requestId:string,lock=false){
    if(this.projectId!==projectId)return;
    if(this.isComposing()){this.events.projectFlushed(projectId,requestId,false,[],[]);return;}
    if(lock&&!this.locked){this.locked=true;this.editor.updateOptions({readOnly:true,domReadOnly:true});}
    if(projectId===null){const {checkedFiles,dirtyFiles}=this.store.sampleState();this.events.projectFlushed(null,requestId,true,dirtyFiles,checkedFiles);return;}
    // Do not trust debounced notifications: take a fresh snapshot of every
    // editable model, tagged with this request, before granting close/save.
    const checkedFiles=this.store.editableProjectIds(),dirtyFiles:string[]=[];
    let ok=true;
    for(const id of checkedFiles){const d=this.store.snapshot(id);if(!d||d.tooLarge){ok=false;this.events.projectDirty(projectId,id,true);this.events.projectDraftTooLarge(projectId,id);continue;}
      if(d.dirty)dirtyFiles.push(id);this.events.projectDraft(projectId,id,d.text,d.dirty,requestId);this.pendingDrafts.delete(id);
    }
    this.events.projectFlushed(projectId,requestId,ok,dirtyFiles,checkedFiles);
  }
  unlockProject(projectId:string|null){
    if(this.projectId!==projectId)return false;
    if(!this.locked)return true; // A refused IME flush never changed options.
    this.locked=false;
    const readOnly=!this.store.editable(this.active);
    this.editor.updateOptions({readOnly,domReadOnly:readOnly});
    return true;
  }
  releaseSample(file:string){if(this.projectId!==null)return;if(this.active===file){this.editor.setModel(null);this.active='';}this.store.releaseSample(file);}
  savedProject(projectId:string,fileId:string,text:string){if(this.projectId!==projectId)return;this.store.saved(fileId,text);this.pendingDrafts.add(fileId);this.scheduleDrafts();}
  releaseProject(projectId:string,fileId:string){
    if(this.projectId!==projectId)return;
    if(this.active===fileId){this.cancelView();this.editor.setModel(null);this.active='';}
    this.store.releaseProject(projectId,fileId);
    this.pendingDrafts.delete(fileId);
  }
  sidebarEdit(projectId:string,fileId:string,text:string,expected?:string){
    if(this.disposed||this.locked||this.isComposing()||this.projectId!==projectId||this.active!==fileId||!this.store.editable(fileId))return false;
    const model=this.editor.getModel(),selection=this.editor.getSelection();if(!model||!selection)return false;
    const current=model.getValue(monaco.editor.EndOfLinePreference.LF);
    if(expected!==undefined&&current!==expected)return false;
    const start=model.getOffsetAt(selection.getStartPosition()),end=model.getOffsetAt(selection.getEndPosition());
    const raw=model.getValue(),next=expected!==undefined?text:raw.slice(0,start)+text+raw.slice(end);
    const normalized=next.replace(/\r\n/g,'\n');
    if(normalized.length>=16*1048576||/[\x00-\x08\x0b\x0d-\x1f]/.test(normalized)||new TextEncoder().encode(normalized).byteLength>=16*1048576)return false;
    let lines=1,length=0;for(let i=0;i<normalized.length;i++){if(normalized.charCodeAt(i)===10){lines++;length=0;}else length++;if(lines>200000||length>100000)return false;}
    this.editor.pushUndoStop();
    const ok=this.editor.executeEdits('sidebar',[{range:expected!==undefined?model.getFullModelRange():selection,text,forceMoveMarkers:true}]);
    this.editor.pushUndoStop();if(ok)this.editor.focus();return ok;
  }
  selectProject(projectId:string,fileId:string,view?:ViewPosition,line?:number,column?:number,endLine?:number,endColumn?:number){if(this.projectId===projectId)this.select({file:fileId,view,line,column,endLine,endColumn});}
  selectSample(selection:EditorSelection){if(this.projectId===null)this.select(selection);}
  private cancelView(){
    this.pendingView=null;
    if(this.viewFrame!==undefined){window.cancelAnimationFrame(this.viewFrame);this.viewFrame=undefined;}
  }
  private layoutVisible(){
    if(this.disposed||!this.editor.getModel())return;
    const width=this.element.clientWidth,height=this.element.clientHeight;
    if(width>0&&height>0)this.editor.layout({width,height});
  }
  private scheduleView(){
    if(this.disposed||!this.pendingView||this.viewFrame!==undefined)return;
    // The iframe may be display:none while the first document is loaded.
    // Restore only after its real viewport exists and the model is laid out.
    if(this.element.clientWidth<=0||this.element.clientHeight<=0)return;
    this.viewFrame=window.requestAnimationFrame(()=>{
      this.viewFrame=undefined;
      const pending=this.pendingView;
      if(!pending||this.disposed)return;
      if(this.active!==pending.file||this.editor.getModel()!==pending.model){this.cancelView();return;}
      const width=this.element.clientWidth,height=this.element.clientHeight;
      if(width<=0||height<=0)return;
      this.editor.layout({width,height});
      const v=pending.view,model=pending.model;
      const line=Math.max(1,Math.min(model.getLineCount(),v.line-this.store.startLine(pending.file)+1));
      this.editor.setPosition({lineNumber:line,column:Math.min(v.column,model.getLineMaxColumn(line))});
      this.editor.setScrollPosition({scrollTop:v.scrollTop,scrollLeft:v.scrollLeft},monaco.editor.ScrollType.Immediate);
      this.editor.render(true);
      this.pendingView=null;
      const position=this.editor.getPosition();
      if(position)this.events.position(pending.file,position.lineNumber+this.store.startLine(pending.file)-1,position.column,this.editor.getScrollTop(),this.editor.getScrollLeft());
    });
  }
  select(selection: EditorSelection) {
    if (this.disposed) return;
    if (this.composing) { this.pending = selection; return; }
    const model = this.store.get(selection.file);
    if(this.active!==selection.file||this.editor.getModel()!==model||selection.line!==undefined)this.cancelView();
    if(model&&selection.view&&selection.line===undefined){this.cancelView();this.pendingView={file:selection.file,model,view:selection.view};}
    if (this.active !== selection.file || this.editor.getModel() !== model) {
      if (this.active && this.editor.getModel()) this.store.setView(this.active, this.editor.saveViewState());
      this.active = model ? selection.file : '';
      const paged=this.store.page(selection.file)>=0,start=this.store.startLine(selection.file);
      const readOnly=this.locked||(this.projectId!==null&&!this.store.editable(selection.file));
      this.editor.updateOptions({readOnly,domReadOnly:readOnly,wordWrap:paged?'off':editorOptions.wordWrap,folding:paged?false:editorOptions.folding,matchBrackets:paged?'never':editorOptions.matchBrackets,
        lineNumbers:paged?(n:number)=>String(start+n-1):'on',selectionHighlight:paged?false:monaco.editor.EditorOptions.selectionHighlight.defaultValue,occurrencesHighlight:paged?'off':monaco.editor.EditorOptions.occurrencesHighlight.defaultValue,
        stopRenderingLineAfter:paged?-1:monaco.editor.EditorOptions.stopRenderingLineAfter.defaultValue});
      this.editor.setModel(model);
      if (model) {
        const view = this.store.getView(selection.file);
        if (view) this.editor.restoreViewState(view);
      }
    }
    if (!model) return;
    if (!this.workerChecked) {
      this.workerChecked = true;
      try { this.cleanups.push(startEditorWorkerCheck()); }
      catch { this.events.worker('failed'); }
    }
    if(this.pendingView)this.scheduleView();else this.layoutVisible();
    if (selection.line !== undefined) {
      const line = Math.max(1, Math.min(model.getLineCount(), Math.trunc(selection.line)-this.store.startLine(this.active)+1));
      const column=Math.max(1,Math.min(model.getLineMaxColumn(line),selection.column??1));
      if(selection.endLine!==undefined&&selection.endColumn!==undefined&&this.store.page(this.active)<0){
        const endLine=Math.max(line,Math.min(model.getLineCount(),selection.endLine)),endColumn=Math.max(1,Math.min(model.getLineMaxColumn(endLine),selection.endColumn));
        this.editor.setSelection(new monaco.Selection(line,column,endLine,endColumn));
      }else this.editor.setPosition({lineNumber:line,column});
      this.editor.revealLineInCenterIfOutsideViewport(line);
    }
    const position = this.editor.getPosition();
    if (position && !this.pendingView) this.events.position(this.active, position.lineNumber+this.store.startLine(this.active)-1, position.column,this.editor.getScrollTop(),this.editor.getScrollLeft());
  }
  layout() { if (!this.disposed) this.editor.layout(); }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if(this.debounce!==undefined)window.clearTimeout(this.debounce);if(this.maxDelay!==undefined)window.clearTimeout(this.maxDelay);
    for (const disposable of this.disposables) disposable.dispose();
    for (const cleanup of this.cleanups) cleanup();
    this.editor.setModel(null);
    this.editor.dispose();
    this.store.dispose();
  }
}
