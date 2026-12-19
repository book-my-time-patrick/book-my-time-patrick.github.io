import './invitation-booking.css';
import { parseEmailAddress } from '../../shared/booking';
import { DEFAULT_RULES, clockOf, expired, minuteOf, ruleClock, ruleDate, ruleTimestamp, shiftDate, validZone } from '../../shared/booking-rules';
import type { SlotState } from '../../shared/booking';
import { copyText, escapeHtml as e } from './ui';
import { rangeRows, resolveDrag, rowAtY } from './booking-drag';
import type { DragRange, DragRow } from './booking-drag';
import { effectiveScheme, getLook, setLook } from './booking-look';

type Availability = 'available' | 'busy' | 'blocked';
type BookingMode = 'request' | 'direct';
type CalendarState = SlotState | Exclude<Availability, 'blocked'>;
interface Slot { startAt: number; localMinute: number; state: SlotState; availability?: Availability; bookableDurations?: number[]; requestDurations?: number[] }
interface Day { date: string; slots: Slot[]; city?: string }
interface OpenSession {
  id: string; title: string; emoji: string; color: 'blue' | 'plum' | 'green' | 'amber';
  startAt: number; endAt: number; location: string; description: string; mapUrl: string;
  capacity: number | null; remaining: number | null; approvalRequired: boolean; emailRequired: boolean;
}
interface Week {
  now: number; week: number; maxWeek: number; weekStart: string; canSubmit: boolean;
  days: Day[]; durations: readonly number[];
  grid: { start: number; end: number; stepMinutes: 15 | 30; timeZone: string; leadMinutes: number };
  availability?: 'ready' | 'unavailable'; canBook?: boolean; validUntil?: number;
  openSessions?: OpenSession[];
}
interface Options {
  showCalendar: boolean; showCity: boolean; hideBusy: boolean; allowRequest: boolean; allowDirect: boolean; allowOpen: boolean; preview: boolean;
  send: (path: string, body?: object, signal?: AbortSignal) => Promise<unknown>;
  unavailable: () => void;
}

interface Gesture {
  id: number; touch: boolean; kind: 'create' | 'start' | 'end'; anchor: number;
  rows: DragRow[]; cells: HTMLElement[]; column: number; table: HTMLTableElement;
  startX: number; startY: number; x: number; y: number;
  moved: boolean; active: boolean; timer?: number; range?: DragRange; tip?: HTMLElement; painted: HTMLElement[];
}

export class InvitationError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

const minute = 60_000;
const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const stateNames: Record<CalendarState, string> = { expired: '已过期', request: '可申请', unavailable: '未开放', available: '空闲', busy: '已占用' };
const baseStates = ['expired', 'request', 'unavailable'];
const isDuration = (duration: number) => Number.isInteger(duration) && duration >= 15 && duration <= 120 && duration % 15 === 0;
const shortDate = (date: string) => `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
const dateNumber = (date: string) => Number(date.slice(8, 10));
const pin = '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M15.5 8c0 4-5.5 8.4-5.5 8.4S4.5 12 4.5 8a5.5 5.5 0 1 1 11 0Z"/><circle cx="10" cy="8" r="1.7"/></svg>';

function readWeek(value: unknown): Week {
  const data = value as Week | undefined;
  const grid = data?.grid;
  if (!grid || !validZone(grid.timeZone) || (grid.stepMinutes !== 15 && grid.stepMinutes !== 30)
    || !Number.isInteger(grid.start) || grid.start < 0 || grid.start % grid.stepMinutes
    || !Number.isInteger(grid.end) || grid.end <= grid.start || grid.end > 1440 || grid.end % grid.stepMinutes
    || !Number.isInteger(grid.leadMinutes) || grid.leadMinutes < 0 || !data || !Number.isSafeInteger(data.now) || !Number.isInteger(data.week) || !Number.isInteger(data.maxWeek)
    || data.week < 0 || data.week > data.maxWeek || data.maxWeek > 8 || typeof data.canSubmit !== 'boolean'
    || !Array.isArray(data.days) || data.days.length !== 7 || !Array.isArray(data.durations)
    || !data.durations.length || data.durations.some(duration => !isDuration(duration))
    || (data.availability !== undefined && !['ready', 'unavailable'].includes(data.availability))
    || (data.canBook !== undefined && typeof data.canBook !== 'boolean')
    || (data.validUntil !== undefined && !Number.isSafeInteger(data.validUntil))) {
    throw new Error('Invalid calendar');
  }
  for (const day of data.days) {
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day.date) || !Number.isFinite(Date.parse(day.date))
      || !Array.isArray(day.slots) || day.slots.length > (grid.end - grid.start) / grid.stepMinutes
      || day.slots.some(slot => !slot || !Number.isSafeInteger(slot.startAt) || !baseStates.includes(slot.state)
        || !Number.isFinite(new Date(slot.startAt).getTime()) || !Number.isInteger(slot.localMinute)
        || slot.localMinute < grid.start || slot.localMinute >= grid.end || slot.localMinute % grid.stepMinutes
        || (slot.availability !== undefined && !['available', 'busy', 'blocked'].includes(slot.availability))
        || (slot.bookableDurations !== undefined && (!Array.isArray(slot.bookableDurations)
          || slot.bookableDurations.some(duration => !isDuration(duration))))
        || (slot.requestDurations !== undefined && (!Array.isArray(slot.requestDurations)
          || slot.requestDurations.some(duration => !isDuration(duration)))))) throw new Error('Invalid calendar day');
  }
  if (data.weekStart !== data.days[0].date) throw new Error('Invalid week start');
  if (data.openSessions !== undefined && (!Array.isArray(data.openSessions) || data.openSessions.length > 200
    || data.openSessions.some(session => !session || typeof session.id !== 'string' || !session.id || session.id.length > 128
      || !Number.isSafeInteger(session.startAt) || !Number.isSafeInteger(session.endAt) || session.endAt <= session.startAt
      || !Number.isFinite(new Date(session.startAt).getTime()) || !Number.isFinite(new Date(session.endAt).getTime())
      || !['blue', 'plum', 'green', 'amber'].includes(session.color)
      || ['title', 'emoji', 'location', 'description', 'mapUrl'].some(field => typeof session[field as keyof OpenSession] !== 'string')
      || typeof session.approvalRequired !== 'boolean' || typeof session.emailRequired !== 'boolean'
      || (session.capacity !== null && (!Number.isSafeInteger(session.capacity) || session.capacity < 1))
      || (session.remaining !== null && (!Number.isSafeInteger(session.remaining) || session.remaining < 0))))) throw new Error('Invalid open sessions');
  return data;
}

export function renderInvitationBooking(root: HTMLElement, options: Options): () => void {
  const { showCalendar, showCity, hideBusy, allowRequest, allowDirect, allowOpen, preview, send, unavailable } = options;
  const hasCalendar = showCalendar || allowOpen;
  const hasForm = allowRequest || allowDirect;
  const navigation = `<div class="booking-period-nav" aria-label="切换日期范围" role="group">
    <div class="booking-period" aria-live="polite">
      <span data-period-note class="booking-period-note"></span>
      <p class="booking-week-range" data-week-range>本周</p>
    </div>
    <div class="booking-period-controls">
      <button class="booking-nav-arrow" type="button" data-calendar-step="-1" aria-label="上一周" disabled><span aria-hidden="true">‹</span></button>
      ${hasCalendar ? '<button class="booking-nav-today" type="button" data-calendar-today disabled>今天</button>' : ''}
      <button class="booking-nav-arrow" type="button" data-calendar-step="1" aria-label="下一周" disabled><span aria-hidden="true">›</span></button>
    </div>
  </div>`;
  const weekFeedback = '<p class="booking-feedback" data-calendar-message role="status" aria-live="polite"></p>';
  root.innerHTML = `
    ${hasCalendar ? `<section class="invitation-card booking-card booking-calendar-card" aria-labelledby="booking-calendar-title">
      <div class="booking-section-head booking-calendar-head">
        <h2 id="booking-calendar-title">预约日历</h2>
        <div class="booking-head-tools">
          <div class="booking-view-toggle booking-look" role="group" aria-label="外观">
            <button type="button" data-look-skin="compact" aria-pressed="false">紧凑</button>
            <button type="button" data-look-skin="apple" aria-pressed="false">苹果</button>
            <button type="button" class="booking-scheme" data-scheme-toggle aria-label="切换深色或浅色" aria-pressed="false">◐</button>
          </div>
          <div class="booking-view-toggle" role="group" aria-label="日历视图">
            <button type="button" data-calendar-view="week" aria-pressed="false">周视图</button>
            <button type="button" data-calendar-view="day" aria-pressed="false">日视图</button>
          </div>
        </div>
      </div>
      ${navigation}
      ${weekFeedback}
      <div class="booking-legend" aria-label="周历图例">
        ${hideBusy ? '' : '<span data-legend-busy hidden><i class="booking-key busy" aria-hidden="true"></i>已占用</span>'}
        ${hasForm ? '<span><i class="booking-key free" aria-hidden="true"></i>可约</span><span><i class="booking-key selected" aria-hidden="true">✓</i>已选择</span>' : ''}
        ${allowOpen ? '<span><i class="booking-key booking-open-key" aria-hidden="true">◇</i>开放局</span>' : ''}
        <span class="booking-legend-zone" data-booking-zone></span>
      </div>
      <p class="booking-calendar-hint" data-calendar-caption hidden></p>
      <div data-calendar class="booking-calendar" aria-busy="true"></div>
    </section>` : ''}
    ${hasForm ? `<section class="invitation-card booking-card" data-booking-actions aria-labelledby="booking-request-title"${allowRequest ? '' : ' hidden'}>
      ${hasCalendar ? `<button type="button" class="booking-sheetbar" data-sheetbar aria-expanded="false" aria-controls="booking-sheet-body">
        <span class="booking-sheetbar-text"><strong data-sheet-title>选择一个时间</strong><small data-sheet-sub></small></span>
        <span class="booking-sheetbar-action" data-sheet-action aria-hidden="true">填写申请 ↑</span>
      </button>` : ''}
      <div class="booking-sheet-body" id="booking-sheet-body">
      <div class="booking-section-head"><div><p class="eyebrow">BOOK A TIME</p><h2 id="booking-request-title" tabindex="-1">申请预约</h2></div><span class="booking-zone" data-mode-note>待邀请人确认</span></div>
      ${hasCalendar ? '' : navigation + weekFeedback}
      ${allowRequest && allowDirect ? `<div class="booking-view-toggle booking-mode-toggle" data-booking-modes role="group" aria-label="预约方式" hidden>
        <button type="button" data-booking-mode="request" aria-pressed="true">邮件申请</button>
        <button type="button" data-booking-mode="direct" aria-pressed="false">直接预约</button>
      </div>` : ''}
      <p class="booking-caption" data-mode-caption></p>
      <div data-request-content>
        <form class="booking-form" data-request-form method="post">
          <fieldset class="booking-fields">
            <div class="booking-time-fields">
              <label>日期<select name="date" required disabled><option value="">选择日期</option></select></label>
              <label>开始时间<select name="startAt" required disabled><option value="">选择时间</option></select></label>
              <label>时长<select name="duration" required disabled><option value="">选择时长</option></select></label>
            </div>
            <p class="booking-choice" data-choice aria-live="polite">尚未选择时间</p>
            <p class="booking-visitor-time" data-visitor-time hidden></p>
            <div class="booking-contact-fields">
              <label>姓名<input name="name" maxlength="80" autocomplete="name" required></label>
              <label>邮箱<input name="email" type="email" maxlength="254" autocomplete="email" required></label>
              <label>见面方式<select name="meetingType"><option value="online">线上</option><option value="in-person">线下</option></select></label>
            </div>
            <label>备注（选填）<textarea name="notes" rows="3" maxlength="1000" placeholder="可以说明见面的主题或其他合适的时间"></textarea></label>
            <label class="booking-honeypot" aria-hidden="true">请留空<input name="website" tabindex="-1" autocomplete="off"></label>
          </fieldset>
          <p class="booking-caption" data-request-state></p>
          <div class="booking-actions">
            <button class="primary" type="submit" disabled>提交申请</button>
            <button class="secondary" type="button" data-copy-request>复制申请文字</button>
          </div>
          <p class="booking-message" data-request-message role="status" aria-live="polite"></p>
          <label class="booking-manual-copy" data-manual-copy hidden>请手动复制<textarea readonly rows="5"></textarea></label>
        </form>
      </div>
      </div>
    </section>` : ''}
    ${allowOpen ? '<dialog class="booking-open-dialog invitation-card" aria-labelledby="booking-open-title"><div data-open-content></div></dialog>' : ''}`;

  const calendar = root.querySelector<HTMLElement>('[data-calendar]');
  const feedback = root.querySelector<HTMLElement>('[data-calendar-message]')!;
  const range = root.querySelector<HTMLElement>('[data-week-range]')!;
  const periodNote = root.querySelector<HTMLElement>('[data-period-note]')!;
  const previous = root.querySelector<HTMLButtonElement>('[data-calendar-step="-1"]')!;
  const next = root.querySelector<HTMLButtonElement>('[data-calendar-step="1"]')!;
  const todayButton = root.querySelector<HTMLButtonElement>('[data-calendar-today]');
  const viewButtons = [...root.querySelectorAll<HTMLButtonElement>('[data-calendar-view]')];
  const actionCard = root.querySelector<HTMLElement>('[data-booking-actions]');
  const actionTitle = root.querySelector<HTMLElement>('#booking-request-title');
  const modeToggle = root.querySelector<HTMLElement>('[data-booking-modes]');
  const modeButtons = [...root.querySelectorAll<HTMLButtonElement>('[data-booking-mode]')];
  const modeNote = root.querySelector<HTMLElement>('[data-mode-note]');
  const zoneLegend = root.querySelector<HTMLElement>('[data-booking-zone]');
  const modeCaption = root.querySelector<HTMLElement>('[data-mode-caption]');
  const calendarCaption = root.querySelector<HTMLElement>('[data-calendar-caption]');
  const busyLegend = root.querySelector<HTMLElement>('[data-legend-busy]');
  const form = root.querySelector<HTMLFormElement>('[data-request-form]');
  const openDialog = root.querySelector<HTMLDialogElement>('.booking-open-dialog');
  const dateField = form?.querySelector<HTMLSelectElement>('[name="date"]');
  const timeField = form?.querySelector<HTMLSelectElement>('[name="startAt"]');
  const durationField = form?.querySelector<HTMLSelectElement>('[name="duration"]');
  const submitButton = form?.querySelector<HTMLButtonElement>('[type="submit"]');
  const fieldset = form?.querySelector<HTMLFieldSetElement>('fieldset');
  const requestState = root.querySelector<HTMLElement>('[data-request-state]');
  const choice = root.querySelector<HTMLElement>('[data-choice]');
  const visitorTime = root.querySelector<HTMLElement>('[data-visitor-time]');
  const message = root.querySelector<HTMLElement>('[data-request-message]');
  const manualCopy = root.querySelector<HTMLElement>('[data-manual-copy]');
  const copyButton = root.querySelector<HTMLButtonElement>('[data-copy-request]');
  const lookButtons = [...root.querySelectorAll<HTMLButtonElement>('[data-look-skin]')];
  const schemeButton = root.querySelector<HTMLButtonElement>('[data-scheme-toggle]');
  const sheetBar = root.querySelector<HTMLButtonElement>('[data-sheetbar]');
  const sheetTitle = root.querySelector<HTMLElement>('[data-sheet-title]');
  const sheetSub = root.querySelector<HTMLElement>('[data-sheet-sub]');
  const sheetAction = root.querySelector<HTMLElement>('[data-sheet-action]');

  let alive = true;
  let week: Week | undefined;
  let readAt = 0;
  let weekRequest: AbortController | undefined;
  let weekVerified = false;
  let expiryTimer: number | undefined;
  let directOffered = false;
  let mode: BookingMode = allowRequest ? 'request' : 'direct';
  let submitting = false;
  let submitted = false;
  const compactWeek = window.matchMedia('(max-width: 640px)');
  const coarse = window.matchMedia('(pointer: coarse)');
  let sheetOpen = false;
  let gesture: Gesture | undefined;
  let suppressClickUntil = 0;
  let view: 'week' | 'day' = hasCalendar && compactWeek.matches ? 'day' : 'week';
  let visibleDay = '';
  let selectedDate = '';
  let selectedStart = 0;
  let selectedDuration = 60;
  const lastSubmissions: Partial<Record<BookingMode, { body: string; id: string }>> = {};
  let lastTick = 0;
  let selectedOpen: OpenSession | undefined;
  let openSubmitting = false;
  let openReceipt = false;
  let calendarDownload: string | undefined;
  const openSubmissions = new Map<string, { body: string; id: string }>();

  const zone = () => week?.grid.timeZone ?? DEFAULT_RULES.timeZone;
  const zoneLabel = () => zone() === DEFAULT_RULES.timeZone ? 'UTC+8' : zone();
  const dateAt = (at: number) => ruleDate(at, zone());
  const time = (at: number) => ruleClock(at, zone());
  const stepMs = () => (week?.grid.stepMinutes ?? 30) * minute;
  const now = () => week ? week.now + performance.now() - readAt : Date.now();
  const openSessions = () => allowOpen && weekVerified ? (week?.openSessions ?? []).filter(session => session.startAt > now()) : [];
  const availabilityReady = () => showCalendar && weekVerified && (week?.availability === 'ready' || week?.canBook === true)
    && (week.validUntil === undefined || now() < week.validUntil);
  const directSelectable = () => allowDirect && availabilityReady() && (preview || week?.canBook === true);
  const canChoose = (slot: Slot) => !expired(slot.startAt, now(), week?.grid.leadMinutes ?? 0) && (mode === 'request'
    ? allowRequest && slot.state === 'request'
    : directSelectable() && slot.availability === 'available' && Boolean(slot.bookableDurations?.length));
  const availableSlots = (day: Day | undefined) => day?.slots.filter(canChoose) ?? [];
  const canSubmitCurrentMode = () => weekVerified && (mode === 'request' ? allowRequest && week?.canSubmit : allowDirect && availabilityReady() && week?.canBook);
  function durations() {
    const lengths = week?.durations ?? [];
    if (mode === 'direct') {
      if (!directSelectable()) return [];
      if (!selectedStart) return lengths;
      const slot = week?.days.find(day => day.date === selectedDate)?.slots.find(item => item.startAt === selectedStart);
      return lengths.filter(length => slot?.bookableDurations?.includes(length));
    }
    const slot = week?.days.find(day => day.date === selectedDate)?.slots.find(item => item.startAt === selectedStart);
    return lengths.filter(length => !selectedStart || slot?.requestDurations?.includes(length));
  }
  const hasValidSelection = () => selectedStart > now() && durations().includes(selectedDuration)
    && availableSlots(week?.days.find(day => day.date === selectedDate)).some(slot => slot.startAt === selectedStart);

  function showRequestMessage(text: string, error = false) {
    if (!message) return;
    message.textContent = text;
    message.classList.toggle('error', error);
  }

  const inputHint = () => coarse.matches ? '轻点或长按拖动' : '单击或拖动';

  function syncLook() {
    const look = getLook();
    for (const button of lookButtons) button.setAttribute('aria-pressed', String(button.dataset.lookSkin === look.skin));
    schemeButton?.setAttribute('aria-pressed', String(effectiveScheme(look.scheme) === 'dark'));
  }

  function updateControls() {
    const busy = submitting || openSubmitting;
    const index = week?.days.findIndex(day => day.date === visibleDay) ?? 0;
    const unit = view === 'day' ? '天' : '周';
    previous.setAttribute('aria-label', `上一${unit}`);
    next.setAttribute('aria-label', `下一${unit}`);
    previous.disabled = busy || !week || (week.week === 0 && (view === 'week' || index <= 0));
    next.disabled = busy || !week || (week.week === week.maxWeek && (view === 'week' || index === week.days.length - 1));
    if (todayButton) todayButton.disabled = busy || !week || (week.week === 0 && (view === 'week' || visibleDay === dateAt(now())));
    for (const button of viewButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.calendarView === view));
      button.disabled = busy;
    }
    if (actionCard) actionCard.hidden = !allowRequest && !directOffered;
    if (modeToggle) modeToggle.hidden = !directOffered || submitted;
    for (const button of modeButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.bookingMode === mode));
      button.disabled = busy;
    }
    const direct = mode === 'direct';
    if (actionTitle) actionTitle.textContent = direct ? '直接预约' : '申请预约';
    if (modeNote) modeNote.textContent = direct ? '提交后立即确认' : '待邀请人确认';
    if (zoneLegend) zoneLegend.textContent = zoneLabel();
    if (modeCaption) modeCaption.textContent = direct
      ? `时间以 ${zoneLabel()} 为准，确认信息将发送至你的邮箱。`
      : `时间以 ${zoneLabel()} 为准，回复将发送至你的邮箱。`;
    if (calendarCaption) {
      let caption = '';
      if (direct && directSelectable()) caption = `${inputHint()}可约时段来选择时间。`;
      else if (allowRequest) caption = `${inputHint()}选择时段，提交后由邀请人确认。`;
      else if (showCalendar && week && !weekRequest && !availabilityReady()) caption = '忙闲信息暂未同步。';
      if (allowOpen) caption += `${caption ? ' ' : ''}点按开放局查看详情并报名。`;
      calendarCaption.textContent = caption;
      calendarCaption.hidden = !caption || submitted;
    }
    if (busyLegend) busyLegend.hidden = !availabilityReady();
    calendar?.setAttribute('aria-busy', String(!week && Boolean(weekRequest)));
    if (fieldset) fieldset.disabled = submitting;
    if (submitButton) {
      submitButton.disabled = !canSubmitCurrentMode() || submitting || preview || submitted;
      submitButton.textContent = submitting ? '正在提交…' : direct ? '确认预约' : '提交申请';
    }
    if (copyButton) copyButton.hidden = direct;
    if (direct && manualCopy) manualCopy.hidden = true;
    if (requestState) {
      let notice = direct ? '提交成功后，预约立即生效。' : '申请不占位，请等待邀请人确认。';
      if (preview) notice = '当前为预览，无法提交。';
      else if (weekRequest) notice = direct ? '正在核对空闲时段。' : '正在确认在线申请权限。';
      else if (!canSubmitCurrentMode()) notice = direct ? '暂时无法直接预约。' : weekVerified
        ? '邀请人暂未开启在线申请。可复制申请文字发给对方。'
        : '暂时无法确认在线申请权限。可复制申请文字发给对方。';
      requestState.textContent = notice;
    }
    const split = hasCalendar && hasForm && Boolean(actionCard) && !actionCard!.hidden;
    root.classList.toggle('booking-split', split);
    if (actionCard) actionCard.classList.toggle('is-open', sheetOpen);
    if (sheetBar && sheetTitle && sheetSub && sheetAction) {
      sheetBar.setAttribute('aria-expanded', String(sheetOpen));
      sheetTitle.textContent = selectedStart
        ? `${shortDate(selectedDate)} ${time(selectedStart)}–${time(selectedStart + selectedDuration * minute)}` : '选择一个时间';
      sheetSub.textContent = selectedStart ? `${selectedDuration} 分钟 · ${zoneLabel()}` : coarse.matches ? '点按，或长按后上下滑动' : '点按或拖动选择';
      sheetAction.textContent = sheetOpen ? '收起 ↓' : direct ? '填写预约 ↑' : '填写申请 ↑';
    }
    syncLook();
    updateOpenControls();
  }

  function syncForm() {
    if (!week || !dateField || !timeField || !durationField || submitted) return;
    if (mode === 'direct' && !weekVerified && selectedStart) {
      dateField.disabled = true;
      timeField.disabled = true;
      durationField.disabled = true;
      return;
    }
    const dates = week.days.filter(day => availableSlots(day).length);
    if (!dates.some(day => day.date === selectedDate)) selectedDate = '';
    const slots = availableSlots(dates.find(day => day.date === selectedDate));
    if (!slots.some(slot => slot.startAt === selectedStart)) selectedStart = 0;
    const lengths = durations();
    if (!lengths.includes(selectedDuration)) selectedDuration = lengths.at(-1) ?? 60;
    dateField.innerHTML = '<option value="">选择日期</option>' + dates.map(day => `<option value="${e(day.date)}">${shortDate(day.date)} ${weekdays[week!.days.indexOf(day)]}</option>`).join('');
    timeField.innerHTML = '<option value="">选择时间</option>' + slots.map(slot => `<option value="${slot.startAt}">${time(slot.startAt)}</option>`).join('');
    durationField.innerHTML = lengths.map(length => `<option value="${length}">${length} 分钟</option>`).join('');
    dateField.value = selectedDate;
    timeField.value = selectedStart ? String(selectedStart) : '';
    durationField.value = String(selectedDuration);
    dateField.disabled = !dates.length;
    timeField.disabled = !slots.length;
    durationField.disabled = !lengths.length;
    if (choice) choice.textContent = selectedStart
      ? `已选择 ${shortDate(selectedDate)} ${time(selectedStart)}–${time(selectedStart + selectedDuration * minute)}（${zoneLabel()}）`
      : '尚未选择时间';
    if (visitorTime) {
      const localStart = new Date(selectedStart);
      visitorTime.hidden = !selectedStart || zone() === Intl.DateTimeFormat().resolvedOptions().timeZone
        || (zone() === DEFAULT_RULES.timeZone && localStart.getTimezoneOffset() === -480);
      if (!visitorTime.hidden) {
        const localEnd = new Date(selectedStart + selectedDuration * minute);
        const formatter = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
        visitorTime.textContent = `你的设备时间 ${formatter.format(localStart)} – ${formatter.format(localEnd)}`;
      }
    }
  }

  function drawPeriod(currentDay?: Day) {
    if (!week) return;
    const year = week.weekStart.slice(0, 4);
    if (view === 'day' && currentDay) {
      const weekday = weekdays[week.days.indexOf(currentDay)];
      range.textContent = `${shortDate(currentDay.date)} · ${weekday}${currentDay.date === dateAt(now()) ? ' · 今天' : ''}`;
      periodNote.textContent = `${currentDay.date.slice(0, 4)} 年 ${Number(currentDay.date.slice(5, 7))} 月`;
      return;
    }
    const last = week.days.at(-1)!.date;
    const lastYear = last.slice(0, 4);
    range.textContent = `${shortDate(week.weekStart)} – ${lastYear === year ? '' : `${lastYear} 年 `}${shortDate(last)}`;
    periodNote.textContent = `${year} 年 ${Number(week.weekStart.slice(5, 7))} 月`;
  }

  function cityOf(day: Day) {
    return weekVerified && showCity && day.date >= dateAt(now()) && typeof day.city === 'string' ? day.city.trim() : '';
  }

  function cityLabel(day: Day) {
    const city = cityOf(day);
    return city ? `<span class="booking-location-label" title="${e(city)}">${pin}<span>${e(city)}</span></span>` : '';
  }

  function sessionCapacity(session: OpenSession) {
    return session.remaining === null ? '名额不限' : session.remaining === 0 ? '已约满' : `剩余 ${session.remaining} 个名额`;
  }

  function openSessionList(days: Day[]) {
    if (!allowOpen || !weekVerified) return '';
    const sessions = openSessions().filter(session => days.some(day => day.date === dateAt(session.startAt)));
    if (!sessions.length) return showCalendar || allowRequest ? '' : '<p class="booking-caption">这段日期暂时没有开放局。</p>';
    return `<div class="booking-open-list" aria-label="开放局列表">${sessions.map(session => `<button type="button"
      class="booking-open-card booking-open-slot--${session.color}${session.remaining === 0 ? ' booking-open-full' : ''}"
      data-open-session="${e(session.id)}"${session.remaining === 0 ? ' disabled' : ''}>
      <strong>${e(session.emoji)} ${e(session.title)}</strong>
      <span>${shortDate(dateAt(session.startAt))} ${time(session.startAt)}–${time(session.endAt)}</span>
      <span class="booking-open-capacity">${sessionCapacity(session)}${session.approvalRequired ? ' · 需确认' : ''}</span>
    </button>`).join('')}</div>`;
  }

  function showOpenMessage(text: string, error = false) {
    const status = openDialog?.querySelector<HTMLElement>('[data-open-message]');
    if (!status) return;
    status.textContent = text;
    status.classList.toggle('error', error);
  }

  function updateOpenControls() {
    if (!openDialog?.open || !selectedOpen || openReceipt) return;
    const current = openSessions().find(session => session.id === selectedOpen!.id);
    const fields = openDialog.querySelector<HTMLFieldSetElement>('fieldset');
    const button = openDialog.querySelector<HTMLButtonElement>('[type="submit"]');
    const close = openDialog.querySelector<HTMLButtonElement>('[data-open-close]');
    const capacity = openDialog.querySelector<HTMLElement>('[data-open-capacity]');
    if (fields) fields.disabled = openSubmitting;
    if (button) {
      button.disabled = openSubmitting || preview || !current || current.remaining === 0;
      button.textContent = openSubmitting ? '正在提交…' : selectedOpen.approvalRequired ? '提交预约申请' : '确认预约';
    }
    if (close) close.disabled = openSubmitting;
    if (capacity) capacity.textContent = current ? sessionCapacity(current) : weekRequest ? '正在核对场次信息…' : '这场活动暂时无法预约。';
  }

  function showOpenSession(id: string) {
    const session = openSessions().find(item => item.id === id);
    if (!openDialog || !session || session.remaining === 0 || submitting || openSubmitting) return;
    selectedOpen = session;
    openReceipt = false;
    if (calendarDownload) URL.revokeObjectURL(calendarDownload);
    calendarDownload = undefined;
    let mapUrl = '';
    try {
      const url = new URL(session.mapUrl);
      if (url.protocol === 'https:' && !url.username && !url.password) mapUrl = url.href;
    } catch { /* A map link is optional. */ }
    openDialog.innerHTML = `<div class="booking-section-head"><h2 id="booking-open-title">${e(session.emoji)} ${e(session.title)}</h2>
      <button class="text-button" type="button" data-open-close aria-label="关闭开放局详情">关闭</button></div>
      <div class="booking-open-details">
        <p>${shortDate(dateAt(session.startAt))} ${time(session.startAt)}–${time(session.endAt)}（${zoneLabel()}）</p>
        ${session.location ? `<p>${e(session.location)}</p>` : ''}
        ${session.description ? `<p class="booking-open-description">${e(session.description)}</p>` : ''}
        ${mapUrl ? `<p><a href="${e(mapUrl)}" target="_blank" rel="noopener noreferrer">查看地图 ↗</a></p>` : ''}
        <p class="booking-open-capacity" data-open-capacity>${sessionCapacity(session)}</p>
      </div>
      <form class="booking-form" data-open-form method="post">
        <fieldset class="booking-fields">
          <label>姓名<input name="name" required maxlength="80" autocomplete="name"></label>
          <label>邮箱${session.emailRequired ? '' : '（选填）'}<input name="email" type="email" maxlength="254" autocomplete="email"${session.emailRequired ? ' required' : ''}></label>
          <label class="booking-honeypot" aria-hidden="true">请留空<input name="website" tabindex="-1" autocomplete="off"></label>
        </fieldset>
        <p class="booking-caption">${preview ? '当前为预览，无法提交。' : session.approvalRequired ? '提交后请等待邀请人确认。' : '确认后预约立即生效。'}${!preview && !session.emailRequired ? ' 留下邮箱可收到确认通知。' : ''}</p>
        <div class="booking-actions"><button class="primary" type="submit">${session.approvalRequired ? '提交预约申请' : '确认预约'}</button></div>
        <p class="booking-message" data-open-message role="status" aria-live="polite"></p>
      </form>`;
    if (!openDialog.open) openDialog.showModal();
    updateOpenControls();
  }

  async function submitOpenSession(session: OpenSession, draft: { name: string; email?: string; website: string }, submissionId: string) {
    if (!alive || !openDialog || !weekVerified || preview || openSubmitting || openReceipt) return;
    openSubmitting = true;
    showOpenMessage('正在提交…');
    updateControls();
    let refresh = false;
    try {
      const result = await send(`/invite/open/${encodeURIComponent(session.id)}`, { ...draft, submissionId });
      if (!alive) return;
      if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true
        || !('status' in result) || !['confirmed', 'pending'].includes(String(result.status))) throw new Error('Invalid confirmation');
      openReceipt = true;
      openSubmissions.delete(session.id);
      const confirmed = result.status === 'confirmed';
      if (confirmed && 'calendar' in result && typeof result.calendar === 'string' && result.calendar.length < 128 * 1024
        && result.calendar.startsWith('BEGIN:VCALENDAR')) {
        calendarDownload = URL.createObjectURL(new Blob([result.calendar], { type: 'text/calendar;charset=utf-8' }));
      }
      const mail = confirmed && draft.email ? 'mailStatus' in result && result.mailStatus === 'sent'
        ? '确认通知已发出。' : '邮件暂未确认发出，请保留当前结果。' : '';
      openDialog.innerHTML = `<div class="booking-section-head"><h2 id="booking-open-title">${confirmed ? '预约已确认' : '已收到预约申请'}</h2>
        <button class="text-button" type="button" data-open-close>关闭</button></div>
        <div class="booking-receipt booking-open-receipt" role="status"><strong>${e(session.emoji)} ${e(session.title)}</strong>
          <p>${shortDate(dateAt(session.startAt))} ${time(session.startAt)}–${time(session.endAt)}（${zoneLabel()}）</p>
          <p>${confirmed ? '预约已生效。' : '请等待邀请人确认。'}${mail}</p>
          ${calendarDownload ? `<p><a class="text-button" href="${e(calendarDownload)}" download="appointment.ics">添加到日历</a></p>` : ''}
        </div>`;
      refresh = true;
    } catch (error) {
      if (!alive) return;
      if (error instanceof InvitationError && error.status === 401) { unavailable(); return; }
      if (error instanceof InvitationError && error.code === 'OPEN_FULL') {
        showOpenMessage('这场活动刚刚约满，请选择其他场次。', true);
        refresh = true;
      } else if (error instanceof InvitationError && (error.status === 404 || error.code === 'SLOT_UNAVAILABLE')) {
        showOpenMessage('这场活动已无法预约，请选择其他场次。', true);
        refresh = true;
      } else if (error instanceof InvitationError && error.code === 'REQUESTS_DISABLED') {
        showOpenMessage('邀请人暂未开放在线预约，请稍后再试。', true);
        refresh = true;
      } else if (error instanceof InvitationError && error.status === 429) {
        showOpenMessage('预约操作过于频繁，请稍后再试。', true);
      } else if (error instanceof InvitationError && error.code === 'SUBMISSION_CHANGED') {
        openSubmissions.delete(session.id);
        showOpenMessage('信息与原提交不一致，请核对后重新提交。', true);
      } else if (error instanceof InvitationError && error.status === 400) {
        showOpenMessage('请检查姓名和邮箱后重试。', true);
      } else {
        showOpenMessage('暂时无法确认预约结果，请重新核对这次提交。', true);
        const retry = document.createElement('button');
        retry.type = 'button'; retry.className = 'text-button'; retry.textContent = '重新确认提交';
        retry.addEventListener('click', () => void submitOpenSession(session, draft, submissionId));
        openDialog.querySelector('[data-open-message]')?.append(retry);
      }
    } finally {
      openSubmitting = false;
      if (alive) {
        updateControls();
        if (refresh && week) void loadWeek(week.week);
      }
    }
  }

  openDialog?.addEventListener('click', event => {
    if (!openSubmitting && (event.target as Element).closest('[data-open-close]')) openDialog.close();
  });
  openDialog?.addEventListener('cancel', event => { if (openSubmitting) event.preventDefault(); });
  openDialog?.addEventListener('close', () => {
    const id = selectedOpen?.id;
    selectedOpen = undefined;
    if (calendarDownload) URL.revokeObjectURL(calendarDownload);
    calendarDownload = undefined;
    if (id) calendar?.querySelector<HTMLButtonElement>(`button[data-open-session="${CSS.escape(id)}"]:not(:disabled)`)?.focus({ preventScroll: true });
  });
  openDialog?.addEventListener('submit', event => {
    event.preventDefault();
    const form = (event.target as HTMLFormElement);
    const session = openSessions().find(item => item.id === selectedOpen?.id);
    if (!session || session.remaining === 0 || preview || openSubmitting || openReceipt || !form.reportValidity()) return;
    const fields = new FormData(form);
    const name = String(fields.get('name') ?? '').trim();
    const inputEmail = String(fields.get('email') ?? '').trim();
    const email = inputEmail ? parseEmailAddress(inputEmail) : undefined;
    if (!name || (inputEmail && !email) || (session.emailRequired && !email)) {
      showOpenMessage('请填写姓名，并检查邮箱是否完整。', true);
      return;
    }
    const draft = { name, ...(email ? { email } : {}), website: String(fields.get('website') ?? '') };
    const body = JSON.stringify(draft);
    if (openSubmissions.get(session.id)?.body !== body) openSubmissions.set(session.id, { body, id: crypto.randomUUID() });
    void submitOpenSession(session, draft, openSubmissions.get(session.id)!.id);
  });

  function drawCalendar() {
    if (!week) return;
    if (gesture) cancelGesture(gesture);
    const instant = now();
    const today = dateAt(instant);
    const days = week.days;
    const currentDay = days.find(day => day.date === visibleDay) ?? days.find(day => day.date === today) ?? days[0];
    visibleDay = currentDay.date;
    drawPeriod(currentDay);
    if (!calendar) return;
    const { start, end, stepMinutes, leadMinutes } = week.grid;
    const step = stepMs();
    const rowCount = (end - start) / stepMinutes;
    const daySlots = new Map(days.map(day => [day.date, new Map(day.slots.map(slot => [slot.localMinute, slot] as const))]));
    const showAvailability = availabilityReady();
    const selectedEnd = selectedStart + selectedDuration * minute;
    const stateAt = (slot: Slot | undefined): CalendarState => {
      if (!slot) return 'unavailable';
      if (expired(slot.startAt, instant, leadMinutes) || slot.state === 'expired') return 'expired';
      if (showAvailability && slot?.availability) {
        return slot.availability === 'blocked' || (slot.availability === 'busy' && hideBusy) ? 'unavailable' : slot.availability;
      }
      return slot?.state ?? 'unavailable';
    };
    const showSelection = Boolean(selectedStart && (mode !== 'direct' || showAvailability));
    const inSelection = (startAt: number) => showSelection && startAt >= selectedStart && startAt < selectedEnd;
    const sessions = openSessions();
    const slotMarkup = (day: Day, row: number) => {
      const localMinute = start + row * stepMinutes;
      const slots = daySlots.get(day.date)!;
      const slot = slots.get(localMinute);
      if (!slot) return '<span class="booking-slot unavailable" aria-label="该当地时间不存在"></span>';
      const startAt = slot.startAt;
      const session = sessions.find(item => item.startAt < startAt + step && item.endAt > startAt);
      if (session) {
        const first = row === 0 || session.startAt >= startAt;
        const last = row === rowCount - 1 || session.endAt <= startAt + step;
        const label = `${shortDate(dateAt(session.startAt))} ${time(session.startAt)}–${time(session.endAt)} ${session.title}，${sessionCapacity(session)}`;
        return `<button type="button" class="booking-slot booking-open-slot booking-open-slot--${session.color}${session.remaining === 0 ? ' booking-open-full' : ''}${first ? '' : ' joins-before'}${last ? '' : ' joins-after'}"
          data-open-session="${e(session.id)}" title="${e(label)}" aria-label="${e(label)}"${first ? '' : ' tabindex="-1"'}${session.remaining === 0 ? ' disabled' : ''}>
          ${first ? `<span><span class="booking-open-slot-title">${e(session.emoji)} ${e(session.title)}</span><small class="booking-open-slot-time">${time(session.startAt)}–${time(session.endAt)}</small>${session.remaining === 0 ? '<span class="booking-open-slot-status">已约满</span>' : ''}</span>` : ''}
        </button>`;
      }
      const state = stateAt(slot);
      const chosen = Boolean(slot && canChoose(slot) && !submitted);
      const selected = state !== 'expired' && inSelection(startAt);
      const first = selected && startAt === selectedStart;
      const last = selected && startAt + step >= selectedEnd;
      const status = selected ? '已选择' : stateNames[state];
      const action = chosen && !selected && mode === 'request' && state !== 'request' ? '，可发邮件申请' : '';
      const label = `${shortDate(day.date)} ${time(startAt)} ${status}${action}`;
      const busy = state === 'busy' && !selected;
      const inRun = !selected && (state === 'busy' || state === 'request' || state === 'available');
      const sameRun = (other: Slot | undefined) => Boolean(other) && stateAt(other) === state && !inSelection(other!.startAt)
        && !sessions.some(item => item.startAt < other!.startAt + step && item.endAt > other!.startAt);
      const joinBefore = inRun && row > 0 && sameRun(slots.get(localMinute - stepMinutes));
      const joinAfter = inRun && row < rowCount - 1 && sameRun(slots.get(localMinute + stepMinutes));
      const handles = chosen && selected && hasForm
        ? `${first ? '<span class="booking-handle booking-handle-start" data-handle="start" aria-hidden="true"></span>' : ''}${last ? '<span class="booking-handle booking-handle-end" data-handle="end" aria-hidden="true"></span>' : ''}` : '';
      const contents = (first ? `<span aria-hidden="true">✓<span class="booking-start-time"> ${time(startAt)}</span></span>`
        : busy && !joinBefore ? '<span aria-hidden="true">已占用</span>'
        : chosen && !busy && !selected ? `<span class="booking-slot-time" aria-hidden="true">${time(startAt)}</span>` : '') + handles;
      const classes = `booking-slot ${state}${selected ? ' selected' : ''}${first ? ' selection-first' : ''}${last ? ' selection-last' : ''}${joinBefore ? ' joins-before' : ''}${joinAfter ? ' joins-after' : ''}`;
      return chosen
        ? `<button class="${classes}" type="button" data-slot="${startAt}" title="${label}" aria-label="${label}" aria-pressed="${first}">${contents}</button>`
        : `<span class="${classes}" role="img" aria-label="${label}">${contents}</span>`;
    };
    const dayLabel = (day: Day, index: number) => `<span class="booking-date-number">${dateNumber(day.date)}</span><span class="booking-weekday">${weekdays[index]}</span>`;
    const current = (day: Day) => day.date === today ? ' aria-current="date"' : '';
    const selection = showSelection && hasForm && !submitted
      ? `<div class="booking-range-chip"><span><strong>已选择</strong> ${shortDate(selectedDate)} ${time(selectedStart)}–${time(selectedEnd)}</span><button type="button" class="text-button booking-jump" data-jump>${mode === 'direct' ? '填写预约' : '填写申请'} ↓</button></div>`
      : '';
    const dayView = view === 'day';
    const visibleDays = dayView ? [currentDay] : days;
    const column = (day: Day) => !dayView && days.indexOf(day) >= 5 ? ' class="booking-weekend"' : '';
    const rows = Array.from({ length: rowCount }, (_, row) => {
      const localMinute = start + row * stepMinutes;
      const hour = localMinute % 60 === 0;
      const clock = clockOf(localMinute);
      return `<tr${hour ? ' class="booking-hour"' : ''}><th scope="row"${hour ? '' : ' class="booking-half-hour"'}>${clock}</th>${visibleDays.map(day => `<td${column(day)}>${slotMarkup(day, row)}</td>`).join('')}</tr>`;
    }).join('');
    calendar.innerHTML = `
      ${dayView ? `<div class="booking-days" role="group" aria-label="本周日期">${days.map((day, index) => `<button type="button" data-day="${e(day.date)}" aria-label="${weekdays[index]} ${shortDate(day.date)}" aria-pressed="${day === currentDay}"${current(day)}>${dayLabel(day, index)}</button>`).join('')}</div>` : ''}
      <table class="booking-time-grid ${dayView ? 'booking-day-grid' : 'booking-week-grid'}" data-step="${stepMinutes}" aria-label="${dayView ? '当日' : '本周'}时间网格（${zoneLabel()}）">
        <thead>
          ${dayView ? '' : `<tr><th scope="col">时间</th>${days.map((day, index) => `<th scope="col"${column(day)}>
            <button type="button" data-open-day="${e(day.date)}" aria-label="${weekdays[index]} ${shortDate(day.date)}，查看当天"${current(day)}>${dayLabel(day, index)}</button>
          </th>`).join('')}</tr>`}
          <tr class="booking-location-row"><th scope="row">全天</th>${visibleDays.map(day => `<td${column(day)}>${cityLabel(day)}</td>`).join('')}</tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>${selection}`;
    placeNowLine();
  }

  function placeNowLine() {
    calendar?.querySelector('.booking-now')?.remove();
    if (!week || !calendar) return;
    const instant = now();
    const today = dateAt(instant);
    if (view === 'day' ? visibleDay !== today : !week.days.some(day => day.date === today)) return;
    const { start, end, stepMinutes } = week.grid;
    const minuteNow = minuteOf(time(instant));
    if (minuteNow < start || minuteNow >= end) return;
    const table = calendar.querySelector<HTMLTableElement>('table');
    const row = table?.tBodies[0]?.rows[Math.floor((minuteNow - start) / stepMinutes)];
    const firstCell = row?.cells[1];
    if (!table || !row || !firstCell) return;
    const frame = calendar.getBoundingClientRect(), rowBox = row.getBoundingClientRect();
    const cellBox = firstCell.getBoundingClientRect(), tableBox = table.getBoundingClientRect();
    const line = document.createElement('div');
    line.className = 'booking-now';
    line.setAttribute('aria-hidden', 'true');
    line.innerHTML = `<span>${time(instant)}</span>`;
    line.style.top = `${rowBox.top - frame.top + rowBox.height * (((minuteNow - start) % stepMinutes) / stepMinutes)}px`;
    line.style.left = `${cellBox.left - frame.left}px`;
    line.style.width = `${tableBox.right - cellBox.left}px`;
    calendar.append(line);
  }

  function syncSelection() { syncForm(); drawCalendar(); updateControls(); }

  function scheduleExpiry() {
    window.clearTimeout(expiryTimer);
    const deadlines = openSessions().map(session => session.startAt);
    if (availabilityReady() && week?.validUntil !== undefined) deadlines.push(week.validUntil);
    if (deadlines.length) expiryTimer = window.setTimeout(refreshClock, Math.max(1, Math.ceil(Math.min(...deadlines) - now())));
  }

  function setWeek(data: Week, edge?: 'first' | 'last') {
    const sameWeek = week?.weekStart === data.weekStart && week.grid.timeZone === data.grid.timeZone;
    const active = document.activeElement;
    const focused = sameWeek && calendar?.contains(active) ? active : undefined;
    const focusKey = focused?.getAttributeNames().find(name => name.startsWith('data-'));
    if (!sameWeek) {
      selectedDate = '';
      selectedStart = 0;
      visibleDay = edge ? data.days[edge === 'first' ? 0 : data.days.length - 1].date : '';
    }
    week = data;
    if (weekVerified) {
      directOffered = allowDirect && availabilityReady();
      if (!directOffered && allowRequest) mode = 'request';
    }
    readAt = performance.now();
    lastTick = Math.floor((now() + data.grid.leadMinutes * minute) / stepMs());
    scheduleExpiry();
    syncSelection();
    if (focused && focusKey) {
      const value = CSS.escape(focused.getAttribute(focusKey)!);
      calendar?.querySelector<HTMLButtonElement>(`button[${focusKey}="${value}"]`)?.focus({ preventScroll: true });
    }
  }

  async function loadWeek(offset: number, edge?: 'first' | 'last', background = false) {
    if (!alive || submitting || openSubmitting) return;
    weekRequest?.abort();
    const request = new AbortController();
    weekRequest = request;
    if (!background) {
      weekVerified = false;
      if (week && offset !== week.week) {
        const grid = week.grid;
        const nowAt = Math.floor(now());
        const weekStart = shiftDate(week.weekStart, (offset - week.week) * 7);
        const days = Array.from({ length: 7 }, (_, index) => {
          const date = shiftDate(weekStart, index);
          const slots: Slot[] = [];
          for (let localMinute = grid.start; localMinute < grid.end; localMinute += grid.stepMinutes) {
            const startAt = ruleTimestamp(date, localMinute, grid.timeZone);
            if (Number.isFinite(startAt)) slots.push({ startAt, localMinute, state: 'unavailable' });
          }
          return { date, slots };
        });
        setWeek({ ...week, week: offset, weekStart, now: nowAt, days, canSubmit: false, canBook: false }, edge);
      }
      feedback.textContent = week ? '正在核对本周信息…' : '正在读取周历…';
      updateControls();
    }
    try {
      const response = await send(`/invite/calendar?week=${offset}`, undefined, request.signal);
      if (!alive || weekRequest !== request || (background && (submitting || openSubmitting))) return;
      const data = readWeek(response);
      weekVerified = true;
      feedback.textContent = '';
      setWeek(data, edge);
    } catch (error) {
      if (!alive || weekRequest !== request) return;
      if (error instanceof InvitationError && [401, 403, 404].includes(error.status)) { unavailable(); return; }
      if (background && weekVerified) return;
      syncSelection();
      feedback.textContent = week ? '暂时无法核对本周信息，当前显示上次读取的时段。' : '暂时无法读取周历。';
      const retry = document.createElement('button');
      retry.type = 'button'; retry.className = 'text-button'; retry.textContent = '重试';
      retry.addEventListener('click', () => void loadWeek(offset, edge));
      feedback.append(retry);
    } finally {
      if (weekRequest === request) {
        weekRequest = undefined;
        if (alive) updateControls();
      }
    }
  }

  function choose(startAt: number) {
    const date = dateAt(startAt);
    if (!availableSlots(week?.days.find(day => day.date === date)).some(slot => slot.startAt === startAt)) return;
    selectedDate = date; visibleDay = date; selectedStart = startAt;
    showRequestMessage('');
    syncSelection();
  }

  function showDay(date: string) {
    if (!week?.days.some(day => day.date === date)) return;
    view = 'day';
    visibleDay = date;
    if (!selectedStart && !submitted) selectedDate = date;
    syncSelection();
  }

  function move(delta: -1 | 1) {
    if (!week || submitting) return;
    if (view === 'day') {
      const day = week.days[week.days.findIndex(item => item.date === visibleDay) + delta];
      if (day) { showDay(day.date); return; }
    }
    const offset = week.week + delta;
    if (offset >= 0 && offset <= week.maxWeek) void loadWeek(offset, view === 'day' ? (delta === 1 ? 'first' : 'last') : undefined);
  }

  previous.addEventListener('click', () => move(-1));
  next.addEventListener('click', () => move(1));
  todayButton?.addEventListener('click', () => {
    if (!week || submitting) return;
    if (week.week !== 0) void loadWeek(0);
    else if (view === 'day') showDay(dateAt(now()));
  });
  for (const button of viewButtons) button.addEventListener('click', () => {
    view = button.dataset.calendarView === 'day' ? 'day' : 'week';
    drawCalendar();
    updateControls();
  });
  for (const button of modeButtons) button.addEventListener('click', () => {
    const nextMode = button.dataset.bookingMode === 'direct' ? 'direct' : 'request';
    if (submitting || mode === nextMode || (nextMode === 'direct' && !directOffered)) return;
    mode = nextMode;
    showRequestMessage('');
    syncSelection();
  });
  calendar?.addEventListener('click', event => {
    if (performance.now() < suppressClickUntil) { event.preventDefault(); return; }
    if (submitting || openSubmitting) return;
    const target = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!target) return;
    const date = target.dataset.day ?? target.dataset.openDay;
    if (target.dataset.openSession) {
      showOpenSession(target.dataset.openSession);
    } else if (date) {
      showDay(date);
      calendar.querySelector<HTMLButtonElement>(`[data-day="${visibleDay}"]`)?.focus({ preventScroll: true });
    } else if (target.dataset.slot) {
      const startAt = Number(target.dataset.slot);
      choose(startAt);
      calendar.querySelector<HTMLButtonElement>(`[data-slot="${startAt}"]`)?.focus({ preventScroll: true });
    } else if (target.hasAttribute('data-jump')) {
      sheetOpen = true;
      updateControls();
      actionTitle?.focus();
    }
  });

  // ---- Drag to select. Mouse: press and drag. Touch: long-press, then slide (plain swipes still scroll).
  // The handles on the selected block resize it with either input.
  function chooseRange(startAt: number, duration: number) {
    const date = dateAt(startAt);
    if (!availableSlots(week?.days.find(day => day.date === date)).some(slot => slot.startAt === startAt)) return;
    selectedDate = date; visibleDay = date; selectedStart = startAt; selectedDuration = duration;
    showRequestMessage('');
    syncSelection();
  }

  const allowedDurations = (slot: Slot) => (week?.durations ?? []).filter(length => (mode === 'direct' ? slot.bookableDurations : slot.requestDurations)?.includes(length));

  function beginGesture(event: PointerEvent, slotEl: HTMLElement, kind: Gesture['kind']): Gesture | undefined {
    if (!week) return undefined;
    const startAt = Number(slotEl.dataset.slot);
    const day = week.days.find(item => item.date === dateAt(startAt));
    const cell = slotEl.closest('td');
    const table = slotEl.closest('table');
    if (!day || !cell || !table) return undefined;
    const { start, stepMinutes } = week.grid;
    const byMinute = new Map(day.slots.map(slot => [slot.localMinute, slot] as const));
    const sessions = openSessions();
    const step = stepMs();
    const rows: DragRow[] = [];
    const cells: HTMLElement[] = [];
    [...table.tBodies[0].rows].forEach((tr, index) => {
      const slot = byMinute.get(start + index * stepMinutes);
      const covered = !slot || sessions.some(item => item.startAt < slot.startAt + step && item.endAt > slot.startAt);
      const selectable = !covered && canChoose(slot!);
      rows.push({ startAt: slot?.startAt ?? 0, selectable, durations: selectable ? allowedDurations(slot!) : [] });
      cells.push(tr.cells[cell.cellIndex].firstElementChild as HTMLElement);
    });
    const indexOf = (at: number) => rows.findIndex(row => row.startAt === at);
    const lastSelected = selectedStart + selectedDuration * minute - step;
    const anchor = kind === 'start' ? indexOf(lastSelected) : kind === 'end' ? indexOf(selectedStart) : indexOf(startAt);
    if (anchor < 0) return undefined;
    return {
      id: event.pointerId, touch: event.pointerType === 'touch', kind, anchor, rows, cells, column: cell.cellIndex, table,
      startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY,
      moved: kind !== 'create', active: false, painted: [],
    };
  }

  function gestureRow(g: Gesture) {
    const boxes = g.cells.map(cell => cell.parentElement!.getBoundingClientRect());
    return rowAtY(boxes.map(box => box.top), boxes.map(box => box.bottom), g.y);
  }

  function clearPreview(g: Gesture) {
    for (const el of g.painted) el.classList.remove('drag-preview', 'drag-first', 'drag-last', 'drag-origin');
    g.painted = [];
  }

  function updateGesture(g: Gesture) {
    if (!week || !calendar) return;
    const row = gestureRow(g);
    if (row !== g.anchor) g.moved = true;
    g.range = resolveDrag(g.rows, g.anchor, row, week.grid.stepMinutes, selectedDuration, g.moved);
    clearPreview(g);
    const origin = g.cells[g.anchor];
    origin?.classList.add('drag-origin');
    if (origin) g.painted.push(origin);
    if (g.range) {
      const covered = rangeRows(g.range, week.grid.stepMinutes);
      covered.forEach((index, order) => {
        const el = g.cells[index];
        if (!el) return;
        el.classList.add('drag-preview');
        if (order === 0) el.classList.add('drag-first');
        if (order === covered.length - 1) el.classList.add('drag-last');
        g.painted.push(el);
      });
    }
    if (g.tip) {
      g.tip.hidden = !g.range;
      if (g.range) {
        const startAt = g.rows[g.range.index].startAt;
        g.tip.textContent = `${time(startAt)}–${time(startAt + g.range.duration * minute)} · ${g.range.duration} 分钟`;
      }
      const frame = calendar.getBoundingClientRect();
      g.tip.style.left = `${Math.min(Math.max(g.x - frame.left, 64), Math.max(64, frame.width - 64))}px`;
      g.tip.style.top = `${g.y - frame.top - (g.touch ? 56 : 30)}px`;
    }
  }

  function activateGesture(g: Gesture) {
    if (g.active || !calendar) return;
    g.active = true;
    window.clearTimeout(g.timer);
    try { calendar.setPointerCapture(g.id); } catch { /* Capture only improves tracking. */ }
    document.body.classList.add('booking-dragging');
    if (g.touch && 'vibrate' in navigator) navigator.vibrate(12);
    g.tip = document.createElement('div');
    g.tip.className = 'booking-drag-tip';
    g.tip.setAttribute('aria-hidden', 'true');
    calendar.append(g.tip);
    updateGesture(g);
  }

  function cancelGesture(g: Gesture) {
    window.clearTimeout(g.timer);
    clearPreview(g);
    g.tip?.remove();
    document.body.classList.remove('booking-dragging');
    try { if (calendar?.hasPointerCapture(g.id)) calendar.releasePointerCapture(g.id); } catch { /* Already released. */ }
    if (gesture === g) gesture = undefined;
  }

  function finishGesture(g: Gesture) {
    const range = g.range;
    const startAt = range ? g.rows[range.index].startAt : 0;
    cancelGesture(g);
    if (!range) return;
    suppressClickUntil = performance.now() + 400;
    chooseRange(startAt, range.duration);
    calendar?.querySelector<HTMLElement>(`[data-slot="${startAt}"]`)?.focus({ preventScroll: true });
  }

  calendar?.addEventListener('pointerdown', event => {
    if (gesture || submitting || openSubmitting || submitted || !week || !event.isPrimary) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target as Element;
    const slotEl = target.closest<HTMLElement>('[data-slot]');
    if (!slotEl) return;
    const handle = target.closest<HTMLElement>('[data-handle]');
    const g = beginGesture(event, slotEl, handle ? (handle.dataset.handle === 'start' ? 'start' : 'end') : 'create');
    if (!g) return;
    gesture = g;
    if (g.kind !== 'create') {
      event.preventDefault();
      activateGesture(g);
    } else if (g.touch) {
      g.timer = window.setTimeout(() => { if (gesture === g) activateGesture(g); }, 260);
    }
  });
  calendar?.addEventListener('pointermove', event => {
    const g = gesture;
    if (!g || event.pointerId !== g.id) return;
    g.x = event.clientX;
    g.y = event.clientY;
    if (g.active) { updateGesture(g); return; }
    // Touch: any real movement before the long-press means the user is scrolling.
    if (g.touch) { if (Math.hypot(g.x - g.startX, g.y - g.startY) > 10) cancelGesture(g); return; }
    // Mouse: start once the pointer leaves the row it went down on.
    if (gestureRow(g) !== g.anchor) activateGesture(g);
  });
  const onPointerEnd = (event: PointerEvent) => {
    const g = gesture;
    if (!g || event.pointerId !== g.id) return;
    if (event.type === 'pointerup' && g.active) finishGesture(g);
    else cancelGesture(g);
  };
  window.addEventListener('pointerup', onPointerEnd);
  window.addEventListener('pointercancel', onPointerEnd);
  // Once a long-press has started a selection, stop the page from scrolling under the finger.
  calendar?.addEventListener('touchmove', event => { if (gesture?.active && event.cancelable) event.preventDefault(); }, { passive: false });
  calendar?.addEventListener('contextmenu', event => { if (gesture) event.preventDefault(); });
  calendar?.addEventListener('selectstart', event => { if (gesture) event.preventDefault(); });

  function onKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    if (gesture) { cancelGesture(gesture); return; }
    if (sheetOpen) { sheetOpen = false; updateControls(); sheetBar?.focus({ preventScroll: true }); }
  }
  document.addEventListener('keydown', onKeydown);

  for (const button of lookButtons) button.addEventListener('click', () => {
    setLook({ skin: button.dataset.lookSkin === 'apple' ? 'apple' : 'compact' });
    syncLook();
    placeNowLine();
  });
  schemeButton?.addEventListener('click', () => {
    setLook({ scheme: effectiveScheme() === 'dark' ? 'light' : 'dark' });
    syncLook();
  });
  sheetBar?.addEventListener('click', () => { sheetOpen = !sheetOpen; updateControls(); });

  dateField?.addEventListener('change', () => {
    selectedDate = dateField.value; visibleDay = selectedDate || visibleDay; selectedStart = 0;
    syncSelection();
  });
  timeField?.addEventListener('change', () => {
    if (timeField.value) choose(Number(timeField.value));
    else { selectedStart = 0; syncSelection(); }
  });
  durationField?.addEventListener('change', () => { selectedDuration = Number(durationField.value); syncSelection(); });

  function readDraft() {
    const fields = new FormData(form!);
    const field = (name: string) => String(fields.get(name) ?? '').trim();
    return {
      name: field('name'), email: field('email'), startAt: selectedStart, duration: selectedDuration,
      meetingType: field('meetingType'), notes: field('notes'), website: field('website'),
    };
  }

  async function submitAttempt(draft: ReturnType<typeof readDraft>, submissionId: string, bookingMode: BookingMode) {
    if (!alive || !form || !week || !weekVerified || preview || submitting || submitted) return;
    const direct = bookingMode === 'direct';
    submitting = true;
    let refreshWeek: number | undefined;
    showRequestMessage('正在提交申请…');
    updateControls();
    try {
      const response = await send(direct ? '/invite/direct' : '/invite/requests', { ...draft, submissionId });
      if (!alive) return;
      if (!response || typeof response !== 'object' || !('ok' in response) || response.ok !== true) throw new Error('Invalid confirmation');
      submitted = true;
      delete lastSubmissions.request;
      delete lastSubmissions.direct;
      form.reset();
      const title = direct ? '预约已确认' : '已收到申请，等待确认';
      const detail = direct
        ? 'mailStatus' in response && response.mailStatus === 'sent' ? '确认邮件已发出。' : '预约已生效，确认邮件暂未确认发出。'
        : '邀请人确认后会通过邮件回复。';
      const confirmedTime = direct && 'startAt' in response && 'endAt' in response
        && typeof response.startAt === 'number' && typeof response.endAt === 'number'
        && Number.isFinite(new Date(response.startAt).getTime())
        && Number.isFinite(new Date(response.endAt).getTime())
        ? `<p>${shortDate(dateAt(response.startAt))} ${time(response.startAt)}–${time(response.endAt)}（${zoneLabel()}）</p>` : '';
      root.querySelector<HTMLElement>('[data-request-content]')!.innerHTML = `<div class="booking-receipt" role="status"><strong>${title}</strong>${confirmedTime}<p>${detail}</p></div>`;
      drawCalendar();
    } catch (error) {
      if (!alive) return;
      if (error instanceof InvitationError && (error.status === 401 || error.status === 404)) { unavailable(); return; }
      if (error instanceof InvitationError && error.status === 429) {
        showRequestMessage(direct ? '预约操作过于频繁，请稍后再试。' : '申请操作过于频繁，请稍后再试。也可复制申请文字。', true);
      } else if (error instanceof InvitationError && error.code === 'REQUESTS_DISABLED') {
        if (direct) {
          week.canBook = false;
          refreshWeek = week.week;
          showRequestMessage('暂时无法直接预约。正在重新核对空闲时段。', true);
        } else {
          week.canSubmit = false;
          showRequestMessage('在线申请暂未开启。可复制申请文字发给邀请人。', true);
        }
      } else if (error instanceof InvitationError && ['SLOT_UNAVAILABLE', 'SLOT_CONFLICT', 'BOOKING_LIMIT_REACHED'].includes(error.code)) {
        selectedStart = 0;
        refreshWeek = week.week;
        showRequestMessage(direct ? '这个时段已无法预约，请选择其他时间。' : '这个时段已经不能申请了，请选择其他时间。', true);
      } else if (error instanceof InvitationError && error.code === 'SUBMISSION_CHANGED') {
        delete lastSubmissions[bookingMode];
        showRequestMessage('表单内容与原提交不一致，请核对后重新提交。', true);
      } else if (error instanceof InvitationError && error.status === 400) {
        syncSelection();
        showRequestMessage('请检查所选时间和表单信息后重试。', true);
      } else {
        showRequestMessage(direct ? '暂时无法确认预约结果，请重新确认这次提交。' : '暂时无法确认提交结果。可重新确认这次提交，或复制申请文字发给邀请人。', true);
        const retry = document.createElement('button');
        retry.type = 'button'; retry.className = 'text-button'; retry.textContent = '重新确认提交';
        retry.addEventListener('click', () => void submitAttempt(draft, submissionId, bookingMode));
        message?.append(retry);
      }
    } finally {
      submitting = false;
      if (alive) updateControls();
      if (refreshWeek !== undefined) void loadWeek(refreshWeek);
    }
  }

  form?.addEventListener('submit', event => {
    event.preventDefault();
    if (!canSubmitCurrentMode() || preview || submitting || submitted) return;
    if (!hasValidSelection()) {
      syncSelection();
      showRequestMessage(mode === 'direct' ? '请选择仍可预约的日期、时间和时长。' : '请选择仍可申请的日期、时间和时长。', true);
      return;
    }
    const draft = readDraft();
    const email = parseEmailAddress(draft.email);
    if (!draft.name || !email) { showRequestMessage('请填写姓名和有效邮箱。', true); return; }
    draft.email = email;
    const body = JSON.stringify(draft);
    if (lastSubmissions[mode]?.body !== body) lastSubmissions[mode] = { body, id: crypto.randomUUID() };
    void submitAttempt(draft, lastSubmissions[mode]!.id, mode);
  });

  copyButton?.addEventListener('click', async () => {
    if (mode !== 'request' || submitting || submitted) return;
    if (!hasValidSelection()) { showRequestMessage('请先选择想申请的时间。', true); return; }
    const draft = readDraft();
    const text = [
      '你好，我想申请见面时间。',
      `${selectedDate} ${time(selectedStart)}–${time(selectedStart + selectedDuration * minute)}（${zoneLabel()}）`,
      `见面方式：${draft.meetingType === 'in-person' ? '线下' : '线上'}`,
      `姓名：${draft.name}`, `邮箱：${draft.email}`, ...(draft.notes ? [`备注：${draft.notes}`] : []),
    ].join('\n');
    const copied = await copyText(text);
    if (!alive || submitted || mode !== 'request') return;
    if (manualCopy) {
      manualCopy.hidden = copied;
      const field = manualCopy.querySelector('textarea')!;
      field.value = copied ? '' : text;
      if (!copied) { field.focus(); field.select(); }
    }
    showRequestMessage(copied ? '申请文字已复制，可发给邀请人。' : '请手动复制下方的申请文字。');
  });

  function refreshClock() {
    if (!alive || !week || submitting || openSubmitting || document.hidden || gesture?.active) return;
    if (week.days.at(-1)!.date < dateAt(now())) { void loadWeek(0); return; }
    if (!weekRequest && weekVerified && week.availability === 'ready' && week.validUntil !== undefined && now() >= week.validUntil) {
      void loadWeek(week.week);
      return;
    }
    if (week.openSessions?.some(session => session.startAt <= now())) {
      week.openSessions = week.openSessions.filter(session => session.startAt > now());
      syncSelection();
      scheduleExpiry();
    }
    const tick = Math.floor((now() + week.grid.leadMinutes * minute) / stepMs());
    if (tick !== lastTick) { lastTick = tick; syncSelection(); } else placeNowLine();
    if (!weekRequest && weekVerified && performance.now() - readAt >= 60_000) void loadWeek(week.week, undefined, true);
  }
  const onResize = () => { if (!gesture) placeNowLine(); };
  window.addEventListener('resize', onResize);
  const timer = window.setInterval(refreshClock, 30_000);
  document.addEventListener('visibilitychange', refreshClock);
  void loadWeek(0);
  return () => {
    alive = false;
    weekRequest?.abort();
    weekRequest = undefined;
    delete lastSubmissions.request;
    delete lastSubmissions.direct;
    openSubmissions.clear();
    if (calendarDownload) URL.revokeObjectURL(calendarDownload);
    openDialog?.close();
    openDialog?.remove();
    window.removeEventListener('resize', onResize);
    window.removeEventListener('pointerup', onPointerEnd);
    window.removeEventListener('pointercancel', onPointerEnd);
    document.removeEventListener('keydown', onKeydown);
    if (gesture) cancelGesture(gesture);
    window.clearTimeout(expiryTimer);
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', refreshClock);
  };
}
