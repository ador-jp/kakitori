import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { evaluate, isScored } from '../src/scoring';
import { saveResult } from '../src/storage';
import { registerSW } from 'virtual:pwa-register';

vi.mock('virtual:pwa-register', () => ({ registerSW: vi.fn() }));
vi.mock('../src/preferences', () => ({ loadSlowDemo: () => false }));
vi.mock('../src/selection', async importOriginal => ({ ...await importOriginal<typeof import('../src/selection')>(), selectRandom: () => ['一', '二'] }));
vi.mock('../src/storage', () => ({ loadProgress: vi.fn(() => ({})), saveResult: vi.fn() }));
const evaluation = vi.hoisted(() => ({ total: 85, order: 85, direction: 85, position: 85, shape: 85, strokes: [], messages: [], passed: true }));
vi.mock('../src/scoring', () => ({
  evaluate: vi.fn(() => evaluation),
  isScored: vi.fn(() => true),
  correctionStrokeIndices: () => []
}));

type Node = { value: string; onclick?: (event: unknown) => void; [key: string]: unknown };

class Screen {
  private html = '';
  private nodes = new Map<string, Node>();
  get innerHTML() { return this.html; }
  set innerHTML(html: string) {
    this.html = html;
    this.nodes.clear();
    for (const tag of html.matchAll(/<[^/!][^>]*>/g)) {
      const id = tag[0].match(/id="([^"]+)"/), classes = tag[0].match(/class="([^"]+)"/);
      const node: Node = { value: tag[0].match(/value="([^"]*)"/)?.[1] || '' };
      if (id?.[1] === 'board') Object.assign(node, {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
        setPointerCapture() {}, querySelectorAll: () => [], insertAdjacentHTML() {}
      });
      if (id?.[1] === 'hide-answer') Object.assign(node, {
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 50 }), setPointerCapture: vi.fn(), setAttribute: vi.fn()
      });
      if (id?.[1] === 'review-strokes') node.setAttribute = vi.fn();
      node.remove = () => {
        this.html = this.html.replace(/<section id="prompt-notice"[\s\S]*?<\/section>/, '');
        this.nodes.delete('#prompt-notice'); this.nodes.delete('#prompt-retry');
      };
      if (tag[0].startsWith('<main')) this.nodes.set('main', { value: '', insertAdjacentHTML: (_position: string, content: string) => {
        const previous = new Map(this.nodes);
        this.innerHTML = this.html.replace(/(<main[^>]*>)/, `$1${content}`);
        for (const [key, value] of previous) if (this.nodes.has(key)) this.nodes.set(key, value);
      } });
      const kanji = tag[0].match(/data-kanji="([^"]+)"/), grade = tag[0].match(/data-grade="([^"]+)"/);
      if (kanji) { node.dataset = { kanji: kanji[1] }; this.nodes.set(`[data-kanji="${kanji[1]}"]`, node); }
      if (grade) { node.dataset = { grade: grade[1] }; this.nodes.set(`[data-grade="${grade[1]}"]`, node); }
      if (id) this.nodes.set(`#${id[1]}`, node);
      if (classes) for (const name of classes[1].split(' ')) this.nodes.set(`.${name}`, node);
    }
  }
  querySelector(selector: string) { return this.nodes.get(selector) || null; }
  querySelectorAll(selector: string) { return [...this.nodes].filter(([key]) => key.startsWith(selector.slice(0, -1) + '=')).map(([, node]) => node); }
  click(selector: string) {
    const node = this.querySelector(selector)!;
    node.onclick!({ currentTarget: node });
  }
}

let app: Screen;
let loads: Array<{ resolve: () => void; reject: (error: Error) => void }>;
let frames: FrameRequestCallback[];
const settle = () => vi.dynamicImportSettled();

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  app = new Screen(); loads = []; frames = [];
  vi.stubGlobal('location', { search: '?grade=e1', protocol: 'file:' });
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('history', { replaceState: vi.fn() });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); });
  vi.stubGlobal('document', {
    querySelector: () => app,
    createElement: () => ({ textContent: '', get innerHTML() { return this.textContent.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'); } }),
    createElementNS: () => ({ style: {}, append() {}, remove() {} }),
    body: { append() {} }
  });
  vi.stubGlobal('DOMParser', class { parseFromString() { return { querySelectorAll: () => [] }; } });
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    if (url.endsWith('meta.json')) return Promise.resolve({ ok: true, json: () => ({ e1: ['一', '二'], e2: [], e3: [], e4: [], e5: [], e6: [], j1: [], j2: [], j3: [], joyo: ['一', '二'] }) });
    if (url.endsWith('prompts.json')) return Promise.resolve({ ok: true, json: () => ({ 一: { reading: 'いち', example: '一' }, 二: { reading: 'に', example: '二' } }) });
    return new Promise((resolve, reject) => loads.push({ resolve: () => resolve({ ok: true, text: () => '' }), reject }));
  }));
  await import('../src/main');
  await settle();
});

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function startTest() {
  app.querySelector('#to')!.value = '2';
  app.querySelector('#test-count')!.value = '2';
  app.click('#start-test');
  loads.at(-1)!.resolve();
  await settle();
}

async function restart(overrides: { prompts?: () => Promise<unknown>; meta?: () => Promise<unknown> }, search = '') {
  vi.resetModules();
  app = new Screen(); loads = [];
  vi.stubGlobal('location', { search, protocol: 'file:' });
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    if (url.endsWith('prompts.json') && overrides.prompts) return overrides.prompts();
    if (url.endsWith('meta.json') && overrides.meta) return overrides.meta();
    return original(url);
  }));
  await import('../src/main');
  await settle();
}

const promptMessage = 'テスト問題を読み込めませんでした。通信状態を確認して、もう一度お試しください。';
const promptResponse = () => Promise.resolve({ ok: true, json: () => ({ 一: { reading: 'いち', example: '一' }, 二: { reading: 'に', example: '二' } }) });

function drawStroke() {
  let board = app.querySelector('#board')!;
  const event = { pointerId: 1, isPrimary: true, clientX: 10, clientY: 20, preventDefault() {} };
  (board.onpointerdown as (event: unknown) => void)(event);
  board = app.querySelector('#board')!;
  (board.onpointermove as (event: unknown) => void)({ ...event, clientX: 80 });
  (board.onpointerup as (event: unknown) => void)({ ...event, clientX: 80 });
}

function judge() {
  app.click('#judge');
  frames.shift()!(0);
  frames = [];
}

function finishReview() {
  app.click('#next');
  app.click('#next');
}

it.each(['#finish', '.back'])('keeps a pending update deferred on test results until leaving via %s', async exit => {
  const events = new EventTarget(), reload = vi.fn();
  Object.assign(document, { addEventListener: events.addEventListener.bind(events), visibilityState: 'visible' });
  vi.stubGlobal('location', { search: '?grade=e1', protocol: 'https:', reload });
  vi.stubGlobal('navigator', { serviceWorker: {} });
  vi.resetModules();
  await import('../src/main');
  await settle();
  await startTest();
  vi.mocked(registerSW).mock.calls[0][0]!.onNeedReload!();
  expect(reload).not.toHaveBeenCalled();
  app.click('#next'); loads[loads.length - 1].resolve(); await settle();
  judge();
  events.dispatchEvent(new Event('click'));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(app.innerHTML).toContain('テストの振り返り');
  expect(reload).not.toHaveBeenCalled();
  finishReview();
  events.dispatchEvent(new Event('click'));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(app.innerHTML).toContain('<h1>テスト結果</h1>');
  expect(reload).not.toHaveBeenCalled();
  Object.assign(document, { visibilityState: 'hidden' });
  events.dispatchEvent(new Event('visibilitychange'));
  expect(reload).not.toHaveBeenCalled();
  app.click(exit);
  events.dispatchEvent(new Event('click'));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(reload).toHaveBeenCalledOnce();
});

describe('combined list filters', () => {
  const visible = () => app.querySelectorAll('[data-kanji]').filter(button => !button.hidden).map(button => (button.dataset as { kanji: string }).kanji);
  const search = (value: string) => {
    const input = app.querySelector('#search')!;
    input.value = value;
    (input.oninput as (event: unknown) => void)({ target: input });
  };
  const range = (from: string, to: string) => {
    app.querySelector('#from')!.value = from;
    app.querySelector('#to')!.value = to;
    app.click('#range');
  };

  it('combines search then range, including no matches', () => {
    search('二');
    expect(visible()).toEqual(['二']);
    range('1', '1');
    expect(visible()).toEqual([]);
    range('2', '2');
    expect(visible()).toEqual(['二']);
    expect(app.innerHTML).toContain('<p id="count">2字</p>');
  });
  it('allows searching the supplementary-plane kanji in the shipped data', async () => {
    const { default: meta } = await import('../public/data/meta.json');
    const kanji = '𠮟';
    expect(meta.j2).toContain(kanji);
    expect(kanji.length).toBe(2);
    await restart({ meta: () => Promise.resolve({ ok: true, json: () => meta }) }, '?grade=j2');
    const maxLength = Number(app.innerHTML.match(/id="search" maxlength="(\d+)"/)![1]);
    expect(maxLength).toBeGreaterThanOrEqual(kanji.length);
    search(kanji);
    expect(visible()).toEqual([kanji]);
    search('叱');
    expect(visible()).toEqual([]);
    search('');
    expect(visible()).toEqual(meta.j2);
  });

  it('combines range then search', () => {
    range('1', '1');
    search('二');
    expect(visible()).toEqual([]);
    search('一');
    expect(visible()).toEqual(['一']);
  });
  it('clearing search preserves the range', () => {
    range('1', '1');
    search('二');
    search('');
    expect(visible()).toEqual(['一']);
  });
  it('resetting the range preserves search', () => {
    search('二');
    range('1', '1');
    range('1', '2');
    expect(visible()).toEqual(['二']);
    range('', '');
    expect(visible()).toEqual(['二']);
  });
  it('keeps search alone and clearing it working', () => {
    search('二');
    expect(visible()).toEqual(['二']);
    search('海');
    expect(visible()).toEqual([]);
    search('');
    expect(visible()).toEqual(['一', '二']);
  });
  it('keeps range alone, blank defaults and reversed ranges working', () => {
    range('2', '2');
    expect(visible()).toEqual(['二']);
    range('2', '1');
    expect(visible()).toEqual([]);
    range('', '');
    expect(visible()).toEqual(['一', '二']);
  });
  it.each(['search', 'range', 'both'])('starts random practice from the visible %s filter results', filter => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    if (filter !== 'range') search('二');
    if (filter !== 'search') range('2', '2');
    expect(visible()).toEqual(['二']);
    app.click('#random');
    expect(fetch).toHaveBeenLastCalledWith('./data/kanji/04e8c.svg');
  });

  it.each(['search', 'combined'])('falls back to the full grade when the %s filter is empty', filter => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    search(filter === 'search' ? '海' : '二');
    if (filter === 'combined') range('1', '1');
    expect(visible()).toEqual([]);
    app.click('#random');
    expect(fetch).toHaveBeenLastCalledWith('./data/kanji/04e00.svg');
  });

  it('starts random practice from the full grade when no filter is applied', async () => {
    const chars = Array.from({ length: 30 }, (_, i) => String.fromCodePoint(0x4e00 + i));
    await restart({ meta: () => Promise.resolve({ ok: true, json: () => ({ e1: chars, joyo: chars }) }) }, '?grade=e1');
    vi.spyOn(Math, 'random').mockReturnValue(0.999);
    app.click('#random');
    expect(fetch).toHaveBeenLastCalledWith('./data/kanji/04e1d.svg');
  });

  it('does not apply the initial 25-item test range to search until requested', async () => {
    const chars = Array.from({ length: 30 }, (_, i) => String.fromCodePoint(0x4e00 + i));
    await restart({ meta: () => Promise.resolve({ ok: true, json: () => ({ e1: chars, joyo: chars }) }) }, '?grade=e1');
    search(chars[29]);
    expect(visible()).toEqual([chars[29]]);
    app.click('#range');
    expect(visible()).toEqual([]);
    range('1', '30');
    expect(visible()).toEqual([chars[29]]);
  });
});

describe('weak-list practice sequence', () => {
  async function openWeakList(single = false) {
    const { loadProgress } = await import('../src/storage');
    const records: ReturnType<typeof loadProgress> = single ? { 海: { attempts: 5, latest: 50, best: 50, lowScores: 5 } }
      : { 一: { attempts: 1, latest: 50, best: 50, lowScores: 1 }, 海: { attempts: 5, latest: 50, best: 50, lowScores: 5 }, 二: { attempts: 3, latest: 50, best: 50, lowScores: 3 } };
    vi.mocked(loadProgress).mockReturnValueOnce(records);
    app.click('.back');
    app.click('#weak');
    return { records, loadProgress };
  }

  async function openKanji(kanji: string) {
    app.click(`[data-kanji="${kanji}"]`);
    loads[loads.length - 1].resolve();
    await settle();
  }

  it.each([
    { current: '海', next: '二', url: '04e8c' },
    { current: '一', next: '海', url: '06d77' }
  ])('advances from $current to $next in displayed weak-list order, wrapping at the end', async ({ current, url }) => {
    await openWeakList();
    expect(app.querySelectorAll('[data-kanji]').map(button => (button.dataset as { kanji: string }).kanji)).toEqual(['海', '二', '一']);
    await openKanji(current);
    app.click('#next');
    expect(fetch).toHaveBeenLastCalledWith(`./data/kanji/${url}.svg`);
  });

  it('stays on the same kanji for a single-item weak list', async () => {
    await openWeakList(true);
    await openKanji('海');
    app.click('#next');
    expect(fetch).toHaveBeenLastCalledWith('./data/kanji/06d77.svg');
  });

  it('keeps the original sequence if progress changes after judging', async () => {
    const { records, loadProgress } = await openWeakList();
    await openKanji('海');
    drawStroke();
    judge();
    for (const record of Object.values(records)) record.lowScores = 0;
    app.click('#next');
    expect(fetch).toHaveBeenLastCalledWith('./data/kanji/04e8c.svg');
    expect(loadProgress).toHaveBeenCalledOnce();
  });

  it('keeps ordinary grade order and wrapping unchanged', async () => {
    await openKanji('一');
    app.click('#next');
    expect(fetch).toHaveBeenLastCalledWith('./data/kanji/04e8c.svg');
    loads[loads.length - 1].resolve(); await settle();
    app.click('#next');
    expect(fetch).toHaveBeenLastCalledWith('./data/kanji/04e00.svg');
  });

  it('clears weak-list context when returning to a grade list', async () => {
    await openWeakList();
    await openKanji('海');
    app.click('.back');
    await openKanji('一');
    app.click('#next');
    expect(fetch).toHaveBeenLastCalledWith('./data/kanji/04e8c.svg');
  });

  it('still finishes a range test started from the weak list', async () => {
    await openWeakList();
    await startTest();
    app.click('#next'); loads[loads.length - 1].resolve(); await settle();
    judge();
    finishReview();
    expect(app.innerHTML).toContain('<h1>テスト結果</h1>');
  });
});

describe('pointer release coordinates', () => {
  beforeEach(async () => {
    app.click('[data-kanji="一"]'); loads[0].resolve(); await settle();
  });
  const pointer = { pointerId: 1, isPrimary: true, clientX: 10, clientY: 50, preventDefault() {} };
  const send = (handler: string, event = pointer) => {
    (app.querySelector('#board')![handler] as (event: unknown) => void)(event);
  };

  it('includes the release point after the last delivered move', () => {
    send('onpointerdown');
    send('onpointermove', { ...pointer, clientX: 60 });
    send('onpointerup', { ...pointer, clientX: 90 });
    judge();
    expect(vi.mocked(evaluate).mock.calls.at(-1)![0]).toEqual([
      [{ x: 0.1, y: 0.5 }, { x: 0.6, y: 0.5 }, { x: 0.9, y: 0.5 }]
    ]);
  });

  it.each([60, 60.1])('suppresses duplicate and tiny release movement at %s', clientX => {
    send('onpointerdown');
    send('onpointermove', { ...pointer, clientX: 60 });
    send('onpointerup', { ...pointer, clientX });
    judge();
    expect(vi.mocked(evaluate).mock.calls.at(-1)![0][0]).toEqual([{ x: 0.1, y: 0.5 }, { x: 0.6, y: 0.5 }]);
  });

  it.each([{ pointerId: 2, isPrimary: true }, { pointerId: 1, isPrimary: false }])('ignores foreign or non-primary release $pointerId/$isPrimary', other => {
    send('onpointerdown');
    send('onpointerup', { ...pointer, ...other, clientX: 90 });
    send('onpointermove', { ...pointer, clientX: 60 });
    send('onpointerup', { ...pointer, clientX: 80 });
    judge();
    expect(vi.mocked(evaluate).mock.calls.at(-1)![0][0]).toEqual([
      { x: 0.1, y: 0.5 }, { x: 0.6, y: 0.5 }, { x: 0.8, y: 0.5 }
    ]);
  });

  it.each(['onpointercancel', 'onlostpointercapture'])('still discards on %s and ignores a later release', handler => {
    send('onpointerdown');
    send('onpointermove', { ...pointer, clientX: 60 });
    send(handler);
    send('onpointerup', { ...pointer, clientX: 90 });
    judge();
    expect(vi.mocked(evaluate).mock.calls.at(-1)![0]).toEqual([]);
  });
});

describe('per-stroke hints', () => {
  it('logs evaluation errors without throwing or changing the hint', async () => {
    vi.stubGlobal('DOMParser', class { parseFromString() { return { querySelectorAll: () => [{ getAttribute: () => '' }] }; } });
    document.createElementNS = vi.fn(() => ({ style: {}, append() {}, remove() {}, setAttribute() {}, getTotalLength: () => 1, getPointAtLength: (x: number) => ({ x, y: 0 }) })) as unknown as typeof document.createElementNS;
    app.click('[data-kanji="一"]');
    loads[0].resolve();
    await settle();
    const hint = app.querySelector('#hint')!;
    const previous = hint.textContent;
    const error = new Error('hint evaluation failed');
    vi.mocked(evaluate).mockImplementationOnce(() => { throw error; });
    expect(() => drawStroke()).not.toThrow();
    expect(evaluate).toHaveBeenCalledOnce();
    expect(console.error).toHaveBeenCalledExactlyOnceWith(error);
    expect(hint.textContent).toBe(previous);
    expect(saveResult).not.toHaveBeenCalled();
  });
});

describe('editing answers before batch grading', () => {
  beforeEach(() => {
    vi.stubGlobal('DOMParser', class { parseFromString() { return { querySelectorAll: () => [{ getAttribute: () => '' }] }; } });
    document.createElementNS = vi.fn(() => ({ style: {}, append() {}, remove() {}, setAttribute() {}, getTotalLength: () => 1, getPointAtLength: (x: number) => ({ x, y: 0 }) })) as unknown as typeof document.createElementNS;
  });

  const expectUnanswered = () => {
    expect(app.innerHTML).toContain('<h2>もんだい</h2>');
    expect(app.innerHTML).not.toContain('class="ref ');
    expect(app.querySelector('.result')).toBeNull();
    expect(app.querySelector('#model')).toBeNull();
  };

  it.each(['#clear', '#undo'])('edits a retained answer with %s without revealing the model or grading', async control => {
    await startTest();
    drawStroke();
    app.click('#next');
    loads.at(-1)!.resolve();
    await settle();
    app.click('#previous');
    expect(app.innerHTML).toContain('class="student ');
    app.click(control);
    expectUnanswered();
    expect(app.innerHTML).not.toContain('class="student ');
    expect(evaluate).not.toHaveBeenCalled();
    drawStroke();
    app.click('#next');
    expect(evaluate).not.toHaveBeenCalled();
    judge();
    expect(saveResult).toHaveBeenCalledExactlyOnceWith('一', 85);
    finishReview();
    expect(app.innerHTML).toContain('<b>一</b>85点');
  });

  it('keeps the board stationary and preserves pointer coordinates until pointerup', async () => {
    await startTest();
    drawStroke();
    const board = app.querySelector('#board')!;
    board.getBoundingClientRect = () => ({ left: 0, top: 100, width: 100, height: 100 });
    const event = { pointerId: 1, isPrimary: true, clientX: 10, clientY: 120, preventDefault() {} };
    (board.onpointerdown as (event: unknown) => void)({ ...event, isPrimary: false });
    expectUnanswered();
    (board.onpointerdown as (event: unknown) => void)(event);
    expect(app.querySelector('#board')).toBe(board);
    expectUnanswered();
    (board.onpointermove as (event: unknown) => void)({ ...event, clientX: 80 });
    expect(app.querySelector('#board')).toBe(board);
    (board.onpointerup as (event: unknown) => void)({ ...event, clientX: 80 });
    expectUnanswered();
    expect(evaluate).not.toHaveBeenCalled();
    app.click('#next'); loads.at(-1)!.resolve(); await settle();
    judge();
    expect(saveResult).toHaveBeenCalledExactlyOnceWith('一', 85);
    const strokes = vi.mocked(evaluate).mock.calls.at(-1)![0];
    expect(strokes).toHaveLength(2);
    expect(strokes[1]).toEqual([{ x: 0.1, y: 0.2 }, { x: 0.8, y: 0.2 }]);
  });

  it.each(['onpointercancel', 'onlostpointercapture'])('discards the in-progress stroke after %s without giving feedback', async handler => {
    await startTest();
    drawStroke();
    const board = app.querySelector('#board')!;
    const event = { pointerId: 1, isPrimary: true, clientX: 10, clientY: 20, preventDefault() {} };
    (board.onpointerdown as (event: unknown) => void)(event);
    (board[handler] as (event: unknown) => void)(event);
    expectUnanswered();
    expect(evaluate).not.toHaveBeenCalled();
    app.click('#next'); loads.at(-1)!.resolve(); await settle();
    judge();
    expect(vi.mocked(evaluate).mock.calls.at(-1)![0]).toHaveLength(1);
  });

  it.each(['free', 'order'])('keeps the model visible after clearing in %s mode', async mode => {
    app.click('[data-kanji="一"]');
    loads[0].resolve();
    await settle();
    const select = app.querySelector('#mode')!;
    select.value = mode;
    (select.onchange as (event: unknown) => void)({ target: select });
    drawStroke();
    judge();
    app.click('#clear');
    expect(app.innerHTML).toContain('class="ref ');
    expect(app.querySelector('#model')).not.toBeNull();
    expect(app.querySelector('.result')).toBeNull();
  });
});

describe('leaving a range test via the list', () => {
  const changeMode = (mode: string) => {
    const select = app.querySelector('#mode')!;
    select.value = mode;
    (select.onchange as (event: unknown) => void)({ target: select });
  };

  it.each(['free', 'order'])('ends the test and follows grade order after returning to %s practice', async mode => {
    await startTest();
    drawStroke();
    expect(app.innerHTML).toContain('テスト 1 / 2問');
    expect(saveResult).not.toHaveBeenCalled();
    app.click('.back');
    app.click('[data-kanji="一"]'); loads.at(-1)!.resolve(); await settle();
    changeMode(mode);
    expect(app.querySelector('#mode')!.value).toBe(mode);
    expect(app.innerHTML).toContain('「一」の練習');
    expect(app.innerHTML).not.toContain('test-progress');
    expect(app.querySelector('.result')).toBeNull();
    drawStroke();
    vi.mocked(evaluate).mockReturnValueOnce({ ...evaluation, total: 12, passed: false });
    judge();
    judge();
    expect(saveResult).toHaveBeenCalledTimes(1);
    expect(saveResult).toHaveBeenLastCalledWith('一', 12);
    for (const kanji of ['二', '一']) {
      app.click('#next');
      loads.at(-1)!.resolve();
      await settle();
      expect(app.innerHTML).toContain(`「${kanji}」の練習`);
      expect(app.innerHTML).not.toContain('test-progress');
      expect(app.innerHTML).not.toContain('テスト結果');
    }
    app.click('.back');
    await startTest();
    expect(app.innerHTML).toContain('テスト 1 / 2問');
    app.click('#next'); loads.at(-1)!.resolve(); await settle();
    judge();
    finishReview();
    expect(app.innerHTML).toContain('0 / 2問を判定しました');
    expect(app.innerHTML).not.toContain('12点');
    expect(app.innerHTML).not.toContain('85点');
  });

  it('can end the test from the second question without retaining its index', async () => {
    await startTest();
    app.click('#next'); loads.at(-1)!.resolve(); await settle();
    drawStroke();
    app.click('.back');
    app.click('[data-kanji="二"]'); loads.at(-1)!.resolve(); await settle();
    changeMode('free');
    expect(app.innerHTML).toContain('「二」の練習');
    expect(app.innerHTML).not.toContain('test-progress');
    app.click('#next'); loads.at(-1)!.resolve(); await settle();
    expect(app.innerHTML).toContain('「一」の練習');
    expect(app.innerHTML).not.toContain('テスト結果');
  });
});

describe('saving judged attempts', () => {
  beforeEach(async () => {
    app.click('[data-kanji="一"]');
    loads[0].resolve();
    await settle();
    drawStroke();
  });

  it('shows repeated results but saves an unchanged drawing only once', () => {
    judge();
    judge();
    expect(evaluate).toHaveBeenCalledTimes(2);
    expect(app.innerHTML).toContain('85点');
    expect(saveResult).toHaveBeenCalledExactlyOnceWith('一', 85);
  });

  it('saves again after adding a stroke', () => {
    judge();
    drawStroke();
    judge();
    judge();
    expect(saveResult).toHaveBeenCalledTimes(2);
    expect(vi.mocked(evaluate).mock.calls.at(-1)![0]).toHaveLength(2);
  });

  it.each(['#clear', '#undo'])('saves a new attempt after %s and redrawing', control => {
    judge();
    app.click(control);
    drawStroke();
    judge();
    judge();
    expect(saveResult).toHaveBeenCalledTimes(2);
    expect(vi.mocked(evaluate).mock.calls.at(-1)![0]).toHaveLength(1);
  });

  it('saves again on the next kanji', async () => {
    judge();
    app.click('#next');
    loads[1].resolve();
    await settle();
    drawStroke();
    judge();
    judge();
    expect(saveResult).toHaveBeenCalledTimes(2);
    expect(saveResult).toHaveBeenLastCalledWith('二', 85);
  });

  it('saves again when starting the same kanji anew', async () => {
    judge();
    app.click('.back');
    app.click('[data-kanji="一"]');
    loads[1].resolve();
    await settle();
    drawStroke();
    judge();
    expect(saveResult).toHaveBeenCalledTimes(2);
  });

  it('treats a mode change as a new attempt even with unchanged strokes', () => {
    judge();
    const select = app.querySelector('#mode')!;
    select.value = 'order';
    (select.onchange as (event: unknown) => void)({ target: select });
    judge();
    judge();
    expect(saveResult).toHaveBeenCalledTimes(2);
  });

  it('does not consume the save when evaluation fails or is unscored', () => {
    vi.mocked(evaluate).mockImplementationOnce(() => { throw new Error('evaluation failed'); });
    judge();
    vi.mocked(isScored).mockReturnValueOnce(false);
    judge();
    expect(saveResult).not.toHaveBeenCalled();
    judge();
    judge();
    expect(saveResult).toHaveBeenCalledExactlyOnceWith('一', 85);
  });

  it('grades and saves both answers in one batch and does not resave while reviewing', async () => {
    app.click('.back');
    await startTest();
    drawStroke();
    expect(app.querySelector('#judge')).toBeNull();
    expect(app.innerHTML).not.toContain('class="ref ');
    app.click('#next');
    loads.at(-1)!.resolve();
    await settle();
    drawStroke();
    expect(evaluate).not.toHaveBeenCalled();
    expect(saveResult).not.toHaveBeenCalled();
    vi.mocked(evaluate).mockReturnValueOnce({ ...evaluation, total: 65, passed: false });
    judge();
    expect(app.innerHTML).toContain('不正解：お手本「一」');
    expect(app.querySelector('#board')!.onpointerdown).toBeUndefined();
    expect(app.querySelector('#clear')).toBeNull();
    app.click('#next');
    expect(app.innerHTML).toContain('正解：お手本「二」');
    app.click('#previous');
    expect(app.innerHTML).toContain('不正解：お手本「一」');
    expect(evaluate).toHaveBeenCalledTimes(2);
    expect(saveResult).toHaveBeenCalledTimes(2);
    expect(saveResult).toHaveBeenLastCalledWith('二', 85);
    finishReview();
    expect(app.innerHTML).toContain('平均 75点');
    expect(app.innerHTML).toContain('<b>一</b>65点');
    expect(app.innerHTML).toContain('<b>二</b>85点');
    app.click('#review');
    expect(app.innerHTML).toContain('不正解：お手本「一」');
    finishReview();
    expect(saveResult).toHaveBeenCalledTimes(2);
    app.click('#retry');
    loads.at(-1)!.resolve();
    await settle();
    expect(app.innerHTML).not.toContain('class="student ');
    drawStroke();
    app.click('#next'); loads.at(-1)!.resolve(); await settle();
    expect(app.innerHTML).not.toContain('class="student ');
    judge();
    expect(saveResult).toHaveBeenCalledTimes(3);
  });
});

describe('range-test average including blank or unscored answers', () => {
  it.each([
    { answers: ['draw', 'draw'], average: 85, unjudged: 0 },
    { answers: ['draw', 'skip'], average: 43, unjudged: 1 },
    { answers: ['skip', 'draw'], average: 43, unjudged: 1 },
    { answers: ['skip', 'skip'], average: 0, unjudged: 2 },
    { answers: ['unscored', 'draw'], average: 43, unjudged: 1 }
  ])('counts unjudged answers as zero: $answers', async ({ answers, average, unjudged }) => {
    await startTest();
    for (const [i, answer] of answers.entries()) {
      if (answer !== 'skip') drawStroke();
      if (answer === 'unscored') vi.mocked(isScored).mockReturnValueOnce(false);
      if (i === 0) { app.click('#next'); loads.at(-1)!.resolve(); await settle(); }
    }
    judge();
    if (answers[0] === 'skip') expect(app.innerHTML).toContain('未回答：お手本「一」');
    finishReview();
    expect(app.innerHTML).toContain(`平均 ${average}点`);
    expect(app.innerHTML).toContain(`${2 - unjudged} / 2問を判定しました`);
    expect(app.innerHTML).toContain(`未回答・未判定 ${unjudged}問（0点で計算）`);
    answers.forEach((answer, i) => {
      expect(app.innerHTML).toContain(`<b>${['一', '二'][i]}</b>${answer === 'draw' ? '85点' : answer === 'skip' ? '未回答' : '未判定'}`);
    });
    expect(saveResult).toHaveBeenCalledTimes(2 - unjudged);
  });

  it('preserves both answers and saves neither when grading fails mid-batch', async () => {
    await startTest();
    drawStroke();
    app.click('#next'); loads.at(-1)!.resolve(); await settle();
    drawStroke();
    const error = new Error('evaluation failed');
    vi.mocked(evaluate).mockImplementationOnce(vi.mocked(evaluate).getMockImplementation()!).mockImplementationOnce(() => { throw error; });
    judge();
    expect(console.error).toHaveBeenCalledWith(error);
    expect(app.querySelector('#hint')!.textContent).toContain('もう一度押してください');
    expect(saveResult).not.toHaveBeenCalled();
    judge();
    expect(saveResult).toHaveBeenCalledTimes(2);
  });
});

describe('hold to hide the reviewed answer', () => {
  beforeEach(async () => {
    await restart({}, '?grade=e1&kanji=一&mode=test');
    loads[0].resolve();
    await settle();
    drawStroke();
    judge();
    expect(app.innerHTML).toContain('1 / 1問');
  });

  it.each(['onpointerup', 'onpointerleave', 'onpointercancel', 'onlostpointercapture', 'onpointermove'])('restores the student layer on %s', handler => {
    const button = app.querySelector('#hide-answer')!;
    const student = app.querySelector('#review-strokes')!;
    const send = (name: string, event: unknown) => (button[name] as (event: unknown) => void)(event);
    const pointer = { pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, clientX: 10, clientY: 20 };
    send('onpointerdown', { ...pointer, button: 2 });
    expect(student.setAttribute).not.toHaveBeenCalled();
    send('onpointerdown', pointer);
    expect(button.setPointerCapture).toHaveBeenCalledWith(1);
    expect(student.setAttribute).toHaveBeenLastCalledWith('visibility', 'hidden');
    expect(button.setAttribute).toHaveBeenLastCalledWith('aria-pressed', 'true');
    send('onpointerup', { ...pointer, pointerId: 2 });
    send('onpointermove', pointer);
    expect(student.setAttribute).toHaveBeenCalledTimes(1);
    send(handler, { ...pointer, clientX: 105 });
    expect(student.setAttribute).toHaveBeenLastCalledWith('visibility', 'visible');
    expect(button.setAttribute).toHaveBeenLastCalledWith('aria-pressed', 'false');
    send('onclick', { detail: 1 });
    expect(student.setAttribute).toHaveBeenCalledTimes(2);
  });

  it.each([' ', 'Enter'])('reflects keyboard hold and restores the student layer on release or blur (%j)', key => {
    const button = app.querySelector('#hide-answer')!;
    const student = app.querySelector('#review-strokes')!;
    const send = (name: string, key?: string) => (button[name] as (event: unknown) => void)({ key, preventDefault() {} });
    expect(app.innerHTML).toContain('id="hide-answer" aria-pressed="false"');
    send('onkeydown', key);
    expect(student.setAttribute).toHaveBeenLastCalledWith('visibility', 'hidden');
    expect(button.setAttribute).toHaveBeenLastCalledWith('aria-pressed', 'true');
    send('onkeyup', key);
    expect(student.setAttribute).toHaveBeenLastCalledWith('visibility', 'visible');
    expect(button.setAttribute).toHaveBeenLastCalledWith('aria-pressed', 'false');
    send('onkeydown', key);
    expect(student.setAttribute).toHaveBeenLastCalledWith('visibility', 'hidden');
    send('onblur');
    expect(student.setAttribute).toHaveBeenLastCalledWith('visibility', 'visible');
    expect(button.setAttribute).toHaveBeenLastCalledWith('aria-pressed', 'false');
  });

  it('toggles on activation without a pointer or key hold and resets when review is reopened', () => {
    const button = app.querySelector('#hide-answer')!;
    const student = app.querySelector('#review-strokes')!;
    const activate = () => button.onclick!({ detail: 0 });
    activate();
    expect(student.setAttribute).toHaveBeenLastCalledWith('visibility', 'hidden');
    expect(button.setAttribute).toHaveBeenLastCalledWith('aria-pressed', 'true');
    activate();
    expect(student.setAttribute).toHaveBeenLastCalledWith('visibility', 'visible');
    expect(button.setAttribute).toHaveBeenLastCalledWith('aria-pressed', 'false');
    activate();
    app.click('#next');
    app.click('#review');
    expect(app.innerHTML).toContain('id="hide-answer" aria-pressed="false"');
    expect(app.innerHTML).toContain('<g id="review-strokes">');
  });
});

describe('grade parameters', () => {
  it('stays on Home when reloaded after leaving a grade list', async () => {
    const url = new URL('https://example.test/kakitori/?grade=e1');
    vi.stubGlobal('location', url);
    vi.mocked(history.replaceState).mockImplementation((_state, _title, next) => { url.href = new URL(next!, url).href; });

    app.click('.back');
    expect(app.innerHTML).toContain('<h1>かきとり</h1>');

    await restart({}, url.search);
    expect(app.innerHTML).toContain('<h1>かきとり</h1>');
    expect(url.pathname).toBe('/kakitori/');
  });

  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty', 'unknown', ''])('falls back to the e1 list for grade=%s', async grade => {
    await restart({}, `?grade=${grade}`);
    expect(app.innerHTML).toContain('<h1>小学1年</h1>');
    expect(app.innerHTML).toContain('練習する漢字を選んでください');
    expect(app.querySelector('[data-kanji="一"]')).not.toBeNull();
    expect(history.replaceState).toHaveBeenLastCalledWith(null, '', '?grade=e1');
  });

  it.each([['e3', '小学3年'], ['joyo', '常用漢字']])('keeps the supported grade %s', async (grade, title) => {
    await restart({}, `?grade=${grade}`);
    expect(app.innerHTML).toContain(`<h1>${title}</h1>`);
    expect(app.innerHTML).toContain('練習する漢字を選んでください');
    expect(history.replaceState).toHaveBeenLastCalledWith(null, '', `?grade=${grade}`);
  });

  it.each(['inherited', 'non-array', 'unsupported'])('rejects %s metadata grade entries', async kind => {
    const data = Object.assign(Object.create({ e3: ['三'] }), { e1: ['一', '二'], joyo: ['一', '二'], extra: ['三'] });
    if (kind === 'non-array') data.e3 = '三';
    await restart({ meta: () => Promise.resolve({ ok: true, json: () => data }) }, `?grade=${kind === 'unsupported' ? 'extra' : 'e3'}`);
    expect(app.innerHTML).toContain('<h1>小学1年</h1>');
    expect(app.querySelector('[data-kanji="一"]')).not.toBeNull();
  });

  it('uses the fallback grade for next-kanji navigation', async () => {
    await restart({}, '?grade=constructor&kanji=一');
    loads[0].resolve();
    await settle();
    app.click('#next');
    expect(fetch).toHaveBeenLastCalledWith('./data/kanji/04e8c.svg');
    loads[1].resolve();
    await settle();
    expect(app.innerHTML).toContain('「二」の練習');
  });
});

describe('practice mode links', () => {
  it.each([['free', 'order'], ['order', 'free']])('keeps the new mode on reload after switching from %s to %s', async (initial, requested) => {
    const url = new URL(`https://example.test/kakitori/?grade=e1&kanji=一&mode=${initial}`);
    vi.mocked(history.replaceState).mockImplementation((_state, _title, next) => { url.href = new URL(next!, url).href; });
    await restart({}, url.search);
    loads[0].resolve(); await settle();

    const select = app.querySelector('#mode')!;
    expect(select.value).toBe(initial);
    select.value = requested;
    (select.onchange as (event: unknown) => void)({ target: select });
    expect(app.querySelector('#mode')!.value).toBe(requested);

    await restart({}, url.search);
    loads[0].resolve(); await settle();
    expect(app.innerHTML).toContain('「一」の練習');
    expect(app.querySelector('#mode')!.value).toBe(requested);
  });
});

describe('independent prompt loading', () => {
  it('waits for pending prompts before entering a test deep link', async () => {
    let resolvePrompts!: (response: unknown) => void;
    await restart({ prompts: () => new Promise(resolve => { resolvePrompts = resolve; }) }, '?grade=e1&kanji=一&mode=test');
    expect(loads).toHaveLength(0);
    expect(app.innerHTML).not.toContain(promptMessage);
    resolvePrompts(await promptResponse());
    await settle();
    expect(loads).toHaveLength(1);
    loads[0].resolve();
    await settle();
    expect(app.innerHTML).toContain('テストモード');
    expect(app.innerHTML).not.toContain(promptMessage);
  });

  it('waits for pending prompts when a range test is requested', async () => {
    let resolvePrompts!: (response: unknown) => void;
    await restart({ prompts: () => new Promise(resolve => { resolvePrompts = resolve; }) }, '?grade=e1');
    app.querySelector('#to')!.value = '2';
    app.querySelector('#test-count')!.value = '2';
    app.click('#start-test');
    await settle();
    expect(loads).toHaveLength(0);
    expect(app.innerHTML).not.toContain(promptMessage);
    resolvePrompts(await promptResponse());
    await settle();
    expect(loads).toHaveLength(1);
    loads[0].resolve();
    await settle();
    expect(app.innerHTML).toContain('テスト 1問目');
    expect(app.innerHTML).not.toContain(promptMessage);
  });

  it.each(['success', 'failure'])('ignores a pending test entry after navigation on prompt %s', async outcome => {
    let resolvePrompts!: (response: unknown) => void, rejectPrompts!: (error: Error) => void;
    await restart({ prompts: () => new Promise((resolve, reject) => { resolvePrompts = resolve; rejectPrompts = reject; }) }, '?grade=e1');
    app.querySelector('#to')!.value = '2';
    app.querySelector('#test-count')!.value = '2';
    app.click('#start-test');
    app.click('.back');
    if (outcome === 'success') resolvePrompts(await promptResponse());
    else rejectPrompts(new Error('offline'));
    await settle();
    expect(app.innerHTML).toContain('学年を選んでください');
    expect(app.innerHTML).not.toContain(promptMessage);
    expect(loads).toHaveLength(0);
  });

  it('renders home before prompts settle and allows free and order practice after a prompt failure', async () => {
    let rejectPrompts!: (error: Error) => void;
    await restart({ prompts: () => new Promise((_resolve, reject) => { rejectPrompts = reject; }) });
    expect(app.innerHTML).toContain('学年を選んでください');
    const error = new Error('Failed to fetch');
    rejectPrompts(error);
    await settle();
    expect(console.error).toHaveBeenCalledWith(error);
    expect(app.innerHTML).not.toContain(error.message);
    app.click('[data-grade="e1"]');
    app.click('[data-kanji="一"]');
    loads[0].resolve();
    await settle();
    expect(app.innerHTML).toContain('「一」の練習');
    expect(app.querySelector('#mode')!.value).toBe('free');
    const select = app.querySelector('#mode')!;
    select.value = 'order';
    (select.onchange as (event: unknown) => void)({ target: select });
    expect(app.querySelector('#mode')!.value).toBe('order');
    expect(app.querySelector('#judge')).not.toBeNull();
  });

  it('blocks a range test with a fixed notice and retries into the requested test', async () => {
    let available = false;
    await restart({ prompts: () => available ? promptResponse() : Promise.reject(new Error('offline')) }, '?grade=e1');
    app.querySelector('#to')!.value = '2';
    app.querySelector('#test-count')!.value = '2';
    app.click('#start-test');
    await settle();
    expect(app.innerHTML).toContain(promptMessage);
    expect(app.innerHTML).not.toContain('offline');
    expect(loads).toHaveLength(0);
    available = true;
    app.click('#prompt-retry');
    await settle();
    expect(loads).toHaveLength(1);
    loads[0].resolve();
    await settle();
    expect(app.innerHTML).toContain('テスト 1問目');
    expect(app.innerHTML).toContain('テスト 1 / 2問');
    expect(app.innerHTML).not.toContain(promptMessage);
  });

  it('guards the practice mode selector and retries into test mode', async () => {
    let available = false;
    await restart({ prompts: () => available ? promptResponse() : Promise.reject(new Error('offline')) }, '?grade=e1&kanji=一');
    loads[0].resolve();
    await settle();
    const select = app.querySelector('#mode')!;
    select.value = 'test';
    (select.onchange as (event: unknown) => void)({ target: select });
    await settle();
    expect(select.value).toBe('free');
    expect(app.innerHTML).toContain(promptMessage);
    expect(app.innerHTML).not.toContain('もんだい');
    available = true;
    app.click('#prompt-retry');
    await settle();
    expect(app.innerHTML).toContain('もんだい');
    expect(app.innerHTML).toContain('テストモード');
  });

  it('falls back to free practice for a test deep link and retries the same kanji', async () => {
    let available = false;
    await restart({ prompts: () => available ? promptResponse() : Promise.reject(new Error('offline')) }, '?grade=e1&kanji=二&mode=test');
    loads[0].resolve();
    await settle();
    expect(app.querySelector('#mode')!.value).toBe('free');
    expect(app.innerHTML).toContain(promptMessage);
    available = true;
    app.click('#prompt-retry');
    await settle();
    expect(fetch).toHaveBeenLastCalledWith('./data/kanji/04e8c.svg');
    loads[1].resolve();
    await settle();
    expect(app.innerHTML).toContain('もんだい');
  });

  it('keeps a test deep link working when prompts are already available', async () => {
    await restart({}, '?grade=e1&kanji=一&mode=test');
    loads[0].resolve();
    await settle();
    expect(app.innerHTML).toContain('テストモード');
    expect(app.innerHTML).not.toContain(promptMessage);
  });

  it('shows the deep-link notice on the landing list without a kanji parameter', async () => {
    await restart({ prompts: () => Promise.reject(new Error('offline')) }, '?grade=e1&mode=test');
    expect(app.innerHTML).toContain('練習する漢字を選んでください');
    expect(app.innerHTML).toContain(promptMessage);
    expect(app.querySelector('#prompt-retry')).not.toBeNull();
  });

  it('keeps the notice and allows another attempt when retry fails', async () => {
    await restart({ prompts: () => Promise.reject(new Error('offline')) }, '?grade=e1');
    app.querySelector('#to')!.value = '2';
    app.querySelector('#test-count')!.value = '2';
    app.click('#start-test');
    await settle();
    app.click('#prompt-retry');
    await settle();
    expect(app.innerHTML).toContain(promptMessage);
    expect(app.querySelector('#prompt-retry')!.disabled).toBe(false);
    expect(loads).toHaveLength(0);
  });

  it.each(['404', 'bad JSON', 'empty data'])('treats prompt %s as unavailable without blocking startup', async failure => {
    const json = vi.fn(() => { if (failure === 'bad JSON') throw new SyntaxError('bad JSON'); return {}; });
    await restart({ prompts: () => Promise.resolve({ ok: failure !== '404', status: 404, json }) });
    expect(app.innerHTML).toContain('学年を選んでください');
    expect(console.error).toHaveBeenCalled();
    if (failure === '404') expect(json).not.toHaveBeenCalled();
    app.click('[data-grade="e1"]');
    app.querySelector('#to')!.value = '2';
    app.querySelector('#test-count')!.value = '2';
    app.click('#start-test');
    await settle();
    expect(app.innerHTML).toContain(promptMessage);
    expect(loads).toHaveLength(0);
  });

  it('does not enter a test when a retry succeeds after navigating away', async () => {
    let resolveRetry!: (response: unknown) => void;
    let retry = false;
    await restart({ prompts: () => retry ? new Promise(resolve => { resolveRetry = resolve; }) : Promise.reject(new Error('offline')) }, '?grade=e1');
    app.querySelector('#to')!.value = '2';
    app.querySelector('#test-count')!.value = '2';
    app.click('#start-test');
    await settle();
    retry = true;
    app.click('#prompt-retry');
    app.click('.back');
    resolveRetry(await promptResponse());
    await settle();
    expect(app.innerHTML).toContain('学年を選んでください');
    expect(loads).toHaveLength(0);
  });

  it('keeps the startup alert when metadata fails', async () => {
    await restart({ meta: () => Promise.reject(new Error('meta offline')) });
    expect(app.innerHTML).toBe('<p role="alert">データを読み込めませんでした。ページを再読み込みしてください。</p>');
  });
});

describe('practice reference loading screens', () => {
  it('shows a reference error with retry and a working back-to-list button', async () => {
    await startTest();
    app.click('#next');
    const error = new Error('Failed to fetch');
    loads[1].reject(error);
    await settle();
    expect(app.innerHTML).toContain('<p role="alert">通信状態を確認して、もう一度お試しください。</p>');
    expect(app.innerHTML).not.toContain(error.message);
    expect(console.error).toHaveBeenCalledExactlyOnceWith(error);
    expect(app.innerHTML).toContain('もう一度</button>');
    expect(app.innerHTML).toContain('← 漢字一覧</button>');
    expect(app.querySelector('#retry')).not.toBeNull();
    app.click('.back');
    expect(app.innerHTML).toContain('練習する漢字を選んでください');
  });

  it('retries the same kanji and restores practice without advancing the test', async () => {
    await startTest();
    app.click('#next');
    loads[1].reject(new Error('offline'));
    await settle();
    app.click('#retry');
    expect(fetch).toHaveBeenLastCalledWith('./data/kanji/04e8c.svg');
    expect(app.innerHTML).toContain('お手本を読み込んでいます');
    loads[2].resolve();
    await settle();
    expect(app.innerHTML).toContain('テスト 2問目');
    expect(app.querySelector('#judge')).not.toBeNull();
  });

  it('ignores a stale failure after a different kanji has loaded', async () => {
    await startTest();
    app.click('#next');
    app.click('.back');
    await startTest();
    const current = app.innerHTML;
    loads[1].reject(new Error('late failure'));
    await settle();
    expect(app.innerHTML).toBe(current);
    expect(app.innerHTML).not.toContain('role="alert"');
    expect(app.querySelector('#retry')).toBeNull();
  });

  it('disables empty-list tests and guards direct start calls without loading a reference', () => {
    app.click('.back');
    app.click('#weak');
    expect(app.innerHTML).toContain('id="start-test" class="primary" disabled');
    expect(app.innerHTML).toContain('テストに出題する漢字がありません。');
    app.click('#start-test');
    expect(app.querySelector('#test-error')!.textContent).toBe('テストに出題する漢字がありません。');
    expect(loads).toHaveLength(0);
    expect(app.innerHTML).not.toContain('1〜0');
  });

  it.each(['resolve', 'reject'] as const)('ignores a stale next click before the pending reference %ss', async outcome => {
    await startTest();
    const next = app.querySelector('#next')!.onclick!;
    next({});
    next({});
    expect(app.innerHTML).toContain('お手本を読み込んでいます');
    expect(app.querySelector('#judge')).toBeNull();
    if (outcome === 'resolve') loads[1].resolve();
    else loads[1].reject(new Error('late failure'));
    await settle();
    expect(app.innerHTML).toContain(outcome === 'resolve' ? 'テスト 2問目' : 'お手本を読み込めませんでした');
    expect(app.innerHTML).not.toContain('テスト 3問目');
  });

  it('removes scoring controls during loading and restores working controls after completion', async () => {
    await startTest();
    app.click('#next');
    expect(app.innerHTML).toContain('お手本を読み込んでいます');
    expect(app.querySelector('#judge')).toBeNull();
    expect(app.querySelector('#board')).toBeNull();
    expect(app.querySelector('#next')).toBeNull();
    expect(saveResult).not.toHaveBeenCalled();
    loads[1].resolve();
    await settle();
    expect(app.innerHTML).toContain('テスト 2問目');
    drawStroke();
    app.click('#judge');
    frames.shift()!(0);
    expect(evaluate).toHaveBeenCalledOnce();
    expect(saveResult).toHaveBeenCalledExactlyOnceWith('二', 85);
  });

  it('discards a batch queued before returning to the previous question', async () => {
    await startTest();
    app.click('#next');
    loads.at(-1)!.resolve();
    await settle();
    drawStroke();
    app.click('#judge');
    app.click('#previous');
    frames.shift()!(0);
    expect(evaluate).not.toHaveBeenCalled();
    expect(saveResult).not.toHaveBeenCalled();
    expect(app.innerHTML).toContain('テスト 1問目');
  });
});

describe('model stroke animation lengths', () => {
  it.each([[80], [220], [80, 220], []])('normalizes reference dash lengths for source paths %j', async (...lengths: number[]) => {
    vi.stubGlobal('DOMParser', class {
      parseFromString() { return { querySelectorAll: () => lengths.map(length => ({ getAttribute: () => String(length) })) }; }
    });
    vi.spyOn(document, 'createElementNS').mockImplementation(((_namespace: string, tag: string) => {
      let length = 0;
      return tag === 'svg' ? { namespaceURI: 'http://www.w3.org/2000/svg', style: {}, append() {}, remove() {} }
        : { setAttribute: (_name: string, value: string) => { length = Number(value); }, getTotalLength: () => length, getPointAtLength: (x: number) => ({ x, y: 0 }) };
    }) as typeof document.createElementNS);
    app.click('[data-kanji="一"]');
    loads[0].resolve();
    await settle();
    const paths = [...app.innerHTML.matchAll(/<polyline class="ref [^"]*"[^>]*>/g)].map(match => match[0]);
    expect(paths).toHaveLength(lengths.length);
    for (const path of paths) expect(path).toContain('pathLength="160"');
  });
});
