import type {SidebarSource,SidebarLocation,Heading,Reference,BibEntry,SidebarAnalysis,SearchOptions,SearchResult,SearchHit} from './sidebarTypes';
import {analyzeDocuments} from './documentAnalysis';
const LIMIT=3000;
function locator(f:SidebarSource){
  const lines=[0];for(let i=0;i<f.text.length;i++)if(f.text[i]==='\n')lines.push(i+1);
  function coord(n:number){let a=0,b=lines.length;while(a+1<b){const m=(a+b)>>1;if(lines[m]<=n)a=m;else b=m;}return {line:a+1,column:n-lines[a]+1};}
  return (start:number,end=start):SidebarLocation=>{const a=coord(start),b=coord(end);return {id:f.id,...a,endLine:b.line,endColumn:b.column,excerpt:f.text.slice(Math.max(lines[a.line-1],start-60),Math.min(lines[a.line]??f.text.length,start+180)).trimEnd()};};
}
type Group={value:string;end:number};
function group(s:string,start:number,open='{',close='}'):Group|null{
  while(/\s/.test(s[start]??'')&&start<s.length)start++;
  if(s[start]!==open)return null;
  let depth=1,brace=0;
  for(let i=start+1;i<s.length;i++){if(s[i]==='\\'){i++;continue;}if(open==='['){if(s[i]==='{')brace++;else if(s[i]==='}')brace--;if(brace>0)continue;}if(s[i]===open)depth++;else if(s[i]===close&&!--depth)return {value:s.slice(start+1,i),end:i+1};}
  return null;
}
// Keep original UTF-16 offsets: replace ignored ranges with spaces, preserve newlines.
export function maskTex(s:string):string{
  const re= /\\(?:verb\*?([^\sA-Za-z@])|begin\s*\{(verbatim\*?|Verbatim|lstlisting|minted|comment)\}|[a-zA-Z@]+|[\s\S])|%[^\n]*/g;
  let out='',last=0,m:RegExpExecArray|null;
  while((m=re.exec(s))){let end=re.lastIndex,mask=m[0][0]==='%';
    if(m[1]){const n=s.indexOf(m[1],end),nl=s.indexOf('\n',end);end=n>=0&&(nl<0||n<nl)?n+1:nl<0?s.length:nl;mask=true;}
    if(m[2]){const closing='\\end{'+m[2]+'}',n=s.indexOf(closing,end);end=n<0?s.length:n+closing.length;mask=true;}
    if(mask){out+=s.slice(last,m.index)+s.slice(m.index,end).replace(/[^\n]/g,' ');last=end;re.lastIndex=end;}
  }
  return out+s.slice(last);
}
const levels=['part','chapter','section','subsection','subsubsection','paragraph'];
type Event={heading:Heading}|{include:string};
function parseTex(f:SidebarSource){
  const s=maskTex(f.text),loc=locator(f),events:Event[]=[],images:Reference[]=[],citations:Reference[]=[],bibliography:BibEntry[]=[];
  const re=/\\(?:([A-Za-z@]+)(\*)?|[\s\S])/g; let m:RegExpExecArray|null,uncertain=false;
  while((m=re.exec(s))){const cmd=m[1];if(!cmd)continue;let p=re.lastIndex;
    if(/^(newcommand|renewcommand|providecommand|DeclareRobustCommand|def|gdef|edef|xdef|if.*|else|fi|graphicspath)$/.test(cmd)){uncertain=true;
      if(/^(newcommand|renewcommand|providecommand|DeclareRobustCommand)$/.test(cmd)){const a=group(s,p);if(a)p=a.end;else {const c=/^\s*\\[A-Za-z@]+/.exec(s.slice(p));if(c)p+=c[0].length;}for(let n=0;n<2;n++){const g=group(s,p,'[',']');if(g)p=g.end;}const body=group(s,p);if(body)re.lastIndex=body.end;}
      else if(/^(def|gdef|edef|xdef)$/.test(cmd)){const n=s.indexOf('{',p);if(n>=0){const b=group(s,n);if(b)re.lastIndex=b.end;}}
      continue;}
    const level=levels.indexOf(cmd);
    if(level<0&&!/^(input|include|includegraphics|cite[a-zA-Z]*|nocite|bibitem)$/.test(cmd))continue;
    for(let n=0;n<2;n++){const g=group(s,p,'[',']');if(!g)break;p=g.end;}
    const g=group(s,p);if(!g){uncertain=true;continue;}re.lastIndex=g.end;
    const value=g.value.trim(),where=loc(m.index,g.end);
    if(level>=0&&events.length<LIMIT)events.push({heading:{...where,title:value.slice(0,500),level,starred:!!m[2],kind:cmd}});
    else if((cmd==='input'||cmd==='include')&&events.length<LIMIT)events.push({include:value});
    else if(cmd==='includegraphics'&&images.length<LIMIT)images.push({...where,key:value});
    else if(cmd==='bibitem'&&bibliography.length<LIMIT)bibliography.push({...where,key:value,type:'bibitem',title:'',author:'',year:'',venue:''});
    else if(/^cite|^nocite$/.test(cmd))for(const key of value.split(',').map(x=>x.trim()).filter(Boolean))if(citations.length<LIMIT)citations.push({...where,key});
  }
  return {events,images,citations,bibliography,uncertain,documentClass:/\\documentclass\b/.test(s)};
}
export function parseBib(f:SidebarSource):BibEntry[]{
  const s=f.text,loc=locator(f),out:BibEntry[]=[];let i=0;
  while(i<s.length&&out.length<LIMIT){if(s[i]==='%'){const n=s.indexOf('\n',i);i=n<0?s.length:n+1;continue;}if(s[i]!=='@'){i++;continue;}
    const m=/^@([a-zA-Z]+)\s*([({])/.exec(s.slice(i,i+100));if(!m){i++;continue;}
    const start=i,open=m[2],close=open==='{'?'}':')';i+=m[0].length;
    let braces=0,quoted=false,end=i;
    for(;end<s.length;end++){const c=s[end];if(c==='\\'){end++;continue;}if(c==='"'&&braces===0)quoted=!quoted;if(!quoted){if(c==='{')braces++;else if(c==='}'&&braces>0)braces--;else if(c===close&&braces===0)break;}}
    if(end===s.length)break;const chunk=s.slice(i,end);i=end+1;
    if(/^(string|preamble|comment)$/i.test(m[1]))continue;
    const comma=chunk.indexOf(',');if(comma<1)continue;const key=chunk.slice(0,comma).trim();if(!key||key.length>512)continue;
    const fields:Record<string,string>={};let p=comma+1;
    while(p<chunk.length){const field=/^[\s,]*([a-zA-Z][\w-]*)\s*=\s*/.exec(chunk.slice(p));if(!field)break;p+=field[0].length;let value='',g:Group|null=null;
      if(chunk[p]==='{')g=group(chunk,p);
      else if(chunk[p]==='"'){let n=p+1,depth=0;for(;n<chunk.length;n++){if(chunk[n]==='\\'){n++;continue;}if(chunk[n]==='{')depth++;else if(chunk[n]==='}')depth--;else if(chunk[n]==='"'&&depth===0)break;}if(n<chunk.length)g={value:chunk.slice(p+1,n),end:n+1};}
      if(g){value=g.value;p=g.end;}else{const n=chunk.indexOf(',',p);value=chunk.slice(p,n<0?chunk.length:n).trim();p=n<0?chunk.length:n;}
      // Macro expansion and concatenation intentionally not interpreted.
      fields[field[1].toLowerCase()]=value.slice(0,1500);
      if(/^\s*#/.test(chunk.slice(p))){const n=chunk.indexOf(',',p);p=n<0?chunk.length:n;}
    }
    out.push({...loc(start,end+1),key,type:m[1],title:fields.title??'',author:fields.author??'',year:fields.year??'',venue:fields.journal??fields.booktitle??''});
  }return out;
}
export function analyze(files:SidebarSource[],main:string,telemetryMain=main):SidebarAnalysis{
  const tex=files.filter(f=>/\.tex$/i.test(f.relative)),byPath=new Map(tex.map(f=>[f.relative.replace(/\\/g,'/').toLowerCase(),f]));
  const parsed=new Map(tex.map(f=>[f.id,parseTex(f)]));
  const mainDoc=tex.find(f=>f.id===main||f.relative===main)||tex.find(f=>parsed.get(f.id)!.documentClass)||tex.find(f=>/(^|\/)main\.tex$/i.test(f.relative))||tex[0];
  const headings:Heading[]=[],images:Reference[]=[],citations:Reference[]=[],bibliography:BibEntry[]=[],warnings=new Set<string>();
  const seen=new Set<string>(),stack=new Set<string>();
  function visit(f:SidebarSource,depth:number){if(depth>32||stack.has(f.id)){warnings.add('循環参照または深すぎる参照があります。');return;}if(seen.has(f.id)){warnings.add('同じファイルの再参照は省略しました。');return;}seen.add(f.id);stack.add(f.id);
    for(const event of parsed.get(f.id)!.events){if('heading'in event){if(headings.length<LIMIT)headings.push(event.heading);continue;}
      let ref=event.include.replace(/\\/g,'/');if(/[:{}#]|(^|\/)\.\.(\/|$)|^\//.test(ref)){warnings.add('動的・範囲外の参照は解析できません。');continue;}ref=ref.replace(/^\.\//,'');if(!/\.tex$/i.test(ref))ref+='.tex';
      const dir=f.relative.slice(0,f.relative.lastIndexOf('/')+1),child=byPath.get(ref.toLowerCase())??byPath.get((dir+ref).toLowerCase());if(child)visit(child,depth+1);else warnings.add('見つからない参照先: '+ref.slice(0,200));if(warnings.size>80)break;}
    stack.delete(f.id);
  }
  if(mainDoc)visit(mainDoc,0);
  for(const f of tex){const p=parsed.get(f.id)!;images.push(...p.images.slice(0,Math.max(0,LIMIT-images.length)));citations.push(...p.citations.slice(0,Math.max(0,LIMIT-citations.length)));bibliography.push(...p.bibliography.slice(0,Math.max(0,LIMIT-bibliography.length)));if(p.uncertain)warnings.add('マクロ・条件分岐・動的パスは展開しません。参照や構成の判定は推定です。');}
  for(const f of files.filter(f=>/\.bib$/i.test(f.relative)))bibliography.push(...parseBib(f).slice(0,Math.max(0,LIMIT-bibliography.length)));
  if([headings,images,citations,bibliography].some(a=>a.length>=LIMIT))warnings.add('解析結果上限に達しました。');
  // The outline's user-selectable root is independent of the actual build root.
  // Never guess from the active tab or choose the first of multiple documents.
  const explicit=tex.find(f=>f.id===telemetryMain||f.relative===telemetryMain);
  const candidates=tex.filter(f=>parsed.get(f.id)!.documentClass);
  const telemetryRoot=telemetryMain?explicit:tex.find(f=>f.relative.toLowerCase()==='main.tex')??(candidates.length===1?candidates[0]:undefined);
  const doc=telemetryRoot?analyzeDocuments(telemetryRoot.relative,new Map(files.filter(f=>/\.(tex|bib)$/i.test(f.relative)).map(f=>[f.relative,f.text]))):null;
  const telemetry={main:telemetryRoot?.relative??null,counts:doc?{characters:doc.counts.characters,figures:doc.counts.figures,tables:doc.counts.tables,references:doc.counts.references,chapters:doc.counts.chapters,commaWide:doc.counts.commaWide,periodWide:doc.counts.periodWide,commaJapanese:doc.counts.commaJapanese,periodJapanese:doc.counts.periodJapanese}:null,uncertain:doc?.uncertain??['main-unresolved']};
  return {headings,images,citations,bibliography,warnings:[...warnings],main:mainDoc?.id??null,telemetry};
}
export function search(files:SidebarSource[],o:SearchOptions):SearchResult{
  if(!o.query)return {hits:[],truncated:false};
  const raw=o.regex?o.query:o.query.replace(/[.*+?^\${}()|[\]\\]/g,'\\$&');
  const re=new RegExp(raw,'gu'+(o.caseSensitive?'':'i')),hits:SearchHit[]=[];
  let truncated=false,replacementText:string|undefined,expected:string|undefined;
  const word=(s:string)=>/[\p{L}\p{N}\p{M}_]/u.test(s);
  for(const f of files){if(o.active&&f.id!==o.active||o.extension&&!f.relative.toLowerCase().endsWith(o.extension))continue;const loc=locator(f);re.lastIndex=0;
    let m:RegExpExecArray|null,last=0,pieces:string[]=[];while((m=re.exec(f.text))){const start=m.index,end=start+m[0].length;if(!m[0].length){re.lastIndex+=f.text.codePointAt(start)!>0xffff?2:1;continue;}
      if(o.wholeWord&&(word(f.text.slice(Math.max(0,start-2),start).match(/.$/u)?.[0]??'')||word(String.fromCodePoint(f.text.codePointAt(end)??32))))continue;
      if(hits.length>=1000){truncated=true;break;}
      const matched=m[0];if(matched.length>4096){truncated=true;break;}
      hits.push({...loc(start,end),matched,...(o.replacement!==undefined?{replacement:o.replacement}:{})});
      if(o.replacement!==undefined&&o.active){pieces.push(f.text.slice(last,start),o.replacement);last=end;}
    }
    if(o.replacement!==undefined&&o.active&&!truncated){pieces.push(f.text.slice(last));replacementText=pieces.join('');expected=f.text;if(replacementText.length>=16*1048576){truncated=true;replacementText=expected=undefined;}}
    if(truncated)break;
  }return {hits,truncated,replacementText,expected};
}

