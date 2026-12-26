import './gate.css';
import { setThemeColor } from './booking-look';
import { inviteFragment } from './invite-link';
import { siteMark } from './ui';
import type { AgentState, ParticleAgent } from './particle-agent';

type View = 'home' | 'verifying' | 'unavailable'
  | { kind: 'offline'; description: string; retry: () => void }
  | { kind: 'welcome'; description: string; booking: boolean; dwellMs?: number; enter: () => void };

const titles = {
  home: '仅限受邀访问', verifying: '正在确认邀请…', welcome: '欢迎来访', unavailable: '链接暂时无法使用', offline: '暂时无法连接',
};
const descriptions = {
  home: '', verifying: '正在连接预约服务', unavailable: '请向邀请人获取可用的邀请链接。',
};

const DEFAULT_DWELL_MS = 2500;
const LEAVE_FADE_MS = 220;

const icon = (paths: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const arrow = icon('<path d="M5 12h14m-6-6 6 6-6 6"/>');
const pause = icon('<path stroke-width="2.4" d="M9 6v12m6-12v12"/>');
const play = icon('<path fill="currentColor" stroke="none" d="M8 5.5v13l10.5-6.5z"/>');

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
let motionOverride: boolean | undefined;

// Keep the canvas mounted between pasting a link and receiving the response.
export function createGate(root: HTMLElement) {
  let current: ReturnType<typeof mount> | undefined;
  return {
    show(view: View) {
      current ??= mount(root);
      current.update(view);
    },
    hide() {
      current?.destroy();
      current = undefined;
    },
  };
}

function mount(root: HTMLElement) {
  root.innerHTML = `
    <main class="gate">
      <canvas class="gate-canvas" aria-hidden="true"></canvas>
      <header class="gate-header">
        <div class="wordmark">${siteMark}受邀预约</div>
        <button type="button" class="gate-motion" hidden></button>
      </header>
      <div class="gate-center">
        <div class="gate-portrait" aria-hidden="true"></div>
        <section class="gate-entry" aria-labelledby="gate-title">
          <div role="status" aria-atomic="true">
            <h1 id="gate-title"></h1>
            <p class="gate-copy"></p>
          </div>
          <div class="gate-action"></div>
        </section>
      </div>
      <footer class="gate-footer">
        <span class="gate-footer-label">BY INVITATION ONLY</span>
        <a href="#/check">连接检测 ↗</a>
      </footer>
    </main>`;
  const gate = root.querySelector<HTMLElement>('.gate')!;
  const canvas = gate.querySelector('canvas')!;
  const portrait = gate.querySelector<HTMLElement>('.gate-portrait')!;
  const toggle = gate.querySelector<HTMLButtonElement>('.gate-motion')!;
  const actions = gate.querySelector<HTMLElement>('.gate-action')!;

  let paused = motionOverride ?? reduced.matches;
  let agent: ParticleAgent | undefined;
  let state: AgentState = 'idle';
  let autoEnterTimer = 0;
  let leaveTimer = 0;

  function clearWelcomeTimers() {
    window.clearTimeout(autoEnterTimer);
    window.clearTimeout(leaveTimer);
    autoEnterTimer = 0;
    leaveTimer = 0;
    gate.classList.remove('is-leaving');
  }
  function pose(next: AgentState) {
    state = next;
    agent?.setState(next);
  }
  function setMotion(stop: boolean) {
    paused = stop;
    agent?.setPaused(paused);
    const label = paused ? '开启动效' : '暂停动效';
    toggle.innerHTML = paused ? play : pause;
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
  }
  toggle.onclick = () => {
    motionOverride = !paused;
    setMotion(motionOverride);
  };
  const onPreference = () => {
    motionOverride = undefined;
    setMotion(reduced.matches);
  };
  reduced.addEventListener('change', onPreference);
  gate.onpointerdown = event => {
    if (event.target === portrait) agent?.ripple();
  };
  async function startArtwork() {
    const { createAgent } = await import('./particle-agent');
    if (!gate.isConnected) return;
    agent = createAgent(canvas, portrait, gate, state, paused, () => { toggle.hidden = true; });
    if (agent.animated) {
      toggle.hidden = false;
      setMotion(paused);
    }
  }
  // Load the portrait alongside verification and keep it mounted until entry.
  void startArtwork().catch(() => { /* Entry remains usable if the artwork fails to load. */ });

  function linkForm(invalid: boolean) {
    actions.innerHTML = `<form class="gate-form" autocomplete="off" novalidate>
      <input type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="1024"
        placeholder="${invalid ? '粘贴新的邀请链接' : '粘贴邀请链接'}" aria-label="邀请链接" aria-describedby="gate-error">
      <button type="submit" aria-label="验证邀请链接" title="验证邀请链接">${arrow}</button>
    </form><p role="alert" id="gate-error"></p>`;
    const input = actions.querySelector('input')!;
    const error = actions.querySelector('p')!;
    input.onfocus = () => pose('listening');
    input.onblur = () => pose(invalid ? 'error' : 'idle');
    input.oninput = () => {
      input.removeAttribute('aria-invalid');
      error.textContent = '';
      pose('listening');
      agent?.ripple();
    };
    actions.querySelector('form')!.onsubmit = event => {
      event.preventDefault();
      const hash = inviteFragment(input.value, location.origin);
      if (!hash || hash === location.hash) {
        input.focus();
        input.select();
        input.setAttribute('aria-invalid', 'true');
        error.textContent = hash ? '这个链接已不可用，请换一个邀请链接。' : '请粘贴完整的本站邀请链接。';
        pose('error');
        return;
      }
      input.value = '';
      location.hash = hash;
    };
  }

  return {
    update(view: View) {
      clearWelcomeTimers();
      setThemeColor('#050507');
      const kind = typeof view === 'string' ? view : view.kind;
      gate.querySelector('h1')!.textContent = titles[kind];
      gate.querySelector('.gate-copy')!.textContent = typeof view === 'string' ? descriptions[view] : view.description;
      pose(kind === 'home' || kind === 'welcome' ? 'idle' : kind === 'verifying' ? 'thinking' : 'error');
      if (view === 'home' || view === 'unavailable') linkForm(view === 'unavailable');
      else if (view === 'verifying') actions.replaceChildren();
      else if (view.kind === 'offline') {
        actions.innerHTML = '<button type="button" id="retry-invitation">重新连接</button> <a href="#/">返回首页</a>';
        actions.querySelector('button')!.onclick = view.retry;
      } else {
        agent?.ripple();
        const dwellMs = view.dwellMs ?? DEFAULT_DWELL_MS;
        const label = view.booking ? '进入预约空间' : '查看邀请内容';
        actions.innerHTML = `<button type="button" id="enter-invitation">${label} ${arrow}<span class="gate-progress" aria-hidden="true"></span></button><p class="gate-auto-hint">${(dwellMs / 1000).toFixed(1)}s 后自动进入</p>`;
        const enterButton = actions.querySelector<HTMLButtonElement>('#enter-invitation')!;
        let entered = false;
        const triggerEnter = () => {
          if (entered) return;
          entered = true;
          clearWelcomeTimers();
          if (reduced.matches) {
            view.enter();
            return;
          }
          gate.classList.add('is-leaving');
          leaveTimer = window.setTimeout(() => {
            leaveTimer = 0;
            view.enter();
          }, LEAVE_FADE_MS);
        };
        enterButton.onclick = triggerEnter;
        enterButton.onpointerenter = () => agent?.ripple();
        autoEnterTimer = window.setTimeout(triggerEnter, dwellMs);
      }
    },
    destroy() {
      clearWelcomeTimers();
      reduced.removeEventListener('change', onPreference);
      agent?.destroy();
      gate.remove();
    },
  };
}
