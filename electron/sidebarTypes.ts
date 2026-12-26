export type SidebarSource={id:string;relative:string;text:string};
export type SidebarLocation={id:string;line:number;column:number;endLine:number;endColumn:number;excerpt:string};
export type Heading=SidebarLocation&{title:string;level:number;starred:boolean;kind:string};
export type Reference=SidebarLocation&{key:string};
export type BibEntry=SidebarLocation&{key:string;type:string;title:string;author:string;year:string;venue:string};
export type TelemetryCounts={characters:number;figures:number;tables:number;references:number;chapters:number;commaWide:number;periodWide:number;commaJapanese:number;periodJapanese:number};
export type DocumentTelemetry={main:string|null;counts:TelemetryCounts|null;uncertain:string[]};
export type SidebarAnalysis={headings:Heading[];images:Reference[];citations:Reference[];bibliography:BibEntry[];warnings:string[];main:string|null;telemetry:DocumentTelemetry};
export type SearchOptions={query:string;regex:boolean;caseSensitive:boolean;wholeWord:boolean;extension:string;active?:string;replacement?:string};
export type SearchHit=SidebarLocation&{matched:string;replacement?:string};
export type SearchResult={hits:SearchHit[];truncated:boolean;replacementText?:string;expected?:string};
export type SidebarJob={kind:'analyze';files:SidebarSource[];main:string;telemetryMain?:string}|{kind:'search';files:SidebarSource[];options:SearchOptions};
export type SidebarResult={ok:true;value:SidebarAnalysis|SearchResult}|{ok:false;error:string};
export type SidebarImage={bytes:Uint8Array;mime:string;width:number;height:number};
export type SidebarEdit={projectId:string;fileId:string;requestId:string;text:string;expected?:string};

