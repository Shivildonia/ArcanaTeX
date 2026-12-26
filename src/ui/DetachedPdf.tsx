import {useEffect,useState} from 'react';
import {PdfPanel,INITIAL_PDF} from './PdfPanel';
import type {BuildView,PdfJump} from '../../electron/buildTypes';
export function DetachedPdf(){const api=window.arcanaDetachedPdf!;const [build,setBuild]=useState<BuildView|null>(null),[position,setPosition]=useState(INITIAL_PDF),[jump,setJump]=useState<PdfJump|null>(null),[notice,setNotice]=useState('');
  useEffect(()=>{let live=true;void api.state().then(b=>{if(live){setBuild(b);if(!b)setNotice('PDFが無効になりました。');}}).catch(()=>{if(live)setNotice('PDFを取得できません。');});const off=api.onJump(setJump);return()=>{live=false;off();};},[]);
  return <div className="detached-pdf">{notice&&<div role="status" className="pdf-error">{notice}</div>}<PdfPanel detached build={build} sourceRevision={0} buildRevisions={new Map()} position={position} onPosition={setPosition} onValidated={()=>{}} collapse={()=>{}} toggle={()=>{}} visible style={{flex:1}} api={api} jumpRequest={jump} onInverse={(id,page,x,y)=>{if(build)void api.inverse(build.projectId,id,page,x,y).then(ok=>setNotice(ok?'':'位置情報が無いか、ソースが変更されています。')).catch(()=>setNotice('位置連携に失敗しました。'));}}/></div>;
}
