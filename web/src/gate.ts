import './gate.css';
import { inviteFragment } from './invite-link';
import { siteMark } from './ui';
import type { AgentState, ParticleAgent } from './particle-agent';

type View = 'home' | 'verifying' | 'unavailable' | 'offline';
const titles = {
  home: '仅限受邀访问', verifying: '正在确认邀请…', unavailable: '链接暂时无法使用', offline: '暂时无法连接',
};
const descriptions = {
  home: '请使用邀请人发送的专属链接进入', verifying: '正在连接预约服务', unavailable: '请向邀请人获取可用的邀请链接。', offline: '请检查网络后重试。这不会影响你的邀请有效期。',
};

const icon = (paths: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const arrow = icon('<path d="M4 12h16m-7-7 7 7-7 7"/>');
const link = icon('<path d="M10.5 13.5a4.6 4.6 0 0 0 6.5 0l3-3a4.6 4.6 0 0 0-6.5-6.5l-1.7 1.7M13.5 10.5a4.6 4.6 0 0 0-6.5 0l-3 3a4.6 4.6 0 0 0 6.5 6.5l1.7-1.7"/>');
const lock = icon('<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 5v2"/>');
const network = icon('<path d="M2 8a16 16 0 0 1 20 0M5.5 12a10.5 10.5 0 0 1 13 0M9 16a5 5 0 0 1 6 0"/><circle cx="12" cy="19.5" r=".6"/>');
const clock = icon('<circle cx="12" cy="12" r="9"/><path d="M12 6.5V12l3.5 2"/>');
const pause = icon('<path stroke-width="3" d="M8.5 5.5v13m7-13v13"/>');
const play = icon('<path fill="currentColor" d="M7 5v14l11-7z"/>');

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
let motionOverride: boolean | undefined;

// Keep the canvas mounted between pasting a link and receiving the response.
export function createGate(root: HTMLElement) {
  let current: ReturnType<typeof mount> | undefined;
  return {
    show(view: View, retry?: () => void, description?: string) {
      current ??= mount(root, view);
      current.update(view, retry, description);
    },
    hide() {
      current?.destroy();
      current = undefined;
    },
  };
}

function mount(root: HTMLElement, initial: View) {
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
          <div class="gate-eyebrow" aria-hidden="true">${lock} BY INVITATION ONLY</div>
          <div role="status" aria-atomic="true">
            <h1 id="gate-title"></h1>
            <p class="gate-copy"></p>
          </div>
          <div class="gate-action"></div>
        </section>
      </div>
      <footer class="gate-footer">
        <div>${clock}<time></time><span></span></div>
        <a href="#/check">${network}连接检测${icon('<path d="M5 19 19 5M5 5h14v14"/>')}</a>
      </footer>
    </main>`;
  const gate = root.querySelector<HTMLElement>('.gate')!;
  const canvas = gate.querySelector('canvas')!;
  const portrait = gate.querySelector<HTMLElement>('.gate-portrait')!;
  const toggle = gate.querySelector<HTMLButtonElement>('.gate-motion')!;
  const actions = gate.querySelector<HTMLElement>('.gate-action')!;
  const time = gate.querySelector('time')!;
  const formatter = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  function updateClock() {
    const date = new Date();
    time.textContent = formatter.format(date);
    const offset = -date.getTimezoneOffset();
    const minutes = Math.abs(offset % 60);
    time.nextElementSibling!.textContent = `UTC${offset >= 0 ? '+' : '-'}${Math.floor(Math.abs(offset) / 60)}${minutes ? ':' + String(minutes).padStart(2, '0') : ''}`;
  }
  updateClock();
  const timer = window.setInterval(updateClock, 1000);

  let paused = motionOverride ?? reduced.matches;
  let agent: ParticleAgent | undefined;
  let state: AgentState = 'idle';
  function pose(next: AgentState) {
    state = next;
    agent?.setState(next);
  }
  function setMotion(stop: boolean) {
    paused = stop;
    agent?.setPaused(paused);
    toggle.innerHTML = paused ? `${play}开启动效` : `${pause}暂停动效`;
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
  // Give direct links a chance to finish verifying before building a point cloud.
  const artworkTimer = window.setTimeout(() => {
    void startArtwork().catch(() => { /* The form works without the optional artwork. */ });
  }, initial === 'verifying' ? 240 : 0);

  function linkForm(invalid: boolean) {
    actions.innerHTML = `<form class="gate-form" autocomplete="off" novalidate>
      ${link}
      <input type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="1024"
        placeholder="${invalid ? '粘贴新的邀请链接' : '粘贴邀请链接'}" aria-label="邀请链接" aria-describedby="gate-error">
      <button type="submit" aria-label="进入预约" title="进入预约">${arrow}</button>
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
    update(view: View, retry?: () => void, description?: string) {
      gate.querySelector('h1')!.textContent = titles[view];
      gate.querySelector('.gate-copy')!.textContent = description ?? descriptions[view];
      pose(view === 'home' ? 'idle' : view === 'verifying' ? 'thinking' : 'error');
      if (view === 'home' || view === 'unavailable') linkForm(view === 'unavailable');
      else if (view === 'offline') {
        actions.innerHTML = '<button type="button" id="retry-invitation">重新连接</button> <a href="#/">返回首页</a>';
        actions.querySelector('button')!.onclick = () => retry?.();
      } else actions.replaceChildren();
    },
    destroy() {
      clearTimeout(artworkTimer);
      clearInterval(timer);
      reduced.removeEventListener('change', onPreference);
      agent?.destroy();
      gate.remove();
    },
  };
}
