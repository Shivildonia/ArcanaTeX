import type { ReactNode } from 'react';
export type IconName = 'logo' | 'folder' | 'folderOpen' | 'file' | 'outline' | 'image' | 'book' | 'search' | 'history' | 'snippet' | 'settings' | 'save' | 'play' | 'upload' | 'download' | 'plus' | 'close' | 'chevronDown' | 'chevronRight' | 'chevronLeft' | 'refresh' | 'list' | 'filePlus' | 'folderPlus' | 'minus' | 'fit' | 'external' | 'layers' | 'table' | 'quote' | 'warning' | 'error' | 'terminal' | 'sidebar' | 'editor' | 'preview' | 'collapse' | 'expand' | 'lock' | 'check' | 'grip';
const paths: Record<IconName, ReactNode> = {
  logo: <g strokeWidth="0.85"><path d="M12 1 1 22h22L12 1Z"/><path d="M8.15 8.35h7.7M12 8.35V22M5.75 12.93h12.5M8.15 8.35 19.65 22M15.85 8.35 4.35 22"/><ellipse cx="12" cy="5.65" rx="2.25" ry="1.35"/><ellipse cx="12" cy="5.65" rx="0.55" ry="1.15" fill="#B477FF" stroke="none"/></g>,
  folder: <path d="M3 7V5h6l2 2h10v13H3V7Z"/>,
  folderOpen: <><path d="M3 19V5h6l2 2h9v4"/><path d="M3 19 7 10h15l-4 9Z"/></>,
  file: <><path d="M5 2h9l5 5v15H5Z"/><path d="M14 2v6h5M8 12h8M8 16h8"/></>,
  outline: <><rect x="9" y="2" width="6" height="5" rx="1"/><path d="M12 7v5M5 12h14M5 12v4M19 12v4"/><rect x="2" y="16" width="6" height="5" rx="1"/><rect x="16" y="16" width="6" height="5" rx="1"/></>,
  image: <><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1.7"/><path d="m3 17 6-6 5 5 3-3 4 4"/></>,
  book: <><path d="M12 5C9 3 5 3 2 5v15c4-2 7-2 10 0 3-2 6-2 10 0V5c-3-2-7-2-10 0ZM12 5v15"/><path d="M5 9h4M5 13h4M15 9h4M15 13h4"/></>,
  search: <><circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/></>,
  history: <><path d="M3 8a9 9 0 1 1 0 8M3 3v5h5M12 7v6l4 2"/></>,
  snippet: <><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 8h1M15 8h1M8 12h1M15 12h1M8 16h1M15 16h1"/></>,
  settings: <><path d="m10 2-.7 3-2 .9-2.6-1.5-2.3 2.3L4 9.3l-.8 2.4L2 12l1.2 2 .8 2.2-1.6 2.5 2.3 2.3 2.6-1.5 2 .9.7 1.6h4l.7-1.6 2-.9 2.6 1.5 2.3-2.3-1.6-2.5.8-2.2L22 12l-1.2-.3-.8-2.4 1.6-2.6-2.3-2.3-2.6 1.5-2-.9L14 2Z"/><circle cx="12" cy="12" r="3"/></>,
  save: <><path d="M4 3h13l3 3v15H4Z"/><path d="M8 3v7h8V3M8 21v-7h8v7"/></>,
  play: <path d="m7 4 14 8-14 8Z" fill="currentColor" stroke="none"/>,
  upload: <><path d="M4 13a5 5 0 0 1 1-10c1.5 0 3 .7 4 2a7 7 0 0 1 13 4c0 3-2 5-5 5"/><path d="M12 22V10m-4 4 4-4 4 4"/></>,
  download: <><path d="M12 2v13m-5-5 5 5 5-5M3 15v6h18v-6"/></>,
  plus: <path d="M12 5v14M5 12h14"/>,
  close: <path d="m6 6 12 12M18 6 6 18"/>,
  chevronDown: <path d="m5 9 7 7 7-7"/>,
  chevronRight: <path d="m9 5 7 7-7 7"/>,
  chevronLeft: <path d="m15 5-7 7 7 7"/>,
  refresh: <><path d="M20 9a8 8 0 0 0-14-4L3 8M3 3v5h5M4 15a8 8 0 0 0 14 4l3-3M21 21v-5h-5"/></>,
  list: <><path d="M8 5h13M8 12h13M8 19h13M3 5h1M3 12h1M3 19h1"/></>,
  filePlus: <><path d="M4 2h11l5 5v8M15 2v6h5M4 2v20h8M17 15v7M13.5 18.5h7"/></>,
  folderPlus: <><path d="M3 6h7l2 2h9v6M3 6v14h10M18 15v7M14.5 18.5h7"/></>,
  minus: <path d="M5 12h14"/>,
  fit: <><path d="M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6"/></>,
  external: <><path d="M13 3h8v8M21 3l-11 11M20 14v7H3V4h7"/></>,
  layers: <><path d="m12 2 10 6-10 6L2 8ZM2 12l10 6 10-6M2 16l10 6 10-6"/></>,
  table: <><rect x="2" y="4" width="20" height="16" rx="1"/><path d="M2 9h20M2 14h20M8 4v16M15 4v16"/></>,
  quote: <><path d="M10 6c-5 1-7 4-7 8v3h7v-7H7l3-4Zm11 0c-5 1-7 4-7 8v3h7v-7h-3l3-4Z" fill="currentColor" stroke="none"/></>,
  warning: <><path d="m12 3 10 18H2Z"/><path d="M12 9v5M12 17h.01"/></>,
  error: <><circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/></>,
  terminal: <><rect x="2" y="3" width="20" height="18" rx="2"/><path d="m6 8 4 4-4 4m6 0h6"/></>,
  sidebar: <><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/></>,
  editor: <><rect x="3" y="3" width="18" height="18" rx="2"/><path d="m10 8-4 4 4 4m4-8 4 4-4 4"/></>,
  preview: <><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18M6 8h6M6 12h6M6 16h6"/></>,
  collapse: <path d="m5 9 7 7 7-7"/>,
  expand: <path d="m5 15 7-7 7 7"/>,
  lock: <><rect x="5" y="10" width="14" height="12" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4M12 15v3"/></>,
  check: <path d="m4 12 5 5L20 6"/>,
  grip: <><path d="M10 5h.01M14 5h.01M10 12h.01M14 12h.01M10 19h.01M14 19h.01"/></>,
};
export function Icon({ name, size = 19, className = '' }: { name: IconName; size?: number; className?: string }) {
  return <svg className={'icon ' + className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
export function IconButton({ icon, label, onClick, disabled = false, active = false, size = 18 }: { icon: IconName; label: string; onClick?: () => void; disabled?: boolean; active?: boolean; size?: number }) {
  return <button type="button" className={'icon-button' + (active ? ' active' : '')} title={label} aria-label={label} disabled={disabled} onClick={onClick}><Icon name={icon} size={size}/></button>;
}
