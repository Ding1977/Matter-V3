import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { Check, ChevronDown, ChevronRight, Trash2, TriangleAlert, X } from 'lucide-react';
import type { CalendarController, CalendarState, DeleteModal, FormModal } from './calendarController';
import { COLORS, uiError, type LocaleLang, type Translate } from './copy';
import { addWallMinutes, formatDuration, formatMediumDate, wallDurationMinutes } from './calendarModel';
import { LOCATION_MAX, NOTES_MAX, TITLE_MAX, type EventColor } from '../domain/types';

type DialogProps = {
  ctrl: CalendarController;
  state: CalendarState;
  modal: FormModal | DeleteModal;
  t: Translate;
  lang: LocaleLang;
  scheme: 'light' | 'dark';
};

type Confirm = null | 'discard' | 'delete';
type DraftField = 'title' | 'start' | 'end' | 'color' | 'location' | 'notes';

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';
const QUICK_DURATIONS = [30, 60, 120] as const;
const COUNTER_THRESHOLD = 0.8;

function trapTab(event: ReactKeyboardEvent<HTMLElement>, dialog: HTMLElement | null): void {
  if (event.key !== 'Tab' || !dialog) return;
  const nodes = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(node => !node.closest('[inert]'));
  if (nodes.length === 0) { event.preventDefault(); return; }
  const first = nodes[0]!;
  const last = nodes[nodes.length - 1]!;
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !dialog.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}

/** Show the character counter only once the value reaches 80% of its limit. */
function counterVisible(length: number, max: number): boolean {
  return length >= max * COUNTER_THRESHOLD;
}

function CloseButton({ close, t }: { close: () => void; t: Translate }) {
  return (
    <button type="button" className="cal-iconbtn cal-dialog-close" aria-label={t('closeDialog')} title={t('closeDialog')} onClick={close}>
      <X size={18} aria-hidden="true" focusable="false" />
    </button>
  );
}

function ConfirmPanel({ kind, t, keepRef, onKeep, onDiscard }: { kind: Exclude<Confirm, null>; t: Translate; keepRef: RefObject<HTMLButtonElement | null>; onKeep: () => void; onDiscard: () => void }) {
  const id = useId();
  const heading = kind === 'delete' ? t('form.confirmDelete') : t('discardHint');
  const detail = kind === 'delete' ? t('deleteDiscardDetail') : t('discardDetail');
  const discardLabel = kind === 'delete' ? t('discardAndDelete') : t('discard');
  return (
    <div className="cal-confirm-panel" role="alertdialog" aria-modal="true" aria-labelledby={`${id}-heading`} aria-describedby={`${id}-detail`}>
      <div className="cal-confirm-icon"><TriangleAlert size={24} aria-hidden="true" focusable="false" /></div>
      <h2 id={`${id}-heading`}>{heading}</h2>
      <p id={`${id}-detail`} className="cal-confirm-detail">{detail}</p>
      <div className="cal-confirm-actions">
        <button ref={keepRef} type="button" className="cal-btn cal-btn-secondary" onClick={onKeep}>{t('keepEditing')}</button>
        <button type="button" className="cal-btn cal-btn-danger-outline" onClick={onDiscard}>{discardLabel}</button>
      </div>
    </div>
  );
}

function DeleteDialog({ ctrl, modal, t, cancel, requestCloseRef }: { ctrl: CalendarController; modal: DeleteModal; t: Translate; cancel: () => void; requestCloseRef: RefObject<(() => void) | null> }) {
  const id = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const event = ctrl.getSnapshot().events.find(item => item.id === modal.id);
  requestCloseRef.current = cancel;
  useLayoutEffect(() => { cancelRef.current?.focus(); }, []);
  return (
    <div ref={dialogRef} className="cal-dialog cal-dialog-small" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-hint`}
      onKeyDown={(event) => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel(); return; }
        trapTab(event, dialogRef.current);
      }}>
      <div className="cal-delete-top">
        <div className="cal-delete-icon"><Trash2 size={21} aria-hidden="true" focusable="false" /></div>
        <CloseButton close={cancel} t={t} />
      </div>
      <div className="cal-delete-body">
        <h2 id={`${id}-title`}>{t('form.confirmDelete')}</h2>
        {event && <p className="cal-delete-name" data-color={event.color}>{event.title}</p>}
        <p id={`${id}-hint`} className="cal-delete-hint">{t('form.deleteHint')}</p>
      </div>
      <div className="cal-dialog-footer cal-delete-actions">
        <button ref={cancelRef} type="button" className="cal-btn cal-btn-secondary" onClick={cancel}>{t('form.cancel')}</button>
        <button type="button" className="cal-btn cal-btn-danger" onClick={() => ctrl.confirmDelete()}>{t('form.delete')}</button>
      </div>
    </div>
  );
}

function ColorChoices({ value, onChange, t, invalid, describedBy }: { value: EventColor; onChange: (color: EventColor) => void; t: Translate; invalid: boolean; describedBy?: string }) {
  return (
    <div className="cal-color-options" role="radiogroup" aria-label={t('form.color')} aria-invalid={invalid || undefined} aria-describedby={describedBy}>
      {COLORS.map(color => (
        <label key={color} className="cal-color-choice" data-color={color}>
          <input className="cal-color-input" type="radio" name="cal-event-color" value={color} checked={value === color} onChange={() => onChange(color)} aria-invalid={invalid || undefined} />
          <span className="cal-color-option" data-color={color}>
            <span className="cal-swatch" aria-hidden="true" />
            <span className="cal-color-name">{t(`form.colors.${color}`)}</span>
            {value === color && <Check size={12} className="cal-color-check" aria-hidden="true" />}
          </span>
        </label>
      ))}
    </div>
  );
}

type FormProps = {
  ctrl: CalendarController;
  modal: FormModal;
  t: Translate;
  lang: LocaleLang;
  close: () => void;
  confirm: Confirm;
  setConfirm: (confirm: Confirm) => void;
  requestCloseRef: RefObject<(() => void) | null>;
  restoreTitleFocus: RefObject<boolean>;
};

function FormDialog({ ctrl, modal, t, lang, close, confirm, setConfirm, requestCloseRef, restoreTitleFocus }: FormProps) {
  const id = useId();
  const [saveAttempt, setSaveAttempt] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  const { draft, errors = {}, editingId, dirty = false } = modal;
  const initialMoreOpen = Boolean(editingId && ((draft.location ?? '').trim() !== '' || (draft.notes ?? '').trim() !== '' || draft.color !== 'cobalt'));
  const [moreOpen, setMoreOpen] = useState(initialMoreOpen);

  const requestClose = () => {
    if (dirty) setConfirm('discard');
    else close();
  };
  requestCloseRef.current = requestClose;
  const requestDelete = () => {
    if (!editingId) return;
    if (dirty) setConfirm('delete');
    else ctrl.requestDelete(editingId);
  };
  const onDiscard = () => {
    const kind = confirm;
    setConfirm(null);
    if (kind === 'delete' && editingId) ctrl.requestDelete(editingId);
    else close();
  };
  const keepEditing = () => {
    setConfirm(null);
  };

  useLayoutEffect(() => {
    titleRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (confirm) {
      wasConfirming.current = true;
      keepRef.current?.focus();
    } else if (wasConfirming.current) {
      wasConfirming.current = false;
      // The form remains inert until React commits the dismissal; restore focus after that commit.
      titleRef.current?.focus({ preventScroll: true });
    }
  }, [confirm]);
  useEffect(() => {
    if (!restoreTitleFocus.current) return;
    restoreTitleFocus.current = false;
    titleRef.current?.focus();
  }, [restoreTitleFocus]);
  useEffect(() => {
    if (saveAttempt > 0 && !confirm) {
      const invalid = dialogRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
      if (invalid) invalid.focus();
    }
  }, [saveAttempt, confirm]);

  const submitDraft = () => {
    if (confirm) return;
    // Validation is synchronous; persistence may settle asynchronously while the modal closes.
    const before = ctrl.getSnapshot().modal;
    const saved = ctrl.saveDraft();
    if (!saved) {
      setSaveAttempt(count => count + 1);
      const invalid = dialogRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
      if (invalid) invalid.focus();
      else if (before) titleRef.current?.focus();
    }
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    submitDraft();
  };
  const onTitleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    // Enter submits from the large title input; IME composition confirms text instead.
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submitDraft();
  };

  const setDate = (field: 'start' | 'end', value: string) => {
    const old = draft[field];
    const time = draft.allDay ? '00:00:00' : old.slice(11, 19) || '00:00:00';
    ctrl.updateDraft({ [field]: value ? `${value}T${time}` : '' }, field);
  };
  const setTime = (field: 'start' | 'end', value: string) => {
    const date = draft[field].slice(0, 10);
    ctrl.updateDraft({ [field]: value && date ? `${date}T${value}:00` : '' }, field);
  };
  const applyQuickDuration = (minutes: number) => {
    const next = addWallMinutes(draft.start, minutes);
    if (next) ctrl.updateDraft({ end: next }, 'end');
  };

  const effectiveDuration = useMemo(() => wallDurationMinutes(draft.start, draft.end), [draft.start, draft.end]);
  const durationLabel = !draft.allDay && effectiveDuration !== null && effectiveDuration > 0 ? formatDuration(effectiveDuration, t) : '';
  const crossDay = !draft.allDay && draft.end.slice(0, 10) !== draft.start.slice(0, 10);
  const endClock = draft.end.slice(11, 16);

  const errorId = (field: DraftField) => `${id}-${field}-error`;
  const counterId = (field: 'title' | 'location' | 'notes') => `${id}-${field}-counter`;
  const showCounter = (field: 'title' | 'location' | 'notes', length: number, max: number) => counterVisible(length, max);
  const description = (field: DraftField, extra?: string) => {
    const ids = [errors[field] ? errorId(field) : '', extra ?? ''].filter(Boolean);
    return ids.length ? ids.join(' ') : undefined;
  };
  const errorText = (field: DraftField) => errors[field] ? <p className="cal-field-error" id={errorId(field)}>{uiError(t, errors[field])}</p> : null;
  const counterNode = (field: 'title' | 'location' | 'notes', length: number, max: number) => (
    showCounter(field, length, max)
      ? <span id={counterId(field)} className="cal-counter" data-over={length > max || undefined}>{t('form.counter', { count: length, max })}</span>
      : null
  );

  return (
    <div ref={dialogRef} className="cal-dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} onKeyDown={(event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (confirm) keepEditing();
        else requestClose();
        return;
      }
      const scope = confirm
        ? dialogRef.current?.querySelector<HTMLElement>('.cal-confirm-panel') ?? null
        : dialogRef.current;
      trapTab(event, scope);
    }}>
      <div className="cal-dialog-main" inert={confirm !== null}>
        <div className="cal-dialog-header">
          <h2 id={`${id}-title`}>{editingId ? t('edit') : t('new')}</h2>
          <CloseButton close={requestClose} t={t} />
        </div>
        <form className="cal-form" noValidate onSubmit={onSubmit}>
          <div className="cal-form-scroll">
            <div className="cal-field cal-field-title">
              <input ref={titleRef} id={`${id}-title-input`} className="cal-input cal-title-input" type="text" autoComplete="off"
                aria-label={t('form.title')} placeholder={t('form.titlePlaceholder')} value={draft.title}
                aria-invalid={errors.title ? true : undefined} aria-describedby={description('title', showCounter('title', draft.title.length, TITLE_MAX) ? counterId('title') : undefined)}
                onKeyDown={onTitleKeyDown}
                onChange={event => ctrl.updateDraft({ title: event.target.value }, 'title')} />
              {errorText('title')}
              {counterNode('title', draft.title.length, TITLE_MAX)}
            </div>
            <div className="cal-form-row cal-form-when">
              <div className="cal-field cal-field-date">
                <input id={`${id}-start-date`} className="cal-input cal-date-input" type="date" aria-label={t('form.date')} value={draft.start.slice(0, 10)}
                  aria-invalid={errors.start ? true : undefined} aria-describedby={description('start')}
                  onChange={event => setDate('start', event.target.value)} />
              </div>
              <label className="cal-switch">
                <input type="checkbox" role="switch" aria-checked={draft.allDay} checked={draft.allDay} aria-describedby={draft.allDay ? `${id}-allday-help` : undefined} onChange={event => ctrl.updateDraft({ allDay: event.target.checked }, 'allDay')} />
                <span className="cal-switch-track" aria-hidden="true"><span className="cal-switch-thumb" /></span>
                <span className="cal-switch-label">{t('form.allDay')}</span>
              </label>
            </div>
            {!draft.allDay && (
              <div className="cal-form-row cal-form-time">
                <div className="cal-field cal-field-time">
                  <input id={`${id}-start-time`} className="cal-input cal-time-input" type="time" aria-label={t('form.startTime')} value={draft.start.slice(11, 16)}
                    aria-invalid={errors.start ? true : undefined} aria-describedby={description('start')}
                    onChange={event => setTime('start', event.target.value)} />
                </div>
                <span className="cal-time-sep" aria-hidden="true">–</span>
                <div className="cal-field cal-field-time">
                  <input id={`${id}-end-time`} className="cal-input cal-time-input" type="time" aria-label={t('form.endTime')} value={draft.end.slice(11, 16)}
                    aria-invalid={errors.end ? true : undefined} aria-describedby={description('end')}
                    onChange={event => setTime('end', event.target.value)} />
                </div>
                {durationLabel && <span className="cal-duration" data-duration>{durationLabel}</span>}
              </div>
            )}
            {errorText('start')}
            {errorText('end')}
            {!draft.allDay && (
              <div className="cal-quick-durations" role="group" aria-label={t('form.quickDurations')}>
                {QUICK_DURATIONS.map(minutes => (
                  <button key={minutes} type="button" className="cal-quick-btn" aria-pressed={effectiveDuration === minutes}
                    onClick={() => applyQuickDuration(minutes)}>{formatDuration(minutes, t)}</button>
                ))}
              </div>
            )}
            {crossDay && <p className="cal-help" data-cross-day>{t('form.endsAt', { time: `${formatMediumDate(draft.end.slice(0, 10), t, lang)} ${endClock}` })}</p>}
            {draft.allDay && <p id={`${id}-allday-help`} className="cal-help">{t('allDayFormat')}</p>}
            <button type="button" className="cal-more-toggle" aria-expanded={moreOpen} aria-controls={`${id}-more`} onClick={() => setMoreOpen(open => !open)}>
              {moreOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
              <span>{t('form.moreOptions')}</span>
            </button>
            {moreOpen && (
              <div className="cal-more-options" id={`${id}-more`}>
                {!draft.allDay && (
                  <div className="cal-field">
                    <label className="cal-label" htmlFor={`${id}-end-date`}>{t('form.endDate')}</label>
                    <input id={`${id}-end-date`} className="cal-input cal-date-input" type="date" value={draft.end.slice(0, 10)} aria-invalid={errors.end ? true : undefined} aria-describedby={description('end')} onChange={event => setDate('end', event.target.value)} />
                  </div>
                )}
                <div className="cal-field">
                  <label className="cal-label" htmlFor={`${id}-location`}>{t('form.location')}</label>
                  <input id={`${id}-location`} className="cal-input" type="text" autoComplete="off" placeholder={t('form.locationPlaceholder')} value={draft.location ?? ''} aria-invalid={errors.location ? true : undefined} aria-describedby={description('location', showCounter('location', draft.location?.length ?? 0, LOCATION_MAX) ? counterId('location') : undefined)} onChange={event => ctrl.updateDraft({ location: event.target.value }, 'location')} />
                  {errorText('location')}
                  {counterNode('location', draft.location?.length ?? 0, LOCATION_MAX)}
                </div>
                <div className="cal-field">
                  <label className="cal-label" htmlFor={`${id}-notes`}>{t('form.notes')}</label>
                  <textarea id={`${id}-notes`} className="cal-input cal-textarea" rows={3} placeholder={t('form.notesPlaceholder')} value={draft.notes ?? ''} aria-invalid={errors.notes ? true : undefined} aria-describedby={description('notes', showCounter('notes', draft.notes?.length ?? 0, NOTES_MAX) ? counterId('notes') : undefined)} onChange={event => ctrl.updateDraft({ notes: event.target.value }, 'notes')} />
                  {errorText('notes')}
                  {counterNode('notes', draft.notes?.length ?? 0, NOTES_MAX)}
                </div>
                <div className="cal-field">
                  <span className="cal-label" id={`${id}-color-label`}>{t('form.color')}</span>
                  <ColorChoices value={draft.color} onChange={color => ctrl.updateDraft({ color }, 'color')} t={t} invalid={!!errors.color} describedBy={errors.color ? errorId('color') : undefined} />
                  {errorText('color')}
                </div>
              </div>
            )}
          </div>
          <div className="cal-dialog-footer">
            {editingId && (
              <button type="button" className="cal-btn cal-btn-danger-ghost cal-delete-button" onClick={requestDelete}>
                <Trash2 size={16} aria-hidden="true" focusable="false" />{t('form.delete')}
              </button>
            )}
            <span className="cal-footer-spacer" />
            <button type="button" className="cal-btn cal-btn-secondary" onClick={requestClose}>{t('form.cancel')}</button>
            <button type="submit" className="cal-btn cal-btn-primary"><Check size={16} aria-hidden="true" focusable="false" />{editingId ? t('form.save') : t('form.create')}</button>
          </div>
        </form>
      </div>
      {confirm && <ConfirmPanel kind={confirm} t={t} keepRef={keepRef} onKeep={keepEditing} onDiscard={onDiscard} />}
    </div>
  );
}

/** Renders beside the inert calendar shell inside the slot root, never into document.body. */
export function EventDialog({ ctrl, state, modal, t, lang, scheme }: DialogProps) {
  const [confirm, setConfirm] = useState<Confirm>(null);
  const requestCloseRef = useRef<(() => void) | null>(null);
  const restoreTitleFocus = useRef(false);
  const modalKind = modal.kind === 'form' ? `form:${modal.editingId ?? 'new'}` : `delete:${modal.id}`;
  const close = () => ctrl.closeModal();
  const cancelDelete = () => { restoreTitleFocus.current = true; ctrl.cancelDelete(); };
  return (
    <div className="dsh-cal-root cal-overlay" data-scheme={scheme} onClick={event => {
      if (event.target !== event.currentTarget) return;
      requestCloseRef.current?.();
    }}>
      {modal.kind === 'form'
        ? <FormDialog key={modalKind} ctrl={ctrl} modal={modal} t={t} lang={lang} close={close} confirm={confirm} setConfirm={setConfirm} requestCloseRef={requestCloseRef} restoreTitleFocus={restoreTitleFocus} />
        : <DeleteDialog key={modalKind} ctrl={ctrl} modal={modal} t={t} cancel={cancelDelete} requestCloseRef={requestCloseRef} />}
    </div>
  );
}
