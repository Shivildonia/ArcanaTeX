import { useRef } from 'react';
export function SplitHandle({ direction, label, onDelta }: { direction: 'horizontal' | 'vertical'; label: string; onDelta: (delta: number) => void }) {
  const last = useRef<number | null>(null);
  const coordinate = (e: { clientX: number; clientY: number }) => direction === 'horizontal' ? e.clientX : e.clientY;
  return <div role="separator" tabIndex={0} aria-label={label} aria-orientation={direction === 'horizontal' ? 'vertical' : 'horizontal'}
    className={'split-handle ' + direction}
    onPointerDown={e => { if (e.button !== 0) return; e.preventDefault(); last.current = coordinate(e); e.currentTarget.setPointerCapture(e.pointerId); }}
    onPointerMove={e => { if (last.current === null) return; const next = coordinate(e); onDelta(next - last.current); last.current = next; }}
    onPointerUp={() => { last.current = null; }}
    onPointerCancel={() => { last.current = null; }}
    onLostPointerCapture={() => { last.current = null; }}
    onKeyDown={e => { const minus = direction === 'horizontal' ? 'ArrowLeft' : 'ArrowUp'; const plus = direction === 'horizontal' ? 'ArrowRight' : 'ArrowDown'; if (e.key === minus || e.key === plus) { e.preventDefault(); onDelta((e.key === minus ? -1 : 1) * (e.shiftKey ? 24 : 8)); } }}>
    <span/>
  </div>;
}
