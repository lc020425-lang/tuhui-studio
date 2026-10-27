import { useEffect, useId, useRef, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';

type DateRange = { start: string; end: string };

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

const pad = (value: number) => String(value).padStart(2, '0');
const toValue = (date: Date) => [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
const parseValue = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return toValue(date) === value ? date : null;
};
const monthStart = (date: Date) => new Date(date.getFullYear(), date.getMonth(), 1);
const addMonths = (date: Date, amount: number) => new Date(date.getFullYear(), date.getMonth() + amount, 1);
const displayValue = (value: string) => value.replaceAll('-', '/');

function calendarDays(month: Date) {
  const first = monthStart(month);
  const lead = (first.getDay() + 6) % 7;
  const gridStart = new Date(first);
  gridStart.setDate(first.getDate() - lead);
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(gridStart);
    date.setDate(gridStart.getDate() + index);
    return date;
  });
}

export function DateRangePicker({
  value,
  max,
  onChange,
  onApply,
}: {
  value: DateRange;
  max?: string;
  onChange: (range: DateRange) => void;
  onApply: (range: DateRange) => void;
}) {
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const [anchor, setAnchor] = useState<'start' | 'end'>('start');
  const [visibleMonth, setVisibleMonth] = useState(() => monthStart(parseValue(value.start) || new Date()));

  useEffect(() => {
    if (!open) return undefined;
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const openPanel = () => {
    const start = parseValue(value.start) || new Date();
    setDraft(value);
    setAnchor('start');
    setVisibleMonth(monthStart(start));
    setOpen(true);
  };

  const selectDay = (date: Date) => {
    const day = toValue(date);
    if (max && day > max) return;
    const next = anchor === 'start'
      ? { start: day, end: draft.end && day <= draft.end ? draft.end : day }
      : { start: draft.start && day >= draft.start ? draft.start : day, end: day };
    setDraft(next);
    onChange(next);
    setAnchor(anchor === 'start' ? 'end' : 'start');
  };

  const apply = () => {
    if (!draft.start || !draft.end || draft.start > draft.end) return;
    onChange(draft);
    onApply(draft);
    setOpen(false);
  };

  const days = calendarDays(visibleMonth);
  const monthLabel = `${visibleMonth.getFullYear()}年${visibleMonth.getMonth() + 1}月`;

  return <div className="operations-date-picker-wrap" ref={rootRef}>
    <button
      type="button"
      className="operations-date-trigger"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={panelId}
      onClick={() => (open ? setOpen(false) : openPanel())}
    >
      <Calendar size={14} aria-hidden="true" />
      <span>{displayValue(value.start)}</span>
      <span className="operations-date-separator">至</span>
      <span>{displayValue(value.end)}</span>
    </button>
    {open && <div id={panelId} className="operations-date-panel" role="dialog" aria-label="选择日期范围">
      <div className="operations-date-panel-head">
        <button type="button" className="operations-date-nav" aria-label="上个月" onClick={() => setVisibleMonth(current => addMonths(current, -1))}>
          <ChevronLeft size={16} />
        </button>
        <strong>{monthLabel}</strong>
        <button type="button" className="operations-date-nav" aria-label="下个月" onClick={() => setVisibleMonth(current => addMonths(current, 1))}>
          <ChevronRight size={16} />
        </button>
      </div>
      <div className="operations-date-fields">
        <button type="button" className={anchor === 'start' ? 'active' : ''} aria-pressed={anchor === 'start'} onClick={() => setAnchor('start')}>
          <span>开始日期</span><strong>{displayValue(draft.start) || '选择日期'}</strong>
        </button>
        <button type="button" className={anchor === 'end' ? 'active' : ''} aria-pressed={anchor === 'end'} onClick={() => setAnchor('end')}>
          <span>结束日期</span><strong>{displayValue(draft.end) || '选择日期'}</strong>
        </button>
      </div>
      <div className="operations-date-weekdays" aria-hidden="true">{WEEKDAYS.map(day => <span key={day}>{day}</span>)}</div>
      <div className="operations-date-grid" role="grid" aria-label={monthLabel}>
        {days.map(date => {
          const day = toValue(date);
          const outside = date.getMonth() !== visibleMonth.getMonth();
          const disabled = Boolean(max && day > max);
          const selected = day === draft.start || day === draft.end;
          const inRange = Boolean(draft.start && draft.end && day > draft.start && day < draft.end);
          return <button
            key={day}
            type="button"
            role="gridcell"
            disabled={disabled}
            aria-label={day}
            aria-pressed={selected}
            className={[
              outside ? 'outside' : '',
              selected ? 'selected' : '',
              inRange ? 'in-range' : '',
              day === draft.start ? 'range-start' : '',
              day === draft.end ? 'range-end' : '',
            ].filter(Boolean).join(' ')}
            onClick={() => selectDay(date)}
          >
            {date.getDate()}
          </button>;
        })}
      </div>
      <div className="operations-date-actions">
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(false)}>取消</button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={!draft.start || !draft.end || draft.start > draft.end} onClick={apply}>应用时间</button>
      </div>
    </div>}
  </div>;
}
