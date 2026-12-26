import type { ProjectInfo,ProjectEntry } from './projectTypes';
import type { EscapeMode } from './buildPlan';
export type ViewPosition={line:number;column:number;scrollTop:number;scrollLeft:number};
export type PdfPosition={page:number;fraction:number;zoom:number|'width'|'page'};
export type SessionInput={tabs:{id:string;view?:ViewPosition}[];active:string;compiler:string;escape:EscapeMode;pdf:PdfPosition};
export type RestoredSession={info:ProjectInfo;children:Record<string,ProjectEntry[]>;tabs:{id:string;view?:ViewPosition}[];active:string;compiler:string;escape:EscapeMode;pdf:PdfPosition};
export type SessionAPI={restore():Promise<RestoredSession|null>;save(projectId:string,value:SessionInput):Promise<boolean>;clear():Promise<boolean>};
