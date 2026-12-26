import { presetConfig, type Preset } from './buildPlan';
// Only complete, recognized declarative configurations; no evaluation of rc.
// No unknown commands, interpolation, extra flags, duplicate keys or ignored lines.
export function approvedRc(text:string):{preset:'platex'|'uplatex';config:string}{
  if(typeof text!=='string'||text.length>8192||text.includes('\0'))throw Error('RC_TOO_LARGE');
  const values=new Map<string,string>();
  for(const raw of text.replace(/^\uFEFF/,'').split(/\r?\n/)){
    const line=raw.trim();if(!line||line.startsWith('#'))continue;
    const m=/^\$(latex|bibtex|dvipdf|makeindex|pdf_mode)\s*=\s*(?:'([^'\\\r\n]*)'|"([^"\\$`\r\n]*)"|(3))\s*;\s*(?:#.*)?$/.exec(line);
    if(!m||values.has(m[1]))throw Error('RC_UNSUPPORTED_DECLARATION');
    if(m[1]==='pdf_mode'&&m[4]!=='3')throw Error('RC_UNSUPPORTED_VALUE');
    if(m[1]!=='pdf_mode'&&m[4])throw Error('RC_UNSUPPORTED_VALUE');
    values.set(m[1],m[2]??m[3]??m[4]);
  }
  const preset:Preset=values.get('latex')==='platex'?'platex':values.get('latex')==='uplatex'?'uplatex':(()=>{throw Error('RC_UNSUPPORTED_ENGINE')})();
  const expected=new Map([['latex',preset],['bibtex',preset==='platex'?'pbibtex':'upbibtex'],['dvipdf','dvipdfmx %O -o %D %S'],['makeindex',preset==='platex'?'mendex -U %O -o %D %S':'upmendex %O -o %D %S'],['pdf_mode','3']]);
  if(values.size!==expected.size||[...expected].some(([key,value])=>values.get(key)!==value))throw Error('RC_UNSUPPORTED_VALUE');
  return {preset,config:presetConfig(preset)};
}
