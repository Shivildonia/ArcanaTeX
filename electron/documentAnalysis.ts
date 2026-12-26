// Static, local analysis of caller-provided text snapshots. TeX macros are
// never executed. No filesystem or network access; unknowns are explicit.
export type Located={file:string;line:number};
export type OutlineItem=Located&{level:'chapter'|'section'|'subsection'|'subsubsection';title:string};
export type KeyUse=Located&{key:string};
export type ImageUse=Located&{name:string;commented:boolean};
export type BibliographyEntry=Located&{key:string;title:string;author:string;year:string};
export type Counts={characters:number;figures:number;tables:number;references:number;chapters:number;sections:number;subsections:number;equations:number;commaWide:number;periodWide:number;commaJapanese:number;periodJapanese:number};
export type Analysis={counts:Counts;outline:OutlineItem[];labels:KeyUse[];references:KeyUse[];citations:KeyUse[];bibliography:BibliographyEntry[];images:ImageUse[];included:string[];uncertain:string[];duplicateLabels:string[];undefinedLabels:string[];duplicateCitations:string[];undefinedCitations:string[]};
const blank=():Counts=>({characters:0,figures:0,tables:0,references:0,chapters:0,sections:0,subsections:0,equations:0,commaWide:0,periodWide:0,commaJapanese:0,periodJapanese:0});
const LOCATED_LIMIT=3000;
const levels=new Set(['chapter','section','subsection','subsubsection']);
const figures=new Set(['figure','figure*']),tables=new Set(['table','table*','longtable']),equations=new Set(['equation','equation*','align','align*','gather','gather*','multline','multline*','eqnarray','eqnarray*','displaymath','math']);
const verbatim=new Set(['verbatim','verbatim*','Verbatim','lstlisting','minted','comment']);
const visibleGroups=new Set(['textbf','textit','texttt','emph','underline','textnormal','textrm','textsf','textsc','textmd','textup','caption','footnote','title','author','paragraph','subparagraph']);
const structural=new Set(['documentclass','usepackage','RequirePackage','bibliographystyle','pagestyle','thispagestyle','setlength','addtolength','setcounter','addtocounter','newpage','clearpage','cleardoublepage','noindent','centering','raggedright','raggedleft','maketitle','tableofcontents','listoffigures','listoftables','protect','relax','par','item','hspace','vspace','label','index','url','graphicspath','hline','cline','toprule','midrule','bottomrule','small','footnotesize','large','Large','normalsize','appendix','frontmatter','mainmatter','backmatter','endhead','endfirsthead','endfoot','endlastfoot']);
const refCommands=new Set(['ref','pageref','eqref','autoref','cref','Cref','nameref','vref']);
const citeCommands=new Set(['cite','citep','citet','citealt','citealp','parencite','textcite','autocite','nocite','Cite','Citep','Citet']);
const white=(c:string|undefined)=>c!==undefined&&/\s/u.test(c);
function skipSpace(s:string,i:number){while(i<s.length&&white(s[i]))i++;return i;}
function group(s:string,i:number,open='{',close='}'):{value:string;end:number}|null{
  i=skipSpace(s,i);if(s[i]!==open)return null;let n=1,brace=0;
  for(let j=i+1;j<s.length;j++){
    if(s[j]==='\\'){j++;continue;}
    if(open==='['){if(s[j]==='{')brace++;else if(s[j]==='}')brace--;if(brace>0)continue;}
    if(s[j]===open)n++;else if(s[j]===close&&--n===0)return {value:s.slice(i+1,j),end:j+1};
  }return null;
}
function args(s:string,i:number){
  i=skipSpace(s,i);if(s[i]==='*')i++;
  while(true){const opt=group(s,i,'[',']');if(!opt)break;i=opt.end;}
  return group(s,i);
}
function lineMap(s:string){const starts=[0];for(let i=0;i<s.length;i++)if(s[i]==='\n')starts.push(i+1);return (at:number)=>{let lo=0,hi=starts.length;while(lo+1<hi){const m=(lo+hi)>>1;if(starts[m]<=at)lo=m;else hi=m;}return lo+1;};}
function stripComments(text:string,file:string,images:ImageUse[]):string{
  // Split without losing offsets or line numbering; verbatim and \verb are
  // consumed before interpreting percent signs.
  const pieces:string[]=[];let start=0,i=0;const line=lineMap(text);
  while(i<text.length){
    if(text[i]==='\\'){
      const code=/^\\([A-Za-z@]+)/.exec(text.slice(i,i+64));
      if(code?.[1]==='verb'){let p=i+code[0].length;if(text[p]==='*')p++;const delimiter=text[p];if(delimiter&&!white(delimiter)){const end=text.indexOf(delimiter,p+1);if(end>=0){i=end+1;continue;}}}
      if(code?.[1]==='begin'){const g=args(text,i+code[0].length);if(g&&verbatim.has(g.value)){const end=text.indexOf('\\end{'+g.value+'}',g.end);i=end<0?text.length:end+g.value.length+6;continue;}}
      i+=code?code[0].length:2;continue;
    }
    if(text[i]==='%'){
      const end=text.indexOf('\n',i),last=end<0?text.length:end;const comment=text.slice(i,last);
      // Commented candidates are separate from active ones and not executed.
      for(const match of comment.matchAll(/\\includegraphics\*?(?:\s*\[[^\]\r\n]*\])?\s*\{([^{}\r\n]+)\}/g)){if(images.length>=LOCATED_LIMIT)break;images.push({file,line:line(i),name:match[1].trim(),commented:true});}
      pieces.push(text.slice(start,i),' '.repeat(last-i));start=last;i=last;continue;
    }i++;
  }pieces.push(text.slice(start));return pieces.join('');
}
function staticPath(value:string):string|null{
  const s=value.trim();return s&&s.length<=1024&&!/[\\{}$:#%\x00-\x1f]/.test(s)&&!s.startsWith('/')&&s.split('/').every(p=>p!==''&&p!=='.'&&p!=='..')?s:null;
}
const parent=(file:string)=>file.includes('/')?file.slice(0,file.lastIndexOf('/')+1):'';
function keys(value:string){return value.split(',').map(s=>s.trim()).filter(Boolean);}
function plainGroup(text:string){return text.replace(/\\[A-Za-z@]+\*?/g,'').replace(/[{}]/g,'').trim();}
function duplicates(values:KeyUse[]){const seen=new Set<string>(),dups=new Set<string>();for(const {key} of values){if(seen.has(key))dups.add(key);seen.add(key);}return [...dups];}
function missing(used:KeyUse[],defined:KeyUse[]){const all=new Set(defined.map(v=>v.key));return [...new Set(used.map(v=>v.key).filter(k=>!all.has(k)&&k!=='*'))];}

export function parseBibliography(file:string,source:string):{entries:BibliographyEntry[];uncertain:boolean}{
  const s=stripComments(source,file,[]),line=lineMap(s),entries:BibliographyEntry[]=[];let uncertain=false,i=0;
  while(i<s.length){
    if(entries.length>=LOCATED_LIMIT){uncertain=true;break;}
    const start=s.indexOf('@',i);if(start<0)break;i=start+1;
    const type=/^[A-Za-z]+/.exec(s.slice(i,i+64));if(!type){uncertain=true;continue;}i+=type[0].length;
    i=skipSpace(s,i);const open=s[i];if(open!=='{'&&open!=='('){uncertain=true;continue;}
    // BibTeX permits parentheses inside braced field values and quoted text.
    const startBody=i+1;let stack=0,quoted=false,escaped=false,end=-1;
    for(let p=startBody;p<s.length;p++){
      const c=s[p];if(escaped){escaped=false;continue;}if(c==='\\'){escaped=true;continue;}
      if(c==='"'&&stack===0){quoted=!quoted;continue;}if(quoted)continue;
      if(c==='{' )stack++;else if(c==='}'&&stack>0)stack--;else if(stack===0&&c===(open==='{'?'}':')')){end=p;break;}
    }
    if(end<0){uncertain=true;break;}i=end+1;
    const kind=type[0].toLowerCase();if(kind==='comment'||kind==='preamble'||kind==='string'){if(kind!=='comment')uncertain=true;continue;}
    const body=s.slice(startBody,end),comma=body.indexOf(',');if(comma<0){uncertain=true;continue;}
    const key=body.slice(0,comma).trim();if(!key){uncertain=true;continue;}
    const fields:Record<string,string>={};let p=comma+1;
    while(p<body.length){
      while(p<body.length&&(/[\s,]/u.test(body[p])))p++;
      if(p>=body.length)break;const field=/^[A-Za-z][A-Za-z0-9_-]*/.exec(body.slice(p,p+64));if(!field){uncertain=true;break;}p=skipSpace(body,p+field[0].length);if(body[p]!=='='){uncertain=true;break;}p=skipSpace(body,p+1);
      let value='';if(body[p]==='{'){const g=group(body,p);if(!g){uncertain=true;break;}value=g.value;p=g.end;}
      else if(body[p]==='"'){let q=p+1,depth=0;while(q<body.length){if(body[q]==='\\'){q+=2;continue;}if(body[q]==='{')depth++;else if(body[q]==='}')depth--;else if(body[q]==='"'&&depth===0)break;q++;}if(q>=body.length){uncertain=true;break;}value=body.slice(p+1,q);p=q+1;}
      else {const q=body.indexOf(',',p);const at=q<0?body.length:q;value=body.slice(p,at).trim();if(!/^\d+$/.test(value))uncertain=true;p=at;}
      fields[field[0].toLowerCase()]=plainGroup(value);p=skipSpace(body,p);if(p<body.length&&body[p]!==','){uncertain=true;break;}
    }
    entries.push({file,line:line(start),key,title:fields.title??'',author:fields.author??'',year:fields.year??''});
  }return {entries,uncertain};
}

export function analyzeDocuments(main:string,sources:ReadonlyMap<string,string>):Analysis{
  const counts=blank(),outline:OutlineItem[]=[],labels:KeyUse[]=[],references:KeyUse[]=[],citations:KeyUse[]=[],bibliography:BibliographyEntry[]=[],images:ImageUse[]=[],included:string[]=[],uncertain=new Set<string>();
  const visited=new Set<string>(),stack=new Set<string>(),bibFiles=new Set<string>();
  const paths=new Map([...sources.keys()].map(file=>[file.toLowerCase(),file]));
  const find=(value:string,from:string,extension:string)=>{const p=staticPath(value.trim().replace(/^\.\//,''));if(!p)return null;const name=p.toLowerCase().endsWith(extension)?p:p+extension;return paths.get(name.toLowerCase())??paths.get((parent(from)+name).toLowerCase())??null;};
  let body=false,started=false,ended=false,bibDepth=0,tableDepth=0;
  const envStack:string[]=[];
  const literalKey=(k:string)=>!!k&&k!=='*'&&!/[\\{}$#%\s]/u.test(k);
  const add=<T>(list:T[],item:T)=>{if(list.length<LOCATED_LIMIT)list.push(item);else uncertain.add('result-limit');};
  const defs=new Set(['newcommand','renewcommand','providecommand','DeclareRobustCommand','def','gdef','edef','xdef','newenvironment','renewenvironment']);
  const noArg=new Set(['newpage','clearpage','cleardoublepage','noindent','centering','raggedright','raggedleft','maketitle','tableofcontents','listoffigures','listoftables','protect','relax','par','hline','toprule','midrule','bottomrule','small','footnotesize','large','Large','normalsize','appendix','frontmatter','mainmatter','backmatter','endhead','endfirsthead','endfoot','endlastfoot']);
  // Only bounded static source snapshots; all uncertain constructs are disclosed.
  function scan(file:string,depth:number){
    if(depth>32||stack.has(file)){uncertain.add('include-cycle-or-depth');return;}
    if(visited.has(file)){uncertain.add('repeated-include');return;}
    const raw=sources.get(file);if(raw===undefined||raw.length>=16*1048576){uncertain.add('missing-or-large-source');return;}
    visited.add(file);stack.add(file);included.push(file);
    const s=stripComments(raw,file,images),line=lineMap(s);
    function walk(begin:number,limit:number,nesting:number){
    if(nesting>32){uncertain.add('group-depth');return;}
    let i=begin;
    while(i<limit&&!ended){
      const c=s[i];
      const visible=body&&!bibDepth;
      if(c==='$'){const token=s[i+1]==='$'?'$$':'$';let p=i+token.length;while(p<limit){if(s[p]==='\\'){p+=2;continue;}if(s.startsWith(token,p))break;p++;}if(visible&&token==='$$')counts.equations++;if(p>=limit)uncertain.add('unclosed-math');i=Math.min(limit,p+token.length);continue;}
      if(c!=='\\'){if(visible&&!/[\s{}~&]/u.test(c)){counts.characters++;if(c==='，')counts.commaWide++;else if(c==='．')counts.periodWide++;else if(c==='、')counts.commaJapanese++;else if(c==='。')counts.periodJapanese++;if(c.charCodeAt(0)>=0xd800&&c.charCodeAt(0)<=0xdbff&&s.charCodeAt(i+1)>=0xdc00&&s.charCodeAt(i+1)<=0xdfff)i++;}i++;continue;}
      const loc={file,line:line(i)},start=i;
      const cmd=/^\\([A-Za-z@]+|[^\r\n])/u.exec(s.slice(i,i+128));if(!cmd){i++;continue;}const name=cmd[1];i+=cmd[0].length;const g=args(s,i);
      if(name==='%'||name==='&'||name==='#'||name==='_'||name==='$'||name==='{'||name==='}') {if(visible)counts.characters++;continue;}
      if(name==='\\'){i=group(s,i,'[',']')?.end??i;continue;}
      if(name==='['||name==='('){const end=s.indexOf(name==='['?'\\]':'\\)',i);if(body&&name==='[')counts.equations++;if(end<0){uncertain.add('unclosed-math');break;}i=end+2;continue;}
      if(name==='verb'){let p=i;if(s[p]==='*')p++;const delimiter=s[p];const end=delimiter?s.indexOf(delimiter,p+1):-1;if(end<0){uncertain.add('unclosed-verbatim');break;}i=end+1;continue;}
      if(name==='begin'&&g){
        i=g.end;const env=g.value.trim();if(env==='document'){body=true;started=true;continue;}
        if(verbatim.has(env)||equations.has(env)||env==='math'){
          if(body&&equations.has(env))counts.equations++;
          const endToken='\\end{'+env+'}',end=s.indexOf(endToken,i);if(end<0){uncertain.add('unclosed-environment');break;}i=end+endToken.length;continue;
        }
        envStack.push(env);
        if(visible){if(figures.has(env))counts.figures++;if(tables.has(env)&&!tableDepth)counts.tables++;}
        if(tables.has(env))tableDepth++;
        if(env==='thebibliography'){bibDepth++;const size=args(s,i);if(size)i=size.end;continue;}
        const option=group(s,i,'[',']');if(option)i=option.end;
        if(['tabular','tabular*','tabularx','array','longtable','minipage'].includes(env)){
          const cols=args(s,i);if(cols)i=cols.end;else uncertain.add('environment-argument');
          if(env==='tabular*'||env==='tabularx'){const spec=args(s,i);if(spec)i=spec.end;else uncertain.add('environment-argument');}
        }else if(!figures.has(env)&&!tables.has(env)&&!['itemize','enumerate','description','quote','quotation','abstract','center','flushleft','flushright','titlepage'].includes(env))uncertain.add('unknown-environment');
        continue;
      }
      if(name==='end'&&g){i=g.end;const env=g.value.trim();if(env==='document'){body=false;ended=true;continue;}if(envStack.pop()!==env)uncertain.add('environment-mismatch');if(tables.has(env))tableDepth=Math.max(0,tableDepth-1);if(env==='thebibliography')bibDepth=Math.max(0,bibDepth-1);continue;}
      if((name==='input'||name==='include')&&g){const child=find(g.value,file,'.tex');if(child)scan(child,depth+1);else uncertain.add('unresolved-input');i=g.end;continue;}
      if((name==='bibliography'||name==='addbibresource')&&g){for(const key of keys(g.value)){const bib=find(key,file,'.bib');if(bib)bibFiles.add(bib);else uncertain.add('unresolved-bibliography');}i=g.end;continue;}
      if(name==='bibitem'&&g){const key=g.value.trim();if(bibDepth&&literalKey(key))add(bibliography,{...loc,key,title:'',author:'',year:''});else uncertain.add('invalid-bibitem');i=g.end;continue;}
      if(name==='label'&&g){add(labels,{...loc,key:g.value.trim()});i=g.end;continue;}
      if(refCommands.has(name)&&g){for(const key of keys(g.value))add(references,{...loc,key});i=g.end;continue;}
      if(citeCommands.has(name)&&g){if(visible&&name!=='nocite')for(const key of keys(g.value)){if(literalKey(key))add(citations,{...loc,key});else uncertain.add('dynamic-citation');}i=g.end;continue;}
      if(name==='includegraphics'&&g){add(images,{...loc,name:g.value.trim(),commented:false});if(!staticPath(g.value))uncertain.add('dynamic-image-path');i=g.end;continue;}
      if(levels.has(name)&&g){if(visible){add(outline,{...loc,level:name as OutlineItem['level'],title:plainGroup(g.value)});if(name==='chapter')counts.chapters++;if(name==='section')counts.sections++;if(name==='subsection')counts.subsections++;walk(g.end-g.value.length-1,g.end-1,nesting+1);}i=g.end;continue;}
      if((visibleGroups.has(name)||name==='part')&&g){if(visible)walk(g.end-g.value.length-1,g.end-1,nesting+1);i=g.end;continue;}
      if(name==='captionof'&&g){const content=args(s,g.end);if(content){if(visible)walk(content.end-content.value.length-1,content.end-1,nesting+1);i=content.end;}else uncertain.add('caption-argument');continue;}
      if(defs.has(name)){uncertain.add('macro-definition');let p=i;if(/^([gex]?def)$/.test(name)){const b=s.indexOf('{',p);if(b>=0)p=group(s,b)?.end??limit;}else{p=skipSpace(s,p);if(s[p]==='*')p++;const first=group(s,p);if(first)p=first.end;else{const m=/^\s*\\[A-Za-z@]+/.exec(s.slice(p,p+128));if(m)p+=m[0].length;}for(let n=0;n<2;n++){const opt=group(s,p,'[',']');if(opt)p=opt.end;}const block=group(s,p);if(block)p=block.end;else p=limit;if(name.endsWith('environment'))p=group(s,p)?.end??limit;}i=p;continue;}
      if(/^if/.test(name)){uncertain.add('conditional');const re=/\\(if[A-Za-z@]*|fi)\b/g;re.lastIndex=i;let depth=1,m:RegExpExecArray|null;while((m=re.exec(s))&&m.index<limit){if(m[1]==='fi'){if(!--depth)break;}else depth++;}i=depth?limit:re.lastIndex;continue;}
      if(name==='href'&&g){const content=args(s,g.end);if(content){if(visible)walk(content.end-content.value.length-1,content.end-1,nesting+1);i=content.end;}else uncertain.add('href-argument');continue;}
      if(structural.has(name)){if(!noArg.has(name)&&g)i=g.end;if(['setlength','addtolength','setcounter','addtocounter'].includes(name)&&g)i=args(s,i)?.end??i;continue;}
      if(name.length>1){uncertain.add('dynamic-or-unknown-command');if(g)i=g.end;}
      if(i<=start)i=start+1;
    }}
    walk(0,s.length,0);
    stack.delete(file);
  }
  scan(main,0);
  if(!started||!ended||envStack.length)uncertain.add('document-boundary');
  for(const file of bibFiles){const value=sources.get(file);if(value!==undefined){const parsed=parseBibliography(file,value);for(const entry of parsed.entries)add(bibliography,entry);if(parsed.uncertain)uncertain.add('bibtex-expression-or-malformed');}}
  const defined=new Set(bibliography.map(v=>v.key));counts.references=new Set(citations.map(v=>v.key).filter(k=>defined.has(k))).size;
  if(duplicates(bibliography).length)uncertain.add('duplicate-bibliography-key');
  if(missing(citations,bibliography).length)uncertain.add('undefined-citation');
  return {counts,outline,labels,references,citations,bibliography,images,included,uncertain:[...uncertain],duplicateLabels:duplicates(labels),undefinedLabels:missing(references,labels),duplicateCitations:duplicates(bibliography),undefinedCitations:missing(citations,bibliography)};
}

export type SuccessfulBaseline={counts:Counts;pages:number};
export function telemetryDelta(current:Counts,latest:SuccessfulBaseline|null,previous:SuccessfulBaseline|null,edited:boolean){
  const base=edited?latest:previous;const delta:Record<string,number|null>={};
  for(const k of Object.keys(current) as (keyof Counts)[])delta[k]=base?current[k]-base.counts[k]:null;
  delta.pages=latest&&previous?latest.pages-previous.pages:null;
  return {basis:base?(edited?'editing':'build'):'none',delta};
}
