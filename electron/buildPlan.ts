// Pure build policy. A plan is not permission to run TeX: the caller must
// first validate a fresh isolated snapshot and obtain project/rc trust.
export type Preset='platex'|'uplatex'|'pdflatex'|'lualatex'|'xelatex'|'trusted-rc';
export type EscapeMode='restricted'|'strict';
export type BuildStatus='SUCCESS'|'WARNING'|'PARTIAL'|'FAILED'|'CANCELLED'|'DRAFT'|'DRAFT_WARNING';
export type BuildOptions={preset:Preset;mode:EscapeMode;main:string;rc?:string;stopOnError?:boolean;force?:boolean;draft?:boolean};
export const TEX_BIN='C:\\texlive\\2026\\bin\\windows';
const safeComponent=(s:string)=>s.length>0&&s.length<=255&&!/^[.-]|[. ]$|[\\/:*?"<>|\x00-\x1f\x7f]/.test(s)&&!(/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(s));
export function validMain(s:string){return typeof s==='string'&&s.length<=1024&&s.toLowerCase().endsWith('.tex')&&s.split('/').every(part=>safeComponent(part)&&/^[\p{L}\p{N}_ .-]+$/u.test(part));}
// Generated configurations contain only constant application-owned commands.
// The pinned tex bin directory must be first and verified by the caller.
export function presetConfig(preset:Preset){
  if(preset==='platex')return "$latex = 'platex';\n$bibtex = 'pbibtex';\n$dvipdf = 'dvipdfmx %O -o %D %S';\n$makeindex = 'mendex -U %O -o %D %S';\n$pdf_mode = 3;\n";
  if(preset==='uplatex')return "$latex = 'uplatex';\n$bibtex = 'upbibtex';\n$dvipdf = 'dvipdfmx %O -o %D %S';\n$makeindex = 'upmendex %O -o %D %S';\n$pdf_mode = 3;\n";
  if(preset==='pdflatex'||preset==='lualatex'||preset==='xelatex')return '';
  throw Error('RC_REQUIRES_TRUST');
}
export function buildArguments(options:BuildOptions):string[]{
  if(!validMain(options.main)||!['restricted','strict'].includes(options.mode))throw Error('INVALID_BUILD_REQUEST');
  const args=['-norc'];
  if(options.draft&&!['platex','uplatex'].includes(options.preset))throw Error('DRAFT_UNSUPPORTED');
  if(options.preset==='platex'||options.preset==='uplatex')args.push('-r','arcanatex-generated.latexmkrc',...(options.draft?['-dvi','-pdf-']:['-pdfdvi']));
  else if(options.preset==='pdflatex')args.push('-pdf');
  else if(options.preset==='lualatex')args.push('-lualatex');
  else if(options.preset==='xelatex')args.push('-xelatex');
  else if(options.preset==='trusted-rc'&&options.rc==='arcanatex-generated.latexmkrc')args.push('-r',options.rc,'-pdfdvi');
  else throw Error('INVALID_BUILD_REQUEST');
  if(options.force)args.push('-g');
  if(options.stopOnError)args.push('-halt-on-error');
  else args.push('-f');
  args.push('-latexoption='+(options.mode==='restricted'?'-shell-restricted':'-no-shell-escape'),'-interaction=nonstopmode','-file-line-error','-synctex=1',options.main);
  return args;
}
export type BuildDiagnostic={severity:'warning'|'error';message:string;file?:string;line?:number};
export function parseBuildLog(log:string,knownFiles:ReadonlySet<string>,snapshotPrefix:string):BuildDiagnostic[]{
  const result:BuildDiagnostic[]=[];
  const normalizedPrefix=snapshotPrefix.replace(/\\/g,'/').replace(/\/$/,'')+'/';
  const seen=new Set<string>();
  for(const row of log.split(/\r?\n/)){
    const line=row.trim();let item:BuildDiagnostic|undefined;
    const match=/^(.+?\.(?:tex|sty|cls|bib|bst)):(\d+):\s*(.+)$/i.exec(line);
    if(match){
      let file=match[1].replace(/\\/g,'/').replace(/^\.\//,'');
      if(file.toLowerCase().startsWith(normalizedPrefix.toLowerCase()))file=file.slice(normalizedPrefix.length);
      const n=Number(match[2]);const known=knownFiles.has(file)&&Number.isSafeInteger(n)&&n>0;
      item={severity:/\bwarning\b/i.test(match[3])?'warning':'error',message:match[3],...(known?{file,line:n}:{})};
    }else if(/^!\s|^LaTeX Error:|^Package .+ Error:|^Emergency stop\./i.test(line))item={severity:'error',message:line};
    else if(/^(?:LaTeX(?: Font)?|Package .+|Class .+) Warning:|^(?:Over|Under)full \\[hv]box/i.test(line))item={severity:'warning',message:line};
    if(item){const key=JSON.stringify(item);if(!seen.has(key)){seen.add(key);result.push(item);}if(result.length>=10000)break;}
  }
  return result;
}
// PDF validation is supplied by the local PDF.js parser after a newly created
// build-specific file is opened. A signature or an old file is insufficient.
export function classifyBuild(exitCode:number|null,diagnostics:BuildDiagnostic[],newPdfValid:boolean,cancelled:boolean):BuildStatus{
  if(cancelled)return 'CANCELLED';
  const error=exitCode!==0||diagnostics.some(d=>d.severity==='error');
  if(!newPdfValid)return 'FAILED';
  if(error)return 'PARTIAL';
  return diagnostics.some(d=>d.severity==='warning')?'WARNING':'SUCCESS';
}
