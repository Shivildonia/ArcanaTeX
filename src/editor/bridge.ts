import { SAMPLE_FILES } from '../ui/sample';
import type {ViewPosition} from '../../electron/sessionTypes';
import type { WorkerState } from './monaco';
import { LARGE_FILE_BYTES,PAGE_BYTES,MAX_FILE_BYTES } from '../../electron/projectLimits';

export const UI_ORIGIN = 'arcanatex://ui';
export const EDITOR_ORIGIN = 'arcanatex://editor';
export const EDITOR_URL = EDITOR_ORIGIN + '/editor.html';

export type UiMessage = { kind: 'hello' } | { kind: 'select'; file: string; line?: number }
  | { kind:'begin-project'; projectId:string }
  | { kind:'load-project'; projectId:string; fileId:string; text:string; language:'tex'|'bib'|'plain'; page:number;startLine:number;editable?:boolean;recovered?:string }
  | { kind:'saved-project'; projectId:string;fileId:string;text:string }
  | { kind:'flush-project';projectId:string|null;requestId:string;lock?:boolean }
  | { kind:'unlock-project';projectId:string|null;requestId:string }
  | { kind:'release-sample';file:string }
  | { kind:'release-project'; projectId:string;fileId:string }
  | { kind:'sidebar-edit';projectId:string;fileId:string;requestId:string;text:string;expected?:string }
  | { kind:'select-project'; projectId:string; fileId:string;view?:ViewPosition;line?:number;column?:number;endLine?:number;endColumn?:number };
export type EditorMessage =
  | { kind:'sidebar-edited';projectId:string;requestId:string;ok:boolean }
  | { kind: 'ready' }
  | { kind: 'position'; file: string; line: number; column: number;scrollTop?:number;scrollLeft?:number }
  | { kind: 'dirty'; file: string; dirty: boolean }
  | { kind: 'worker'; state: WorkerState }
  | { kind: 'save-unavailable' }
  | { kind:'project-dirty';projectId:string;fileId:string;dirty:boolean }
  | { kind:'project-draft';projectId:string;fileId:string;text:string;dirty:boolean;requestId?:string }
  | { kind:'project-draft-too-large';projectId:string;fileId:string }
  | { kind:'project-flushed';projectId:string|null;requestId:string;ok:boolean;dirtyFiles:string[];checkedFiles:string[] }
  | { kind:'project-unlocked';projectId:string|null;requestId:string }
  | { kind:'project-save';projectId:string }
  | { kind: 'initialization-failed' };

const sampleNames = new Set(SAMPLE_FILES.filter(file => file.text !== undefined && file.kind !== 'image').map(file => file.name));
type RecordValue = Record<string, unknown>;
function object(value: unknown): RecordValue | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : null;
}
function only(value: RecordValue, names: string[]): boolean {
  return Object.keys(value).every(key => names.includes(key));
}
function sampleName(value: unknown): value is string {
  return typeof value === 'string' && sampleNames.has(value);
}
export function opaqueId(value:unknown):value is string {return typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);}
function fileIds(value:unknown,projectId:string|null):value is string[]{
  return Array.isArray(value)&&value.length<=(projectId===null?sampleNames.size:32)&&new Set(value).size===value.length&&value.every(projectId===null?sampleName:opaqueId);
}
function coordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_FILE_BYTES+1;
}
function scroll(v:unknown):v is number{return typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1e9;}
function view(v:unknown):ViewPosition|undefined{const x=object(v);return x&&only(x,['line','column','scrollTop','scrollLeft'])&&coordinate(x.line)&&coordinate(x.column)&&scroll(x.scrollTop)&&scroll(x.scrollLeft)?{line:x.line,column:x.column,scrollTop:x.scrollTop,scrollLeft:x.scrollLeft}:undefined;}
export function parseUiMessage(input: unknown): UiMessage | null {
  const v = object(input);
  if (v?.kind === 'hello' && only(v, ['kind'])) return { kind: 'hello' };
  if(v?.kind==='begin-project'&&only(v,['kind','projectId'])&&opaqueId(v.projectId))return {kind:'begin-project',projectId:v.projectId};
  if(v?.kind==='load-project'&&only(v,['kind','projectId','fileId','text','language','page','startLine','editable','recovered'])&&opaqueId(v.projectId)&&opaqueId(v.fileId)&&typeof v.page==='number'&&Number.isSafeInteger(v.page)&&v.page>=-1&&v.page<=MAX_FILE_BYTES&&coordinate(v.startLine)&&typeof v.text==='string'&&v.text.length<=(v.page===-1?LARGE_FILE_BYTES-1:PAGE_BYTES)&&(v.language==='tex'||v.language==='bib'||v.language==='plain')&&(v.editable===undefined||typeof v.editable==='boolean')&&(v.recovered===undefined||(v.editable===true&&typeof v.recovered==='string'&&v.recovered.length<LARGE_FILE_BYTES)))return {kind:'load-project',projectId:v.projectId,fileId:v.fileId,text:v.text,language:v.language,page:v.page,startLine:v.startLine,editable:v.page===-1&&v.editable===true,recovered:v.recovered as string|undefined};
  if(v?.kind==='saved-project'&&only(v,['kind','projectId','fileId','text'])&&opaqueId(v.projectId)&&opaqueId(v.fileId)&&typeof v.text==='string'&&v.text.length<LARGE_FILE_BYTES)return {kind:'saved-project',projectId:v.projectId,fileId:v.fileId,text:v.text};
  if(v?.kind==='flush-project'&&only(v,['kind','projectId','requestId','lock'])&&(v.projectId===null||opaqueId(v.projectId))&&opaqueId(v.requestId)&&(v.lock===undefined||typeof v.lock==='boolean'))return {kind:'flush-project',projectId:v.projectId,requestId:v.requestId,lock:v.lock===true};
  if(v?.kind==='unlock-project'&&only(v,['kind','projectId','requestId'])&&(v.projectId===null||opaqueId(v.projectId))&&opaqueId(v.requestId))return {kind:'unlock-project',projectId:v.projectId,requestId:v.requestId};
  if(v?.kind==='release-sample'&&only(v,['kind','file'])&&sampleName(v.file))return {kind:'release-sample',file:v.file};
  if(v?.kind==='release-project'&&only(v,['kind','projectId','fileId'])&&opaqueId(v.projectId)&&opaqueId(v.fileId))return {kind:'release-project',projectId:v.projectId,fileId:v.fileId};
  if(v?.kind==='sidebar-edit'&&only(v,['kind','projectId','fileId','requestId','text','expected'])&&opaqueId(v.projectId)&&opaqueId(v.fileId)&&opaqueId(v.requestId)&&typeof v.text==='string'&&v.text.length<(v.expected===undefined?65536:LARGE_FILE_BYTES)&&(v.expected===undefined||typeof v.expected==='string'&&v.expected.length<LARGE_FILE_BYTES))return {kind:'sidebar-edit',projectId:v.projectId,fileId:v.fileId,requestId:v.requestId,text:v.text,expected:v.expected as string|undefined};
  if(v?.kind==='select-project'&&only(v,['kind','projectId','fileId','view','line','column','endLine','endColumn'])&&opaqueId(v.projectId)&&(v.fileId===''||opaqueId(v.fileId))&&(v.view===undefined||view(v.view))&&[v.line,v.column,v.endLine,v.endColumn].every(x=>x===undefined||coordinate(x)))return {kind:'select-project',projectId:v.projectId,fileId:v.fileId,view:view(v.view),line:v.line as number|undefined,column:v.column as number|undefined,endLine:v.endLine as number|undefined,endColumn:v.endColumn as number|undefined};
  if (!v || v.kind !== 'select' || !only(v, ['kind','file','line'])) return null;
  if (v.file !== '' && !sampleName(v.file)) return null;
  if (v.line !== undefined && !coordinate(v.line)) return null;
  return { kind: 'select', file: v.file, ...(v.line !== undefined ? { line: v.line } : {}) };
}
export function parseEditorMessage(input: unknown): EditorMessage | null {
  const v = object(input);
  if (!v) return null;
  switch(v.kind) {
    case 'sidebar-edited':return only(v,['kind','projectId','requestId','ok'])&&opaqueId(v.projectId)&&opaqueId(v.requestId)&&typeof v.ok==='boolean'?{kind:v.kind,projectId:v.projectId,requestId:v.requestId,ok:v.ok}:null;
    case 'ready':
    case 'save-unavailable':
    case 'initialization-failed':
      return only(v,['kind']) ? { kind: v.kind } : null;
    case 'position':
      return only(v,['kind','file','line','column','scrollTop','scrollLeft']) && (sampleName(v.file)||opaqueId(v.file)) && coordinate(v.line) && coordinate(v.column) && (v.scrollTop===undefined||scroll(v.scrollTop)) && (v.scrollLeft===undefined||scroll(v.scrollLeft))
        ? { kind: 'position', file: v.file, line: v.line, column: v.column,scrollTop:v.scrollTop as number|undefined,scrollLeft:v.scrollLeft as number|undefined } : null;
    case 'dirty':
      return only(v,['kind','file','dirty']) && sampleName(v.file) && typeof v.dirty === 'boolean'
        ? { kind: 'dirty', file: v.file, dirty: v.dirty } : null;
    case 'project-dirty':return only(v,['kind','projectId','fileId','dirty'])&&opaqueId(v.projectId)&&opaqueId(v.fileId)&&typeof v.dirty==='boolean'?{kind:v.kind,projectId:v.projectId,fileId:v.fileId,dirty:v.dirty}:null;
    case 'project-draft':return only(v,['kind','projectId','fileId','text','dirty','requestId'])&&opaqueId(v.projectId)&&opaqueId(v.fileId)&&typeof v.text==='string'&&v.text.length<LARGE_FILE_BYTES&&typeof v.dirty==='boolean'&&(v.requestId===undefined||opaqueId(v.requestId))?{kind:v.kind,projectId:v.projectId,fileId:v.fileId,text:v.text,dirty:v.dirty,requestId:v.requestId}:null;
    case 'project-draft-too-large':return only(v,['kind','projectId','fileId'])&&opaqueId(v.projectId)&&opaqueId(v.fileId)?{kind:v.kind,projectId:v.projectId,fileId:v.fileId}:null;
    case 'project-flushed':{
      const checked=v.checkedFiles,dirty=v.dirtyFiles;
      return only(v,['kind','projectId','requestId','ok','dirtyFiles','checkedFiles'])&&(v.projectId===null||opaqueId(v.projectId))&&opaqueId(v.requestId)&&typeof v.ok==='boolean'&&fileIds(dirty,v.projectId)&&fileIds(checked,v.projectId)&&dirty.every(id=>checked.includes(id))?{kind:v.kind,projectId:v.projectId,requestId:v.requestId,ok:v.ok,dirtyFiles:dirty,checkedFiles:checked}:null;
    }
    case 'project-save':return only(v,['kind','projectId'])&&opaqueId(v.projectId)?{kind:v.kind,projectId:v.projectId}:null;
    case 'project-unlocked':return only(v,['kind','projectId','requestId'])&&(v.projectId===null||opaqueId(v.projectId))&&opaqueId(v.requestId)?{kind:v.kind,projectId:v.projectId,requestId:v.requestId}:null;
    case 'worker':
      return only(v,['kind','state']) && (v.state === 'waiting' || v.state === 'starting' || v.state === 'ready' || v.state === 'failed')
        ? { kind: 'worker', state: v.state } : null;
    default: return null;
  }
}
