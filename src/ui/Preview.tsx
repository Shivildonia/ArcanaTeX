import type {TelemetryView} from '../project/useProjectAnalysis';
import { PdfPanel } from './PdfPanel';
import type {BuildView,PdfJump} from '../../electron/buildTypes';
import type {PdfPosition} from '../../electron/sessionTypes';
import { useState } from 'react';
import { Icon, IconButton } from './Icon';
import { clamp } from './types';
import type { Layout } from './types';
const PAGES = [
  { title: '第 1 章　はじめに', sub: '1.1　目的', intro: '本書はArcanaTeXの画面確認を目的として作成したサンプル文書である。実際の論文や個人情報は含まれていない。', body: 'LaTeX文書は、文書全体の構成とそれぞれの章の内容を分けて管理することができる。' },
  { title: '第 2 章　文書構造の基礎', sub: '2.1　文書の構成', intro: '本章では、LaTeX文書を構成する基本的な要素と、それらの関係について説明する。章や節の構成を整理することで、文書全体の見通しがよくなり、参照や更新を行いやすくなる。', body: 'LaTeXでは、文書の構造をコマンドで指定する。本文の記述と組版の設定を分離し、章や節、図表、参考文献を体系的に管理することができる。' },
  { title: '第 3 章　まとめ', sub: '3.1　今後の確認', intro: '本書では、LaTeX文書の構成と図表の配置について説明した。', body: '今後は実際のコンパイル結果に基づいて、ページ表示や参照の管理を行う。' },
];
function Diagram() {
  return <div className="paper-diagram" aria-label="文書構成の図"><div className="diagram-step"><div className="diagram-sheet"><i/><i/><i/><i/></div><b>TeXソース</b><small>本文・設定</small></div><span className="diagram-arrow">→</span><div className="diagram-step"><div className="diagram-stack"><i/><i/><i/></div><b>文書構造</b><small>章・節・図表</small></div><span className="diagram-arrow">→</span><div className="diagram-step"><div className="diagram-process">TeX<br/>Live</div><b>組版</b><small>コンパイル</small></div><span className="diagram-arrow">→</span><div className="diagram-step"><div className="diagram-sheet pdf"><i/><i/><i/></div><b>PDF</b><small>出力文書</small></div></div>;
}
function Paper({ page, zoom }: { page: number; zoom: number }) {
  const content = PAGES[page - 1];
  return <article className="paper" style={{ width: (96 * zoom / 100) + '%' }} aria-label={'PDF表示見本 '+page+'ページ'}>
    <div className="paper-inner">
      <h3>{content.title}</h3><p>{content.intro}</p>
      <h4>{content.sub}</h4><p>{content.body}</p>
      <Diagram/><p className="caption">図 {page}.1　LaTeX文書の構成例</p>
      <h4>{page}.2　図表の配置</h4><p>図表にラベルを付与することで、文書内から容易に参照できる。これは表示確認用の架空の文章である。</p>
      <div className="paper-footer">{page}</div>
    </div>
  </article>;
}
export function Preview({ layout, toggle, resize, collapse,localMode=false,build=null,telemetry={status:'unknown',document:null},pdfPosition={page:1,fraction:0,zoom:'width'},onPdfPosition=()=>{},onValidated=()=>{},sourceRevision=0,buildRevisions=new Map<string,number>(),onSeparate,onInverse,jumpRequest }: { layout: Layout; toggle: (key: 'pdf' | 'telemetry') => void; resize: (delta: number) => void; collapse: () => void;localMode?:boolean;build?:BuildView|null;telemetry?:TelemetryView;pdfPosition?:PdfPosition;onPdfPosition?:(p:PdfPosition)=>void;onValidated?:(b:BuildView)=>void;sourceRevision?:number;buildRevisions?:ReadonlyMap<string,number>;onSeparate?:()=>void;onInverse?:(id:string,page:number,x:number,y:number)=>void;jumpRequest?:PdfJump|null }) {
  const [page, setPage] = useState(2);
  const [zoom, setZoom] = useState(100);
  const [pageInput, setPageInput] = useState('2');
  const changePage = (v: number) => { const next = clamp(Math.floor(v),1,PAGES.length); setPage(next); setPageInput(String(next)); };
  if(localMode)return <aside className="preview-column" aria-label="PDFプレビュー">
    <PdfPanel build={build} onSeparate={onSeparate} onInverse={onInverse} jumpRequest={jumpRequest} sourceRevision={sourceRevision} buildRevisions={buildRevisions} position={pdfPosition} onPosition={onPdfPosition} onValidated={onValidated} collapse={collapse} toggle={()=>toggle('pdf')} visible={layout.pdf} style={{flex:1}}/>
    {!layout.pdf&&<button className="collapsed-panel panel" onClick={()=>toggle('pdf')}><Icon name="expand" size={17}/> PDF プレビューを表示</button>}
  </aside>;
  return <aside className="preview-column" aria-label="PDFプレビュー">
    {layout.pdf ? <section className="pdf-panel panel" style={{flex:1}}>
      <div className="pdf-toolbar"><div className="pdf-title"><h2>PDF プレビュー</h2><span>表示見本</span></div>
        <div className="pdf-controls"><IconButton icon="chevronLeft" label="前の見本ページ" onClick={() => changePage(page-1)} disabled={page===1}/><input aria-label="見本ページ番号" className="page-input" value={pageInput} onChange={e => setPageInput(e.target.value.replace(/[^0-9]/g,''))} onBlur={() => changePage(Number(pageInput)||page)} onKeyDown={e => {if(e.key==='Enter'){changePage(Number(pageInput)||page);e.currentTarget.blur();}}}/><span className="page-total">/ {PAGES.length}</span><IconButton icon="chevronRight" label="次の見本ページ" onClick={() => changePage(page+1)} disabled={page === PAGES.length}/><span className="control-divider"/><IconButton icon="minus" label="縮小" onClick={() => setZoom(z=>clamp(z-25,50,175))}/><select aria-label="拡大率" value={zoom} onChange={e=>setZoom(Number(e.target.value))}>{[50,75,100,125,150,175].map(z=><option key={z} value={z}>{z}%</option>)}</select><IconButton icon="plus" label="拡大" onClick={() => setZoom(z=>clamp(z+25,50,175))}/><IconButton icon="fit" label="幅に合わせる" onClick={() => setZoom(100)}/><IconButton icon="external" label="PDF別窓（未実装）" disabled/><IconButton icon="collapse" label="PDFを折りたたむ" onClick={() => toggle('pdf')}/><IconButton icon="preview" label="右側パネルを折りたたむ" onClick={collapse}/></div>
      </div><div className="pdf-scroll" key={page}><Paper page={page} zoom={zoom}/></div>
    </section> : <button className="collapsed-panel panel" onClick={()=>toggle('pdf')}><Icon name="expand" size={17}/> PDF プレビューを表示</button>}
  </aside>;
}
