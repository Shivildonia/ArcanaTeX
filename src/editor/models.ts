import { monaco, configureMonaco } from './monaco';
import { BIBTEX_LANGUAGE, LATEX_LANGUAGE } from './latexLanguage';
import { SAMPLE_FILES } from '../ui/sample';
import type { SampleFile } from '../ui/types';
import { LARGE_FILE_BYTES } from '../../electron/projectLimits';

type ModelEntry = {
  model: monaco.editor.ITextModel;
  initialText: string;
  viewState: monaco.editor.ICodeEditorViewState | null;
  disposable: monaco.IDisposable;
  page?:number;
  startLine?:number;
  editable?:boolean;
};
// Only fixed bundled sample documents; never access the real filesystem.
export class SampleModels {
  private readonly entries = new Map<string, ModelEntry>();
  private readonly listeners = new Set<(name: string, dirty: boolean) => void>();
  private projectId:string|null=null;
  constructor() { configureMonaco(); }
  beginProject(id:string){if(this.projectId===id)return true;if(this.projectId!==null)return false;this.clearModels();this.projectId=id;return true;}
  loadProject(projectId:string,fileId:string,text:string,language:'tex'|'bib'|'plain',page:number,startLine:number,editable=false,recovered?:string,changed?:()=>void){
    if(this.projectId!==projectId||this.entries.get(fileId)?.page===page)return;
    this.releaseProject(projectId,fileId);
    if(this.entries.size>=32)return;
    const uri=monaco.Uri.from({scheme:'arcanatex-project',path:'/'+projectId+'/'+fileId+(page>=0?'/page-'+page:'')});
    const model=monaco.editor.createModel(text,page>=0?'plaintext':language==='tex'?LATEX_LANGUAGE:language==='bib'?BIBTEX_LANGUAGE:'plaintext',uri);
    const initialText=editable?model.getValue(monaco.editor.EndOfLinePreference.LF):'';
    const disposable=editable&&changed?model.onDidChangeContent(changed):{dispose(){}};
    this.entries.set(fileId,{model,initialText,viewState:null,disposable,page,startLine,editable});
    if(editable&&recovered!==undefined)model.pushEditOperations([],[{range:model.getFullModelRange(),text:recovered}],()=>null);
  }
  editable(name:string){return this.projectId===null||this.entries.get(name)?.editable===true;}
  editableProjectIds(){return [...this.entries].filter(([,e])=>e.editable).map(([id])=>id);}
  sampleState(){const checkedFiles=[...this.entries.keys()];return {checkedFiles,dirtyFiles:checkedFiles.filter(id=>{const e=this.entries.get(id)!;return e.model.getValue()!==e.initialText;})};}
  releaseSample(name:string){if(this.projectId!==null)return;const e=this.entries.get(name);if(e){e.disposable.dispose();e.model.dispose();this.entries.delete(name);for(const listener of this.listeners)listener(name,false);}}
  snapshot(name:string){
    const e=this.entries.get(name);if(!e?.editable)return null;
    // Reject an over-limit draft before materializing a huge string. Never
    // truncate or replace the model; its unsaved contents stay in the editor.
    if(e.model.getValueLength(monaco.editor.EndOfLinePreference.LF)>=LARGE_FILE_BYTES)return {tooLarge:true} as const;
    const text=e.model.getValue(monaco.editor.EndOfLinePreference.LF);
    if(new TextEncoder().encode(text).byteLength>=LARGE_FILE_BYTES)return {tooLarge:true} as const;
    return {tooLarge:false,text,dirty:text!==e.initialText} as const;
  }
  saved(name:string,text:string){const e=this.entries.get(name);if(e?.editable)e.initialText=text.replace(/\r\n/g,'\n');}
  page(name:string){return this.entries.get(name)?.page??-1;}
  startLine(name:string){return this.entries.get(name)?.startLine??1;}
  releaseProject(projectId:string,fileId:string){
    if(this.projectId!==projectId)return;
    const entry=this.entries.get(fileId);if(entry){entry.disposable.dispose();entry.model.dispose();this.entries.delete(fileId);}
  }
  private language(file: SampleFile): string {
    return file.kind === 'tex' ? LATEX_LANGUAGE : file.kind === 'bib' ? BIBTEX_LANGUAGE : 'plaintext';
  }
  get(name: string): monaco.editor.ITextModel | null {
    if(this.projectId!==null)return this.entries.get(name)?.model??null;
    const source = SAMPLE_FILES.find(file => file.name === name);
    if (!source || source.text === undefined || source.kind === 'image') return null;
    const existing = this.entries.get(name);
    if (existing) return existing.model;
    const uri = monaco.Uri.from({ scheme: 'arcanatex-sample', path: '/' + name });
    const model = monaco.editor.createModel(source.text, this.language(source), uri);
    const initialText = model.getValue();
    const disposable = model.onDidChangeContent(() => {
      const dirty = model.getValue() !== initialText;
      for (const listener of this.listeners) listener(name, dirty);
    });
    this.entries.set(name, { model, initialText, viewState: null, disposable });
    return model;
  }
  observe(listener: (name: string, dirty: boolean) => void): () => void {
    this.listeners.add(listener);
    for (const [name, { model, initialText }] of this.entries) listener(name, model.getValue() !== initialText);
    return () => { this.listeners.delete(listener); };
  }
  getView(name: string) { return this.entries.get(name)?.viewState ?? null; }
  setView(name: string, viewState: monaco.editor.ICodeEditorViewState | null) {
    const entry = this.entries.get(name);
    if (entry) entry.viewState = viewState;
  }
  private clearModels(){
    for (const entry of this.entries.values()) { entry.disposable.dispose(); entry.model.dispose(); }
    this.entries.clear();
  }
  dispose() {
    this.clearModels();
    this.listeners.clear();
  }
}
