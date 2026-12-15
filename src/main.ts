import './style.css';
import './mobile.css';
import { correctionStrokeIndices, evaluate, isScored, type Evaluation, type Point, type Stroke } from './scoring';
import { clearProgress, loadProgress, saveResult } from './storage';
import { registerSafeUpdate } from './safeUpdate';
import { modeForKanjiSelection, randomItem, selectRandom } from './selection';
import { loadSlowDemo, saveSlowDemo } from './preferences';
import { createLatestLoad } from './latestLoad';
import { createPointerStroke } from './pointerStroke';
import { emptyRangeMessage, rangeTestError } from './rangeTest';

type Meta = Record<string, string[]>;
type Prompts = Record<string, { reading: string; example: string }>;
const labels: Record<string, string> = { e1: '小学1年', e2: '小学2年', e3: '小学3年', e4: '小学4年', e5: '小学5年', e6: '小学6年', j1: '中学1年（参考）', j2: '中学2年（参考）', j3: '中学3年（参考）', joyo: '常用漢字' };
const app = document.querySelector<HTMLDivElement>('#app')!;
let meta: Meta, prompts: Prompts | undefined, grade = 'e1', selected = '', mode = 'free', strokes: Stroke[] = [], reference: Stroke[] = [], showModel = true, debug = new URLSearchParams(location.search).has('debug');
let testQueue: string[] = [], testIndex = 0, testScores: Array<number | undefined> = [];
let resultSaved = false;
let slowDemo = loadSlowDemo();
let practiceSequence: string[] | undefined;
const referenceLoad = createLatestLoad(loadReference, value => { reference = value; renderPractice(); }, referenceError);

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) registerSafeUpdate(() => ({
  unjudgedAnswer: strokes.length > 0 && !resultSaved && !!app.querySelector('#board'),
  activeTest: testQueue.length > 0
}));

function urlFor(char: string) { return `./data/kanji/${char.codePointAt(0)!.toString(16).padStart(5, '0')}.svg`; }
function setQuery(values: Record<string, string>) { const q = new URLSearchParams(values).toString(); history.replaceState(null, '', q ? `?${q}` : location.pathname); }
function escapeHtml(value: string) { const el = document.createElement('span'); el.textContent = value; return el.innerHTML; }
function validGrade(key: string) { return Object.prototype.hasOwnProperty.call(labels, key) && Object.prototype.hasOwnProperty.call(meta, key) && Array.isArray(meta[key]) ? key : 'e1'; }

async function loadPrompts() {
  try {
    const response = await fetch('./data/prompts.json');
    if (!response.ok) throw new Error(`prompts.json: HTTP ${response.status}`);
    const data: Prompts = await response.json();
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Object.keys(data).length || Object.values(data).some(prompt => !prompt || typeof prompt.reading !== 'string' || typeof prompt.example !== 'string')) throw new Error('Invalid prompts.json');
    prompts = data;
    return true;
  } catch (error) { console.error(error); return false; }
}

function promptNotice(continueTest: () => void) {
  app.querySelector('#prompt-notice')?.remove();
  app.querySelector('main')!.insertAdjacentHTML('afterbegin', '<section id="prompt-notice" class="notice"><p role="alert">テスト問題を読み込めませんでした。通信状態を確認して、もう一度お試しください。</p><button id="prompt-retry">もう一度</button></section>');
  const button = app.querySelector<HTMLButtonElement>('#prompt-retry')!;
  button.onclick = async () => {
    button.disabled = true;
    promptsReady = loadPrompts();
    const loaded = await promptsReady;
    if (app.querySelector('#prompt-retry') !== button) return;
    button.disabled = false;
    if (loaded) { app.querySelector('#prompt-notice')!.remove(); continueTest(); }
  };
}

async function enterTest(continueTest: () => void) {
  const screen = app.querySelector('main');
  if (!prompts) await promptsReady;
  if (app.querySelector('main') !== screen) return;
  if (prompts) continueTest();
  else promptNotice(continueTest);
}

async function loadReference(char: string) {
  const text = await fetch(urlFor(char)).then(r => { if (!r.ok) throw new Error('お手本を読み込めませんでした'); return r.text(); });
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.style.position = 'absolute'; svg.style.visibility = 'hidden';
  const paths = [...doc.querySelectorAll('path')].map(p => { const copy = document.createElementNS(svg.namespaceURI, 'path') as SVGPathElement; copy.setAttribute('d', p.getAttribute('d') || ''); svg.append(copy); return copy; });
  document.body.append(svg);
  const result = paths.map(path => Array.from({ length: 48 }, (_, i) => { const p = path.getPointAtLength(path.getTotalLength() * i / 47); return { x: p.x / 109, y: p.y / 109 }; }));
  svg.remove();
  return result;
}

function home() {
  referenceLoad.invalidate();
  selected = ''; testQueue = [];
  if (new URLSearchParams(location.search).has('grade')) setQuery(debug ? { debug: '1' } : {});
  app.innerHTML = `<header><h1>かきとり</h1><p>書き順を見ながら、漢字を楽しく練習しよう</p></header><main>
    <section aria-labelledby="grade-title"><h2 id="grade-title">学年を選んでください</h2><div class="grade-grid">${Object.entries(labels).map(([key, label]) => `<button class="grade" data-grade="${key}">${label}<small>${meta[key].length}字</small></button>`).join('')}</div></section>
    <section><h2>学習メニュー</h2><div class="menu"><button id="weak">苦手な漢字</button><button id="progress">これまでの練習</button></div><p class="privacy">学習記録はこの端末だけに保存され、外部へ送信されません。</p></section></main>`;
  app.querySelectorAll<HTMLButtonElement>('[data-grade]').forEach(b => b.onclick = () => choose(b.dataset.grade!));
  app.querySelector<HTMLButtonElement>('#progress')!.onclick = progressView;
  app.querySelector<HTMLButtonElement>('#weak')!.onclick = () => { const weak = Object.entries(loadProgress()).filter(([, p]) => p.lowScores > 0).sort((a, b) => b[1].lowScores - a[1].lowScores).map(([k]) => k); list('苦手な漢字', weak, true); };
}

function choose(key: string) { grade = validGrade(key); testQueue = []; setQuery({ grade }); list(labels[grade], meta[grade]); }
function list(title: string, chars: string[], weakList = false) {
  practiceSequence = weakList ? [...chars] : undefined;
  referenceLoad.invalidate();
  app.innerHTML = `<header class="compact"><button class="back" aria-label="ホームへ戻る">← ホーム</button><h1>${title}</h1></header><main><section><h2>練習する漢字を選んでください</h2>${grade.startsWith('j') ? '<p class="notice">中学校には公式の学年別配当がないため、常用漢字の学習用参考区分です。</p>' : ''}<div class="filters"><label>漢字を検索 <input id="search" maxlength="2" inputmode="text" placeholder="例：海"></label><label>番号 <input id="from" type="number" min="1" value="1"> 〜 <input id="to" type="number" min="1" value="${Math.min(25, chars.length)}"></label><button id="range">しぼりこむ</button><button id="random" ${chars.length ? '' : 'disabled'}>ランダム練習</button></div><div class="test-maker"><h3>範囲からテストを作る</h3><label>出題数 <input id="test-count" type="number" min="1" value="5"> 問</label><button id="start-test" class="primary" ${chars.length ? '' : 'disabled'}>この範囲からテスト</button><p id="test-error" role="alert">${chars.length ? '' : emptyRangeMessage}</p></div><p id="count">${chars.length}字</p>${chars.length ? '' : '<p class="hint">練習する漢字はまだありません。</p>'}<div class="kanji-grid">${chars.map((k, i) => `<button data-kanji="${k}" aria-label="${k}を練習"><span>${k}</span><small>${i + 1}</small></button>`).join('')}</div></section></main>`;
  app.querySelector<HTMLButtonElement>('.back')!.onclick = home;
  const buttons = [...app.querySelectorAll<HTMLButtonElement>('[data-kanji]')];
  buttons.forEach(b => b.onclick = () => { testQueue = []; mode = modeForKanjiSelection(mode); practice(b.dataset.kanji!); });
  let from = 1, to = chars.length;
  const applyFilters = () => {
    const q = app.querySelector<HTMLInputElement>('#search')!.value;
    buttons.forEach((b, i) => b.hidden = (!!q && b.dataset.kanji !== q) || i + 1 < from || i + 1 > to);
  };
  app.querySelector<HTMLInputElement>('#search')!.oninput = applyFilters;
  app.querySelector<HTMLButtonElement>('#range')!.onclick = () => {
    from = Number((app.querySelector('#from') as HTMLInputElement).value || 1); to = Number((app.querySelector('#to') as HTMLInputElement).value || chars.length);
    applyFilters();
  };
  app.querySelector<HTMLButtonElement>('#random')!.onclick = () => {
    const filtered = buttons.filter(b => !b.hidden).map(b => b.dataset.kanji!);
    const char = randomItem(filtered.length ? filtered : chars);
    if (char === undefined) return;
    testQueue = []; mode = modeForKanjiSelection(mode); practice(char);
  };
  app.querySelector<HTMLButtonElement>('#start-test')!.onclick = () => {
    const from = Number((app.querySelector('#from') as HTMLInputElement).value), to = Number((app.querySelector('#to') as HTMLInputElement).value), count = Number((app.querySelector('#test-count') as HTMLInputElement).value), error = app.querySelector<HTMLElement>('#test-error')!;
    error.textContent = rangeTestError(chars.length, from, to, count);
    if (error.textContent) return;
    enterTest(() => { testQueue = selectRandom(chars, from, to, count); testScores = Array(count); testIndex = 0; mode = 'test'; practice(testQueue[0]); });
  };
}

function referenceError(error: unknown) {
  console.error(error);
  app.innerHTML = `<header class="compact"><button class="back">← 漢字一覧</button><h1>お手本を読み込めませんでした</h1></header><main><p role="alert">通信状態を確認して、もう一度お試しください。</p><div class="actions"><button id="retry" class="primary">もう一度</button></div></main>`;
  app.querySelector<HTMLButtonElement>('.back')!.onclick = () => choose(grade);
  app.querySelector<HTMLButtonElement>('#retry')!.onclick = () => practice(selected);
}

async function practice(char: string) {
  resultSaved = false;
  selected = char; strokes = []; reference = []; showModel = mode !== 'test'; setQuery({ grade, ...(mode === 'test' ? {} : { kanji: char }), mode, ...(debug ? { debug: '1' } : {}) });
  app.innerHTML = '<header class="compact"><button class="back">← 漢字一覧</button><h1>読み込み中</h1></header><main><p role="status">お手本を読み込んでいます…</p></main>';
  app.querySelector<HTMLButtonElement>('.back')!.onclick = () => choose(grade);
  await referenceLoad.run(char);
}

function referencePaths(animated = false) { return reference.map((s, i) => `<polyline class="ref ${animated ? 'animate' : ''}" pathLength="160" style="--i:${i}" points="${s.map(p => `${p.x * 100},${p.y * 100}`).join(' ')}"/><text class="number" x="${s[0].x * 100}" y="${s[0].y * 100}">${i + 1}</text>`).join(''); }
function studentPaths(result?: Evaluation) { return strokes.map((s, i) => `<polyline class="student ${result && (!result.strokes[i] || result.strokes[i].score < 55 || result.strokes[i].expected !== i) ? 'wrong' : result ? 'correct' : ''}" data-stroke="${i}" points="${s.map(p => `${p.x * 100},${p.y * 100}`).join(' ')}"/>`).join(''); }
function correctionPaths(result: Evaluation) { return correctionStrokeIndices(result.strokes).map(i => reference[i] ? `<polyline class="correction" points="${reference[i].map(p => `${p.x * 100},${p.y * 100}`).join(' ')}"/>` : '').join(''); }
function testQuestion(result?: Evaluation) { const prompt = prompts?.[selected]; if (mode !== 'test' || !prompt) return ''; const reading = escapeHtml(prompt.reading), example = escapeHtml(prompt.example.replaceAll(selected, '□')); return result ? `<section class="test-question answered"><h2>答え：「${selected}」</h2><p>読み：${reading}</p></section>` : `<section class="test-question"><h2>もんだい</h2><p>読み：<strong>${reading}</strong></p><p>例文：${example}</p><strong>□に入る漢字を一字で書きましょう。</strong></section>`; }

function renderPractice(result?: Evaluation) {
  const activeTest = mode === 'test' && !result;
  if (activeTest) showModel = false;
  const title = activeTest ? `テスト${testQueue.length ? ` ${testIndex + 1}問目` : ''}` : mode === 'test' ? `答え：「${selected}」` : `「${selected}」の練習`;
  const toolbar = activeTest ? '<div class="toolbar"><span>テストモード</span></div>' : `<div class="toolbar" role="group" aria-label="練習モード"><label>モード <select id="mode"><option value="free">自由練習</option><option value="order">書き順練習</option><option value="test">テスト</option></select></label><span>正しい画数：${reference.length}画</span></div>`;
  app.innerHTML = `<header class="compact"><button class="back">← 漢字一覧</button><h1>${title}</h1></header><main class="practice">${testQueue.length ? `<p class="test-progress">テスト ${testIndex + 1} / ${testQueue.length}問</p>` : ''}${testQuestion(result)}${toolbar}${result ? resultHtml(result) : ''}<div class="board-wrap"><svg id="board" viewBox="0 0 100 100" aria-label="漢字を書く場所"><line x1="50" y1="0" x2="50" y2="100"/><line x1="0" y1="50" x2="100" y2="50"/>${showModel ? referencePaths() : ''}${result ? correctionPaths(result) : ''}${studentPaths(result)}${result?.passed ? '<circle class="success-circle" cx="50" cy="50" r="45"/><text class="success-mark" x="50" y="57">○</text>' : ''}</svg></div><p id="hint" class="hint" aria-live="polite">${strokes.length ? `${strokes.length}画目を書きました` : '枠の中に書いてみよう'}</p><div class="actions"><button id="undo">一画戻す</button><button id="clear">全部消す</button>${activeTest ? '' : '<button id="model">お手本を見る</button>'}<button id="judge" class="primary">判定する</button><button id="next">${testQueue.length && testIndex === testQueue.length - 1 ? 'テスト結果' : '次の漢字'}</button></div>${debug ? debugHtml(result) : ''}</main>`;
  const modeSelect = app.querySelector<HTMLSelectElement>('#mode'); if (modeSelect) modeSelect.value = mode;
  bindCanvas(result);
  app.querySelector<HTMLButtonElement>('.back')!.onclick = () => choose(grade);
  if (modeSelect) modeSelect.onchange = e => { const requested = (e.target as HTMLSelectElement).value; const changeMode = () => { if (mode === 'test' && requested !== 'test' && testQueue.length) { testQueue = []; testScores = []; testIndex = 0; } mode = requested; resultSaved = false; showModel = mode !== 'test'; renderPractice(); }; if (requested === 'test') { modeSelect.value = mode; enterTest(changeMode); } else changeMode(); };
  app.querySelector<HTMLButtonElement>('#undo')!.onclick = () => { strokes.pop(); resultSaved = false; renderPractice(); };
  app.querySelector<HTMLButtonElement>('#clear')!.onclick = () => { strokes = []; resultSaved = false; renderPractice(); };
  const modelButton = app.querySelector<HTMLButtonElement>('#model'); if (modelButton) modelButton.onclick = showDemo;
  app.querySelector<HTMLButtonElement>('#judge')!.onclick = e => { const button = e.currentTarget as HTMLButtonElement; button.disabled = true; button.textContent = '判定中…'; requestAnimationFrame(() => { if (app.querySelector('#judge') !== button) return; try { const r = evaluate(strokes, reference); if (!isScored(r)) { button.disabled = false; button.textContent = '判定する'; app.querySelector('#hint')!.textContent = r.messages[0]; return; } if (mode === 'test' && testQueue.length) testScores[testIndex] = r.total; showModel = true; renderPractice(r); if (!resultSaved) { saveResult(selected, r.total); resultSaved = true; } requestAnimationFrame(() => app.querySelector<HTMLElement>('.result')?.focus()); } catch (error) { console.error(error); button.disabled = false; button.textContent = '判定する'; app.querySelector('#hint')!.textContent = '判定できませんでした。もう一度押してください。'; } }); };
  app.querySelector<HTMLButtonElement>('#next')!.onclick = () => {
    if (testQueue.length || !practiceSequence?.length) { next(); return; }
    practice(practiceSequence[(practiceSequence.indexOf(selected) + 1) % practiceSequence.length]);
  };
}

function bindCanvas(result?: Evaluation) {
  const board = app.querySelector<SVGSVGElement>('#board')!, drawing = createPointerStroke(strokes);
  let restartingTest = false;
  const point = (e: PointerEvent): Point => { const r = board.getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) }; };
  const redraw = () => { board.querySelectorAll('.student').forEach(n => n.remove()); board.insertAdjacentHTML('beforeend', studentPaths()); };
  board.onpointerdown = e => {
    if (!drawing.down(e, point(e))) return;
    if (mode === 'test' && result) {
      restartingTest = true; showModel = false;
      board.querySelectorAll('.ref,.number,.correction,.success-circle,.success-mark').forEach(n => n.remove());
      redraw();
    }
    resultSaved = false; e.preventDefault(); board.setPointerCapture(e.pointerId);
  };
  board.onpointermove = e => { if (!drawing.move(e, point(e))) return; resultSaved = false; e.preventDefault(); redraw(); };
  board.onpointerup = e => { if (drawing.move(e, point(e))) redraw(); if (!drawing.up(e)) return; if (restartingTest) renderPractice(); try { const i = strokes.length - 1; const partial = reference[i] ? evaluate([strokes[i]], [reference[i]]).strokes[0] : null; app.querySelector('#hint')!.textContent = partial && partial.score >= 45 ? `${i + 1}画目：OK！` : reference[i] ? `${i + 1}画目：お手本と見くらべよう` : '画数が多いようです'; } catch (error) { console.error(error); } };
  board.onpointercancel = board.onlostpointercapture = e => { if (drawing.cancel(e)) { resultSaved = false; if (restartingTest) renderPractice(); else redraw(); } };
}

function resultHtml(r: Evaluation) { return `<section class="result ${r.passed ? 'passed' : 'needs-work'}" tabindex="-1" role="status"><h2>${r.passed ? '◎ ' : ''}${r.total}点</h2><p>${r.passed ? 'たいへんよくできました！' : '赤い線のところを、お手本と見くらべよう'}</p><div class="scores"><span>書き順 <b>${r.order}点</b></span><span>書く方向 <b>${r.direction}点</b></span><span>位置 <b>${r.position}点</b></span><span>形 <b>${r.shape}点</b></span></div><ul>${r.messages.map(m => `<li>${m}</li>`).join('')}</ul></section>`; }
function debugHtml(r?: Evaluation) { return `<details class="debug" open><summary>開発者用デバッグ</summary><p>実線：入力／点線：お手本　採点結果：${r ? escapeHtml(JSON.stringify(r.strokes)) : '未判定'}</p><svg viewBox="0 0 100 100">${referencePaths()}${studentPaths()}</svg></details>`; }

function showDemo() {
  showModel = true; renderPractice(); const board = app.querySelector('#board')!; board.querySelectorAll('.ref,.number').forEach(n => n.remove()); board.insertAdjacentHTML('beforeend', referencePaths(true));
  board.classList.toggle('slow', slowDemo);
  const controls = document.createElement('div'); controls.className = 'demo-controls'; controls.innerHTML = `<button id="replay">最初から</button><button id="pause">一時停止</button><label><input id="slow" type="checkbox" ${slowDemo ? 'checked' : ''}> ゆっくり</label>`; board.parentElement!.after(controls);
  controls.querySelector<HTMLButtonElement>('#replay')!.onclick = showDemo;
  controls.querySelector<HTMLButtonElement>('#pause')!.onclick = e => { board.classList.toggle('paused'); (e.target as HTMLButtonElement).textContent = board.classList.contains('paused') ? '再生' : '一時停止'; };
  controls.querySelector<HTMLInputElement>('#slow')!.onchange = e => { slowDemo = (e.target as HTMLInputElement).checked; saveSlowDemo(slowDemo); board.classList.toggle('slow', slowDemo); };
}

function next() { if (testQueue.length) { if (++testIndex >= testQueue.length) showTestSummary(); else practice(testQueue[testIndex]); return; } grade = validGrade(grade); const chars = meta[grade], i = chars.indexOf(selected); practice(chars[(i + 1) % chars.length]); }
function showTestSummary() { referenceLoad.invalidate(); const answered = testScores.filter((score): score is number => score !== undefined), average = testQueue.length ? Math.round(answered.reduce((a, b) => a + b, 0) / testQueue.length) : 0; app.innerHTML = `<header class="compact"><button class="back">← 漢字一覧</button><h1>テスト結果</h1></header><main><section class="test-summary"><h2>平均 ${average}点</h2><p>${answered.length} / ${testQueue.length}問を判定しました</p><p>未判定 ${testQueue.length - answered.length}問（0点で計算）</p><div class="test-results">${testQueue.map((char, i) => `<span><b>${char}</b>${testScores[i] === undefined ? '未判定' : `${testScores[i]}点`}</span>`).join('')}</div><div class="actions"><button id="retry">同じ漢字でもう一度</button><button id="finish" class="primary">漢字一覧へ</button></div></section></main>`; app.querySelector<HTMLButtonElement>('.back')!.onclick = () => choose(grade); app.querySelector<HTMLButtonElement>('#finish')!.onclick = () => choose(grade); app.querySelector<HTMLButtonElement>('#retry')!.onclick = () => enterTest(() => { testScores = Array(testQueue.length); testIndex = 0; mode = 'test'; practice(testQueue[0]); }); }
function progressView() { referenceLoad.invalidate(); const rows = Object.entries(loadProgress()); app.innerHTML = `<header class="compact"><button class="back">← ホーム</button><h1>これまでの練習</h1></header><main><table><thead><tr><th>漢字</th><th>練習回数</th><th>最新</th><th>最高点</th></tr></thead><tbody>${rows.map(([k, p]) => `<tr><th>${k}</th><td>${p.attempts}回</td><td>${p.latest}点</td><td>${p.best}点</td></tr>`).join('') || '<tr><td colspan="4">まだ記録がありません</td></tr>'}</tbody></table><button id="erase" class="danger">学習記録を消す</button></main>`; app.querySelector<HTMLButtonElement>('.back')!.onclick = home; app.querySelector<HTMLButtonElement>('#erase')!.onclick = () => { if (confirm('この端末の学習記録をすべて消しますか？')) { clearProgress(); progressView(); } }; }

let promptsReady = loadPrompts();
fetch('./data/meta.json').then(r => { if (!r.ok) throw new Error('meta.json'); return r.json(); }).then(async (data: Meta) => {
  meta = data;
  const q = new URLSearchParams(location.search);
  grade = validGrade(q.get('grade') || '');
  mode = ['free', 'order', 'test'].includes(q.get('mode') || '') ? q.get('mode')! : 'free';
  const needsPrompts = mode === 'test' && !(await promptsReady);
  if (needsPrompts) mode = 'free';
  const char = q.get('kanji'), practiceChar = char && meta.joyo.includes(char) ? char : undefined;
  if (practiceChar) await practice(practiceChar);
  else if (q.has('grade')) choose(grade);
  else home();
  if (needsPrompts && (!practiceChar || selected === practiceChar) && mode === 'free') promptNotice(() => { mode = 'test'; if (practiceChar) practice(practiceChar); else choose(grade); });
}).catch(() => app.innerHTML = '<p role="alert">データを読み込めませんでした。ページを再読み込みしてください。</p>');
