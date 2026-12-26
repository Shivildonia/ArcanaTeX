import type {BuildView} from '../../electron/buildTypes';
import type {TelemetryView} from '../project/useProjectAnalysis';
import {Icon,IconButton} from './Icon';
const cards=[['characters','本文文字数（推定）','file'],['pages','PDFページ数','layers'],['figures','図の数','image'],['tables','表の数','table'],['references','引用済み参考文献数','quote'],['chapters','章の数','book'],['commaWide','全角コンマ（，）','quote'],['periodWide','全角ピリオド（．）','quote'],['commaJapanese','読点（、）','quote'],['periodJapanese','句点（。）','quote']] as const;
const names:Record<TelemetryView['status'],string>={unknown:'未集計',updating:'集計中',complete:'集計済み',partial:'不完全な集計',error:'集計失敗'};
export function DocumentTelemetry({view,build,collapse}:{view:TelemetryView;build:BuildView|null;collapse:()=>void}){
  const pages=build?.lastGood?.pages;const verifiedPages=typeof pages==='number'&&Number.isSafeInteger(pages)&&pages>0&&!build?.lastGood?.partial?pages:null;
  const counts=view.document?.counts;
  const main=view.document?.main;
  const note=view.status==='partial'?'一部未解析・不明な記述あり。表示値は暫定値です。':view.status==='unknown'?'メインTeXを特定できない、または未集計です。':view.status==='updating'?'更新中。表示中の本文統計は前回値です。':view.status==='error'?'解析に失敗しました。サイドバーから再取得できます。':'本文は静的解析による推定値です。';
  return <section className="telemetry telemetry-sidebar panel" data-telemetry-status={view.status} aria-label="文書統計">
    <div className="telemetry-heading"><h2><span/>DOCUMENT TELEMETRY</h2><small>{names[view.status]}</small><IconButton icon="collapse" label="統計を折りたたむ" onClick={collapse}/></div>
    <div className="stats-grid">{cards.map(([key,label,icon])=>{const value=key==='pages'?verifiedPages:counts?.[key];const stale=key!=='pages'&&value!=null&&view.status==='updating';const partial=key!=='pages'&&value!=null&&view.status==='partial';return <div className="stat-card" key={key} data-telemetry-field={key} data-telemetry-quality={key==='pages'?(value==null?'unknown':'verified'):value==null?'unknown':stale?'stale':partial?'partial':'estimated'} title={key==='pages'?'最後に正常検証されたPDFのページ数':stale?'前回集計値（更新中）':partial?'未解析部分のある暫定値':label}><Icon name={icon} size={25}/><div className="stat-data"><span>{label}</span><div className="stat-number">{value==null?'—':value.toLocaleString('ja-JP')}{(stale||partial)&&<small className="neutral">{stale?'旧':'暫定'}</small>}</div></div></div>;})}</div>
    {counts&&(counts.commaJapanese>0||counts.periodJapanese>0)&&<small className="punctuation-warning" role="status">「、」「。」が含まれています。本文の句読点を確認してください。</small>}
    <div className="stat-footer telemetry-status" role="status" title={[main,view.reason,...(view.document?.uncertain??[])].filter(Boolean).join(' / ')}><span>{names[view.status]}：{note}</span><span>PDF：最終正常版{main?' ／ '+main:''}</span></div>
  </section>;
}
