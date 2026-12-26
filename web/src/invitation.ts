import type { createGate } from './gate';
import { isInviteToken } from './invite-link';
import { registerLookTarget } from './booking-look';
import { InvitationError, renderInvitationBooking } from './invitation-booking';
import { copyText, escapeHtml as e, formatTime, moduleNames, siteMark } from './ui';

interface Invitation {
  preview: boolean;
  expiresAt: string | number;
  permissions: { modules: string[]; modes: string[]; hideBusy?: boolean };
  profile: { displayName: string };
  content?: Record<string, string>;
}

const WELCOME_DWELL_MS = 2500;

function monogramFor(name: string): string {
  const clean = name.trim();
  if (!clean) return siteMark;
  const latin = clean.match(/[A-Za-z0-9]+/g);
  if (latin && latin.join('').length === clean.replace(/\s+/g, '').length) {
    const letters = latin.length >= 2 ? latin[0][0] + latin[1][0] : latin[0].slice(0, 2);
    return `<span class="host-monogram-text" aria-hidden="true">${e(letters.toUpperCase())}</span>`;
  }
  return `<span class="host-monogram-text" aria-hidden="true">${e([...clean][0] ?? '')}</span>`;
}

function renderContactLines(raw: string): string {
  const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length) return '<p class="invitation-empty">该内容正在准备中。</p>';
  return `<div class="invitation-contact-list">${lines.map((line, index) => `
    <div class="invitation-contact-item">
      <span class="invitation-contact-value">${e(line)}</span>
      <button type="button" class="invitation-copy-chip" data-copy-index="${index}">复制</button>
    </div>`).join('')}</div>`;
}

export function renderInvitation(root: HTMLElement, token: string, gate: ReturnType<typeof createGate>): () => void {
  const controller = new AbortController();
  let alive = true;
  let localToken = token;
  let disposeLook: (() => void) | undefined;
  let disposeBooking: (() => void) | undefined;
  async function send(path: string, body?: object, signal?: AbortSignal): Promise<unknown> {
    if (!__API_BASE_URL__) throw new Error('API unavailable');
    const request = new AbortController();
    const abort = () => request.abort();
    if (controller.signal.aborted || signal?.aborted) abort();
    controller.signal.addEventListener('abort', abort, { once: true });
    signal?.addEventListener('abort', abort, { once: true });
    const timeout = window.setTimeout(abort, 20_000);
    try {
      const response = await fetch(`${__API_BASE_URL__}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${localToken}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: request.signal,
      });
      const data: unknown = await response.json().catch(() => undefined);
      if (!response.ok) {
        const code = data && typeof data === 'object' && 'error' in data ? data.error : undefined;
        throw new InvitationError(response.status, typeof code === 'string' ? code : '');
      }
      return data;
    } finally {
      window.clearTimeout(timeout);
      controller.signal.removeEventListener('abort', abort);
      signal?.removeEventListener('abort', abort);
    }
  }
  function unavailable() {
    if (!alive) return;
    disposeBooking?.();
    disposeLook?.();
    disposeLook = undefined;
    gate.show('unavailable');
  }
  async function load() {
    if (!isInviteToken(localToken)) { unavailable(); return; }
    try {
      if (!__API_BASE_URL__) { connectionError('预约服务尚未连接，请稍后再试。'); return; }
      const invitation = await send('/invite') as Invitation;
      if (!alive) return;
      if (!invitation || !Array.isArray(invitation.permissions?.modules) || !Array.isArray(invitation.permissions.modes) || !invitation.profile || typeof invitation.preview !== 'boolean') throw new Error('Invalid response');
      const showCalendar = invitation.permissions.modules.includes('calendar');
      const showCity = showCalendar && invitation.permissions.modules.includes('travel');
      const allowRequest = invitation.permissions.modes.includes('request');
      const allowDirect = showCalendar && invitation.permissions.modes.includes('direct');
      const allowOpen = invitation.permissions.modes.includes('open');
      const showBooking = showCalendar || allowRequest || allowOpen;
      // Reuse the verified response: fetching /invite again counts a second visit.
      const name = invitation.profile.displayName;
      const description = invitation.preview ? '受邀者预览 · 不会创建真实预约'
        : name ? `来自 ${name} 的专属邀请` : '你的专属邀请已通过验证';
      await new Promise<void>(resolve => {
        const enter = () => {
          controller.signal.removeEventListener('abort', enter);
          resolve();
        };
        controller.signal.addEventListener('abort', enter);
        gate.show({ kind: 'welcome', description, booking: showBooking, dwellMs: WELCOME_DWELL_MS, enter });
      });
      if (!alive) return;
      const expires = typeof invitation.expiresAt === 'number' ? invitation.expiresAt : Date.parse(invitation.expiresAt);
      if (expires <= Date.now()) { unavailable(); return; }
      const modules = invitation.permissions.modules.filter(name => name !== 'calendar' && !(showCity && name === 'travel') && Object.hasOwn(moduleNames, name));
      const shown = invitation.content && typeof invitation.content === 'object' ? invitation.content : {};
      const displayName = name ? `${e(name)} 的预约空间` : '你的专属邀请';
      const intro = allowRequest || allowDirect
        ? '点选或拖选空闲时段发起预约' + (allowOpen ? '，也可直接报名开放局。' : '。')
        : allowOpen ? '查看已开放的活动场次，选一场合适的时间见面。' : showCalendar ? '查看本次邀请提供的预约时段。' : '查看本次受邀专属展示档案。';
      const contactLines = shown.contact ? shown.contact.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : [];
      gate.hide();
      root.innerHTML = `<main class="invitation-page">
        <header class="invitation-header">
          <span class="wordmark">${siteMark}受邀预约</span>
          <span class="invitation-expiry">有效至 ${e(formatTime(invitation.expiresAt))} · 本地时间</span>
        </header>
        ${invitation.preview ? '<aside class="invitation-preview" role="status">受邀者预览 · 临时有效一小时 · 不计入访问记录，不会创建真实预约或发送邮件。</aside>' : ''}
        <section class="invitation-card invitation-masthead">
          <div class="invitation-host">
            <div class="host-monogram">${monogramFor(name)}</div>
            <div class="invitation-host-text">
              <h1>${displayName}</h1>
              ${intro ? `<p>${intro}</p>` : ''}
            </div>
          </div>
          <div class="invitation-meta-chips">
            <span class="invitation-meta-chip">日程细节保密 · 仅展示忙闲</span>
            ${allowDirect ? '<span class="invitation-meta-chip is-signal">支持直接预约</span>' : ''}
          </div>
        </section>
        ${showBooking ? '<div id="invitation-booking"></div>' : ''}
        ${modules.length ? `<section class="invitation-card invitation-dossier" aria-label="受邀展示档案">
          <div class="invitation-dossier-head">
            <h2>受邀展示档案</h2>
            <span class="invitation-dossier-tag">TOKEN-SCOPED</span>
          </div>
          ${modules.map((mod, index) => `<div class="invitation-dossier-row">
            <div class="invitation-dossier-key"><code>${String(index + 1).padStart(2, '0')}</code><span>${e(moduleNames[mod])}</span></div>
            <div class="invitation-dossier-val">${mod === 'contact' && shown[mod]
              ? renderContactLines(shown[mod])
              : shown[mod] ? `<p class="invitation-text">${e(shown[mod])}</p>` : '<p class="invitation-empty">该内容正在准备中。</p>'}</div>
          </div>`).join('')}
        </section>` : ''}
        <footer class="invitation-footer">专属邀请仅供受邀者使用，请勿公开转发。</footer>
      </main>`;

      root.querySelectorAll<HTMLButtonElement>('[data-copy-index]').forEach(button => {
        button.addEventListener('click', () => {
          const text = contactLines[Number(button.dataset.copyIndex)];
          if (!text) return;
          void copyText(text).then(ok => {
            if (!alive || !button.isConnected) return;
            button.textContent = ok ? '已复制 ✓' : '请手动复制';
            window.setTimeout(() => { if (alive && button.isConnected) button.textContent = '复制'; }, 1500);
          });
        });
      });

      disposeLook?.();
      disposeLook = registerLookTarget(root.querySelector<HTMLElement>('.invitation-page')!);
      if (showBooking) {
        disposeBooking = renderInvitationBooking(root.querySelector<HTMLElement>('#invitation-booking')!, {
          showCalendar, showCity, hideBusy: invitation.permissions.hideBusy === true, allowRequest, allowDirect, allowOpen,
          preview: invitation.preview, send, unavailable,
        });
      }
    } catch (error) {
      if (!alive) return;
      if (error instanceof InvitationError && [401, 403, 404].includes(error.status)) { unavailable(); return; }
      connectionError('请检查网络后重试。这不会影响你的邀请有效期。');
    }
  }
  function connectionError(message: string) {
    if (!alive) return;
    gate.show({
      kind: 'offline', description: message,
      retry() {
        gate.show('verifying');
        void load();
      },
    });
  }
  void load();
  return () => {
    alive = false;
    localToken = '';
    controller.abort();
    disposeBooking?.();
    disposeLook?.();
    root.querySelector('.invitation-page')?.remove();
  };
}
