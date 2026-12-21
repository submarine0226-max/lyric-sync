import './styles.css';
import { decodeText, formatTime, parseSubtitleFile, parseTime, safeFileName, toAss, toLrc, toSrt, toVtt, type ExportOptions } from './lyrics/formats';
import { activeIndex, hasWordTimes, lineEnd, shiftEntry, sortedEntries, type Entry, type WordUnit } from './lyrics/model';
import { LYRIC_KIND_LABELS, splitLyrics, type LyricKind } from './lyrics/split';
import { LineTimer, WordTimer } from './lyrics/timer';
import { FilePlayer, parseYouTubeId, YouTubePlayer, type Player, type PlayerEvents } from './player';
import { decodePeaks, WaveformView } from './waveform';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- State ----------

type Step = 'song' | 'lyrics' | 'sync' | 'edit' | 'save';
const STEPS: Step[] = ['song', 'lyrics', 'sync', 'edit', 'save'];

interface Saved {
  rawLyrics: string;
  kind: LyricKind;
  entries: Entry[];
  unit: WordUnit;
  /** Which version of the lyrics goes on the second line, for two-line subtitles. */
  subKind: LyricKind | 'none';
  sourceName: string;
  youtubeId: string | null;
  title: string;
  artist: string;
}

const STORAGE_KEY = 'lyric-sync:v1';

const state: Saved = {
  rawLyrics: '',
  kind: 'original',
  entries: [],
  unit: 'word',
  subKind: 'none',
  sourceName: '',
  youtubeId: null,
  title: '',
  artist: '',
};

let step: Step = 'song';
let player: Player | null = null;
let session: { kind: 'line'; timer: LineTimer } | { kind: 'word'; timer: WordTimer } | null = null;
let syncMode: 'line' | 'word' = 'line';
type Format = 'lrc' | 'srt' | 'vtt' | 'ass';
let previewFormat: Format = 'lrc';
const expanded = new Set<number>();

// ---------- Small helpers ----------

let toastTimer = 0;
function toast(message: string) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 3200);
}

let saveTimer = 0;
function persist() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* private mode or full */ }
  }, 300);
}

function restore(): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<Saved> | null;
    if (!saved || (!saved.rawLyrics && !saved.entries?.length)) return false;
    Object.assign(state, saved);
    return true;
  } catch {
    return false;
  }
}

function lyricLists() { return splitLyrics(state.rawLyrics); }
function chosenLines(): string[] {
  const lists = lyricLists();
  return lists[state.kind] ?? lists.original ?? [];
}
/** Lines already timed, when they are the first lines of the chosen lyrics. */
function timedPrefix(): number | null {
  const lines = chosenLines();
  const timed = state.entries.filter((e) => e.text).map((e) => e.text);
  if (timed.length > lines.length || timed.some((t, i) => t !== lines[i])) return null;
  return timed.length;
}
const timedLines = () => state.entries.filter((e) => e.text);

/** Puts the chosen second-line lyrics under each timed line, matching them line by line. */
function applySubs(entries: Entry[]): Entry[] {
  if (state.subKind === 'none') return entries;
  const subs = lyricLists()[state.subKind];
  const lines = chosenLines();
  if (!subs) return entries;
  let k = 0;
  for (const entry of entries) {
    if (!entry.text) continue;
    if (entry.text !== lines[k]) break;
    const sub = subs[k++];
    if (sub && sub !== entry.text) entry.sub = sub;
    else delete entry.sub;
  }
  return entries;
}
const hasSubs = () => state.entries.some((e) => e.text && e.sub);

function download(text: string, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

// ---------- Steps ----------

function canOpen(target: Step): boolean {
  switch (target) {
    case 'song':
    case 'lyrics': return true;
    case 'sync': return !!player && (chosenLines().length > 0 || timedLines().length > 0);
    case 'edit':
    case 'save': return state.entries.length > 0;
  }
}

function updateNav() {
  for (const button of document.querySelectorAll<HTMLButtonElement>('.step')) {
    const target = button.dataset.step as Step;
    button.disabled = !canOpen(target) || (!!session && target !== 'sync');
    button.classList.toggle('active', target === step);
    button.setAttribute('aria-current', target === step ? 'step' : 'false');
    const index = STEPS.indexOf(target);
    const done = (index === 0 && !!player) || (index === 1 && chosenLines().length > 0) || (index === 2 && state.entries.length > 0);
    button.classList.toggle('done', done && target !== step);
  }
  $<HTMLButtonElement>('song-next').disabled = !player;
  $<HTMLButtonElement>('lyrics-next').disabled = !canOpen('sync');
  $<HTMLButtonElement>('lyrics-next').querySelector('.btn-label')!.textContent = player ? '다음: 싱크 맞추기' : '노래를 먼저 넣어 주세요';
}

function go(target: Step) {
  if (!canOpen(target)) {
    if (target === 'sync') toast(player ? '가사를 먼저 붙여넣어 주세요.' : '노래를 먼저 넣어 주세요.');
    else toast('먼저 싱크를 맞추거나 자막 파일을 열어 주세요.');
    return;
  }
  step = target;
  for (const s of STEPS) $(`step-${s}`).hidden = s !== target;
  if (target === 'lyrics') renderLyrics();
  if (target === 'sync') renderSync();
  if (target === 'edit') renderEdit();
  if (target === 'save') renderSave();
  updateNav();
  window.scrollTo({ top: 0 });
}

for (const button of document.querySelectorAll<HTMLButtonElement>('.step')) {
  button.addEventListener('click', () => go(button.dataset.step as Step));
}
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-go]')) {
  button.addEventListener('click', () => go(button.dataset.go as Step));
}

// ---------- 1. Song ----------

const playerEvents: PlayerEvents = {
  onChange: () => updatePlayButton(),
  onEnded: () => {
    if (session?.kind === 'line' && session.timer.done) stopSession('노래가 끝났어요.');
  },
  onError: (message) => toast(message),
};

function setPlayer(next: Player | null) {
  if (session) stopSession();
  player?.destroy();
  player = next;
  player?.setRate(Number($<HTMLSelectElement>('pb-rate').value));
  waveform.peaks = null;
  waveNote = next instanceof YouTubePlayer ? '유튜브 영상은 소리를 읽을 수 없어 파형이 없어요. 줄 표시는 끌어서 옮길 수 있어요.' : next ? '파형을 그리는 중이에요…' : '노래를 넣으면 파형이 보여요.';
  updateNav();
  updatePlayButton();
}

function showMedia(kind: 'empty' | 'file' | 'video') {
  $('media-empty').hidden = kind !== 'empty';
  $('media-file').hidden = kind !== 'file';
  $('media-video').hidden = kind !== 'video';
}

async function loadFile(file: File) {
  if (!file.type.startsWith('audio/') && !file.type.startsWith('video/') && !/\.(mp3|m4a|wav|flac|ogg|opus|aac|webm|mp4)$/i.test(file.name)) {
    toast('음악 파일을 넣어 주세요.');
    return;
  }
  const next = new FilePlayer(file, playerEvents);
  try {
    await next.ready();
  } catch (error) {
    next.destroy();
    toast((error as Error).message);
    return;
  }
  setPlayer(next);
  decodePeaks(file).then((peaks) => {
    if (player !== next) return;
    waveform.peaks = peaks;
    waveNote = '';
  }).catch(() => { if (player === next) waveNote = '이 파일은 파형을 그리지 못했어요. 줄 표시는 끌어서 옮길 수 있어요.'; });
  state.sourceName = next.title;
  state.youtubeId = null;
  $('media-file-name').textContent = file.name;
  showMedia('file');
  persist();
  toast(state.rawLyrics ? '노래를 넣었어요.' : '노래를 넣었어요. 이제 가사를 붙여넣어 주세요.');
  go(state.rawLyrics ? 'sync' : 'lyrics');
}

async function loadYouTube(id: string) {
  const button = $('youtube-form').querySelector('button')!;
  button.classList.add('loading');
  button.disabled = true;
  showMedia('video');
  const container = el('div', 'video-host');
  $('media-video').replaceChildren(container);
  const next = new YouTubePlayer(container, playerEvents);
  try {
    await next.load(id);
  } catch (error) {
    next.destroy();
    if ((error as Error).message !== 'disposed') toast((error as Error).message);
    showMedia(player instanceof FilePlayer ? 'file' : 'empty');
    return;
  } finally {
    button.classList.remove('loading');
    button.disabled = false;
  }
  setPlayer(next);
  state.youtubeId = id;
  state.sourceName = next.title || state.sourceName;
  persist();
  toast('영상을 열었어요.');
  go(state.rawLyrics ? 'sync' : 'lyrics');
}

const fileInput = $<HTMLInputElement>('file-input');
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) void loadFile(file);
  fileInput.value = '';
});
const drop = $('drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const file = e.dataTransfer?.files[0];
  if (file) void loadFile(file);
});

$('youtube-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const id = parseYouTubeId($<HTMLInputElement>('youtube-url').value);
  if (!id) { toast('유튜브 링크를 읽지 못했어요. 주소를 다시 확인해 주세요.'); return; }
  void loadYouTube(id);
});

// ---------- 2. Lyrics ----------

const lyricsText = $<HTMLTextAreaElement>('lyrics-text');
const EXAMPLE = [
  '夜明けの窓', '요아케노 마도', '새벽의 창', '',
  '小さな声で', '치이사나 코에데', '작은 목소리로', '',
  'あなたを呼ぶ', '아나타오 요부', '너를 부른다', '',
  '風が運ぶ', '카제가 하코부', '바람이 실어 가',
].join('\n');

function renderLyrics() {
  if (lyricsText.value !== state.rawLyrics) lyricsText.value = state.rawLyrics;
  const lists = lyricLists();
  const kinds = (['original', 'pronunciation', 'translation'] as LyricKind[]).filter((k) => lists[k]);
  if (!kinds.includes(state.kind)) state.kind = kinds.includes('translation') ? 'translation' : 'original';
  $('kind-field').hidden = kinds.length < 2;
  $('kind-options').replaceChildren(...kinds.map((kind) => {
    const button = el('button', 'seg', LYRIC_KIND_LABELS[kind]);
    button.type = 'button';
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(kind === state.kind));
    button.addEventListener('click', () => { state.kind = kind; persist(); renderLyrics(); updateNav(); });
    return button;
  }));
  const subKinds = kinds.filter((k) => k !== state.kind);
  if (state.subKind !== 'none' && !subKinds.includes(state.subKind)) state.subKind = 'none';
  $('sub-field').hidden = !subKinds.length;
  $('sub-options').replaceChildren(...(['none', ...subKinds] as (LyricKind | 'none')[]).map((kind) => {
    const button = el('button', 'seg', kind === 'none' ? '없음' : LYRIC_KIND_LABELS[kind]);
    button.type = 'button';
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(kind === state.subKind));
    button.addEventListener('click', () => {
      state.subKind = kind;
      if (kind === 'none') for (const entry of state.entries) delete entry.sub;
      else applySubs(state.entries);
      persist();
      renderLyrics();
    });
    return button;
  }));
  const lines = chosenLines();
  $('lyrics-count').textContent = lines.length ? `${lines.length}줄` : '';
  const preview = $('lyrics-preview');
  preview.replaceChildren(...lines.slice(0, 200).map((line) => el('li', '', line)));
  preview.hidden = !lines.length;
}

lyricsText.addEventListener('input', () => {
  state.rawLyrics = lyricsText.value;
  persist();
  renderLyrics();
  updateNav();
});
$('lyrics-example').addEventListener('click', () => {
  if (state.rawLyrics.trim() && !confirm('지금 가사를 예시 가사로 바꿀까요?')) return;
  state.rawLyrics = EXAMPLE;
  persist();
  renderLyrics();
  updateNav();
});

const importInput = $<HTMLInputElement>('import-input');
importInput.addEventListener('change', async () => {
  const file = importInput.files?.[0];
  importInput.value = '';
  if (!file) return;
  const parsed = parseSubtitleFile(decodeText(await file.arrayBuffer()));
  if (!parsed.entries.some((e) => e.text)) { toast('이 파일에서 시간이 적힌 가사를 찾지 못했어요.'); return; }
  if (state.entries.length && !confirm('지금 맞춘 시간을 지우고 이 파일을 열까요?')) return;
  state.entries = parsed.entries;
  state.rawLyrics = parsed.entries.filter((e) => e.text).map((e) => e.text).join('\n');
  state.kind = 'original';
  state.subKind = 'none';
  state.title = parsed.title ?? state.title;
  state.artist = parsed.artist ?? state.artist;
  state.sourceName = state.sourceName || file.name.replace(/\.[^.]+$/, '');
  expanded.clear();
  persist();
  toast(`${timedLines().length}줄의 자막을 열었어요.`);
  go('edit');
});

// ---------- 3. Sync ----------

function setSyncMode(mode: 'line' | 'word') {
  if (session) return;
  syncMode = mode;
  $('tab-line').setAttribute('aria-selected', String(mode === 'line'));
  $('tab-word').setAttribute('aria-selected', String(mode === 'word'));
  renderSync();
}
$('tab-line').addEventListener('click', () => setSyncMode('line'));
$('tab-word').addEventListener('click', () => setSyncMode('word'));

function renderSync() {
  $('line-mode').hidden = syncMode !== 'line';
  $('word-mode').hidden = syncMode !== 'word';
  document.body.classList.toggle('syncing', !!session);
  if (syncMode === 'line') renderLineSync();
  else renderWordSync();
}

function renderLineSync() {
  const live = session?.kind === 'line';
  $('line-idle').hidden = live;
  $('line-live').hidden = !live;
  const lines = chosenLines();
  const prefix = timedPrefix();
  const resume = $<HTMLButtonElement>('line-resume');
  resume.hidden = live || prefix === null || prefix === 0 || prefix >= lines.length;
  if (prefix) resume.querySelector('.btn-label')!.textContent = `${prefix + 1}번째 줄부터 이어서`;
  const warning = $('line-warning');
  warning.hidden = live || prefix !== null || !state.entries.length;
  warning.textContent = '가사가 바뀌어서 지금 맞춘 시간과 줄이 달라요. 새로 시작하면 이전 시간은 지워져요. 시간만 고치려면 4단계로 가세요.';
  if (!lines.length && timedLines().length) {
    warning.hidden = false;
    warning.textContent = '가사가 없어요. 2단계에서 가사를 붙여넣거나, 4단계에서 시간을 고쳐 주세요.';
  }
  $<HTMLButtonElement>('line-start').disabled = !lines.length;

  const timer = session?.kind === 'line' ? session.timer : null;
  const entries = timer ? timer.entries : prefix !== null ? state.entries : [];
  const times = entries.filter((e) => e.text).map((e) => e.time);
  const list = $('line-list');
  list.replaceChildren(...lines.map((line, i) => {
    const item = el('li', 'sync-item');
    const button = el('button', 'sync-row');
    button.type = 'button';
    button.dataset.index = String(i);
    button.append(el('span', 'sync-time', times[i] !== undefined ? formatTime(times[i]) : '—'), el('span', 'sync-text', line));
    if (times[i] !== undefined) item.classList.add('timed');
    if (timer && i === timer.done) item.classList.add('next');
    if (timer && i === timer.done - 1) item.classList.add('current');
    item.append(button);
    return item;
  }));
  if (timer) {
    $('line-count').textContent = `${timer.done} / ${lines.length}줄`;
    $('line-current').textContent = timer.current || '♪';
    $('line-next').textContent = timer.next || '모두 눌렀어요. 마지막 줄이 끝나면 G, 다 됐으면 마치기.';
    $<HTMLButtonElement>('line-tap').disabled = timer.finished;
    list.querySelector('.next, .current')?.scrollIntoView({ block: 'nearest' });
  }
}

function startLineSession(from: number | 'start' | 'resume') {
  if (!player) return;
  const lines = chosenLines();
  if (!lines.length) return;
  const prefix = timedPrefix();
  if (from === 'start' && state.entries.length && !confirm('처음부터 다시 맞출까요? 지금 맞춘 줄 시간은 지워져요.')) return;
  const timer = new LineTimer(lines, from === 'start' || prefix === null ? [] : state.entries);
  let seekTo = 0;
  if (from === 'resume') seekTo = timer.lastTime;
  else if (typeof from === 'number') seekTo = timer.restartFrom(from);
  session = { kind: 'line', timer };
  state.entries = applySubs(timer.entries);
  player.seek(seekTo);
  player.play();
  renderSync();
  updateNav();
  $('line-tap').focus();
}

$('line-start').addEventListener('click', () => startLineSession('start'));
$('line-resume').addEventListener('click', () => startLineSession('resume'));
$('line-list').addEventListener('click', (e) => {
  const row = (e.target as HTMLElement).closest<HTMLButtonElement>('.sync-row');
  if (!row) return;
  const index = Number(row.dataset.index);
  const timer = session?.kind === 'line' ? session.timer : null;
  if (timer) {
    if (index > timer.done) return;
    player?.seek(timer.restartFrom(index));
    state.entries = applySubs(timer.entries);
    renderSync();
    return;
  }
  const prefix = timedPrefix();
  if (!prefix) startLineSession('start');
  else if (index >= prefix) startLineSession('resume');
  else startLineSession(index);
});

function lineAction(action: 'tap' | 'gap' | 'undo') {
  if (session?.kind !== 'line' || !player) return;
  const timer = session.timer;
  if (action === 'tap') timer.tap(player.currentTime);
  if (action === 'gap') timer.gap(player.currentTime);
  if (action === 'undo') {
    const from = timer.undo();
    if (from !== null) player.seek(from);
  }
  state.entries = applySubs(timer.entries);
  persist();
  renderLineSync();
}
$('line-tap').addEventListener('click', () => lineAction('tap'));
$('line-gap').addEventListener('click', () => lineAction('gap'));
$('line-undo').addEventListener('click', () => lineAction('undo'));
$('line-stop').addEventListener('click', () => stopSession());

// Word mode

function renderWordSync() {
  const live = session?.kind === 'word';
  $('word-idle').hidden = live;
  $('word-live').hidden = !live;
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-unit]')) {
    button.setAttribute('aria-checked', String(button.dataset.unit === state.unit));
  }
  const select = $<HTMLSelectElement>('word-from');
  const before = select.value;
  const options = state.entries.map((entry, i) => [entry, i] as const).filter(([entry]) => entry.text);
  select.replaceChildren(...options.map(([entry, i]) => {
    const mark = hasWordTimes(entry) ? ' ✓' : '';
    return new Option(`${formatTime(entry.time)}  ${entry.text}${mark}`, String(i));
  }));
  if (options.some(([, i]) => String(i) === before)) select.value = before;
  else {
    const firstUndone = options.find(([entry]) => !hasWordTimes(entry));
    if (firstUndone) select.value = String(firstUndone[1]);
  }
  const warning = $('word-warning');
  warning.hidden = options.length > 0;
  warning.textContent = '먼저 줄 단위로 시간을 맞추거나 자막 파일을 열어 주세요.';
  $<HTMLButtonElement>('word-start').disabled = !options.length || !player;

  if (session?.kind !== 'word') return;
  const timer = session.timer;
  const index = timer.lineIndex;
  const entry = timer.entries[index];
  const slot = timer.nextSlot;
  const line = $('word-line');
  line.replaceChildren(...(entry?.words ?? []).map((word, w) => {
    const span = el('span', 'kw', word.text);
    if (!slot || slot.entry !== index || w < slot.word) span.classList.add('sung');
    if (slot && slot.entry === index && w === slot.word) span.classList.add('target');
    return span;
  }));
  const nextLine = timer.entries.slice(index + 1).find((e) => e.text);
  $('word-next').textContent = nextLine?.text ?? '마지막 줄이에요.';
  $('word-count').textContent = `${timer.pressed} / ${timer.total}${state.unit === 'word' ? '단어' : '글자'}`;
  $<HTMLButtonElement>('word-tap').disabled = timer.finished;
}

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-unit]')) {
  button.addEventListener('click', () => {
    state.unit = button.dataset.unit as WordUnit;
    persist();
    renderWordSync();
  });
}

$('word-start').addEventListener('click', () => {
  if (!player) return;
  const from = Number($<HTMLSelectElement>('word-from').value);
  const timer = new WordTimer(state.entries, from, state.unit);
  if (!timer.total) return;
  session = { kind: 'word', timer };
  player.seek(timer.startTime);
  player.play();
  renderSync();
  updateNav();
  $('word-tap').focus();
});

function wordAction(action: 'tap' | 'undo') {
  if (session?.kind !== 'word' || !player) return;
  const timer = session.timer;
  if (action === 'tap') {
    timer.tap(player.currentTime);
    if (timer.finished) { stopSession('마지막 단어까지 맞췄어요.'); return; }
  } else {
    const from = timer.undo();
    if (from !== null) player.seek(from);
  }
  renderWordSync();
}
$('word-tap').addEventListener('click', () => wordAction('tap'));
$('word-undo').addEventListener('click', () => wordAction('undo'));
$('word-stop').addEventListener('click', () => stopSession());

function stopSession(message?: string) {
  if (!session) return;
  player?.pause();
  if (session.kind === 'line') {
    const timer = session.timer;
    state.entries = applySubs(timer.entries);
    toast(message ? `${message} ${timer.done}줄을 맞췄어요.` : `${timer.done}줄을 맞췄어요. 4단계에서 다듬을 수 있어요.`);
  } else {
    state.entries = session.timer.stop();
    toast(message ? `${message} 저장 전에 4단계에서 확인해 보세요.` : '단어별 시간을 저장했어요.');
  }
  session = null;
  persist();
  renderSync();
  updateNav();
}

// ---------- 4. Edit ----------

const editList = $('edit-list');

function renderEdit() {
  const entries = state.entries;
  const showSubs = state.subKind !== 'none' || hasSubs();
  editList.replaceChildren(...entries.map((entry, i) => {
    const item = el('li', entry.text ? 'edit-item' : 'edit-item gap');
    item.dataset.index = String(i);
    if (i > 0 && entry.time < entries[i - 1].time) {
      item.classList.add('warn');
      item.title = '앞줄보다 시간이 빨라요';
    }
    const row = el('div', 'edit-row');
    const play = el('button', 'icon-btn small', '▶');
    play.type = 'button';
    play.dataset.act = 'play';
    play.setAttribute('aria-label', `${i + 1}번째 줄부터 듣기`);
    const time = el('input', 'input time');
    time.value = formatTime(entry.time);
    time.dataset.act = 'time';
    time.setAttribute('aria-label', `${i + 1}번째 줄 시간`);
    time.inputMode = 'decimal';
    const nudges = el('div', 'nudges');
    for (const [label, delta] of [['−', -0.1], ['+', 0.1]] as const) {
      const b = el('button', 'btn btn-dark btn-small', `${label}0.1`);
      b.type = 'button';
      b.dataset.act = 'nudge';
      b.dataset.delta = String(delta);
      b.setAttribute('aria-label', `0.1초 ${delta < 0 ? '앞당기기' : '늦추기'}`);
      nudges.append(b);
    }
    const now = el('button', 'btn btn-weak btn-small', '지금');
    now.type = 'button';
    now.dataset.act = 'now';
    now.title = '재생 중인 시간으로 바꾸기';
    nudges.append(now);
    let text: HTMLElement;
    if (entry.text) {
      const input = el('input', 'input text');
      input.value = entry.text;
      input.dataset.act = 'text';
      input.setAttribute('aria-label', `${i + 1}번째 줄 가사`);
      text = input;
    } else {
      text = el('span', 'gap-label', '간주 · 앞줄이 여기서 끝나요');
    }
    const more = el('div', 'row-actions');
    if (entry.words?.length) {
      const words = el('button', 'btn btn-ghost btn-small', hasWordTimes(entry) ? '단어 ✓' : '단어');
      words.type = 'button';
      words.dataset.act = 'words';
      words.setAttribute('aria-expanded', String(expanded.has(i)));
      more.append(words);
    }
    const menu = el('details', 'more');
    const summary = el('summary', 'icon-btn small', '⋯');
    summary.setAttribute('aria-label', `${i + 1}번째 줄 더보기`);
    const items = el('div', 'menu');
    for (const [act, label] of [['add-line', '아래에 줄 넣기'], ['add-gap', '아래에 간주 넣기'], ['delete', '이 줄 지우기']] as const) {
      const b = el('button', act === 'delete' ? 'menu-item danger' : 'menu-item', label);
      b.type = 'button';
      b.dataset.act = act;
      items.append(b);
    }
    menu.append(summary, items);
    more.append(menu);
    row.append(play, time, nudges, text, more);
    item.append(row);
    if (entry.text && showSubs) {
      const subRow = el('div', 'edit-sub');
      const input = el('input', 'input');
      input.value = entry.sub ?? '';
      input.placeholder = '아랫줄 (번역·발음, 비워 두면 한 줄)';
      input.dataset.act = 'sub';
      input.setAttribute('aria-label', `${i + 1}번째 줄 아랫줄`);
      subRow.append(el('span', 'edit-sub-label', '아랫줄'), input);
      item.append(subRow);
    }
    if (expanded.has(i) && entry.words?.length) {
      const words = el('div', 'word-times');
      entry.words.forEach((word, w) => {
        const chip = el('label', 'word-chip');
        chip.append(el('span', 'word-text', word.text.trim()));
        const input = el('input', 'input time small');
        input.value = word.time === null ? '' : formatTime(word.time);
        input.placeholder = '—';
        input.dataset.act = 'word-time';
        input.dataset.word = String(w);
        input.setAttribute('aria-label', `${word.text.trim()} 시간`);
        chip.append(input);
        words.append(chip);
      });
      item.append(words);
    }
    return item;
  }));
  lastActive = -2;
}

function changed() {
  persist();
  renderEdit();
  updateNav();
}

document.addEventListener('click', (e) => {
  for (const open of document.querySelectorAll<HTMLDetailsElement>('details.more[open]')) {
    if (!open.contains(e.target as Node)) open.open = false;
  }
});

editList.addEventListener('click', (e) => {
  const target = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  const item = target?.closest<HTMLElement>('.edit-item');
  if (!target || !item || target.tagName === 'INPUT') return;
  const i = Number(item.dataset.index);
  const entry = state.entries[i];
  switch (target.dataset.act) {
    case 'play':
      if (!player) { toast('노래를 먼저 넣어 주세요.'); return; }
      player.seek(Math.max(0, entry.time - 1));
      player.play();
      return;
    case 'nudge':
      shiftEntry(entry, Number(target.dataset.delta));
      break;
    case 'now':
      if (!player) { toast('노래를 먼저 넣어 주세요.'); return; }
      shiftEntry(entry, player.currentTime - entry.time);
      break;
    case 'words':
      if (expanded.has(i)) expanded.delete(i); else expanded.add(i);
      renderEdit();
      return;
    case 'add-gap':
    case 'add-line': {
      const next = state.entries[i + 1];
      const time = next ? (entry.time + next.time) / 2 : entry.time + 4;
      state.entries.splice(i + 1, 0, { time, text: target.dataset.act === 'add-gap' ? '' : '새 줄' });
      shiftExpanded(i + 1, 1);
      break;
    }
    case 'delete':
      state.entries.splice(i, 1);
      expanded.delete(i);
      shiftExpanded(i + 1, -1);
      break;
  }
  changed();
  // Keep keyboard users on the same row after the list is rebuilt.
  editList.querySelector<HTMLElement>(`[data-index="${Math.min(i, state.entries.length - 1)}"] [data-act="${target.dataset.act}"]`)?.focus();
});

function shiftExpanded(from: number, by: number) {
  const moved = [...expanded].map((i) => (i >= from ? i + by : i));
  expanded.clear();
  for (const i of moved) expanded.add(i);
}

editList.addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement;
  const item = input.closest<HTMLElement>('.edit-item');
  if (!item) return;
  const entry = state.entries[Number(item.dataset.index)];
  if (input.dataset.act === 'time') {
    const time = parseTime(input.value);
    if (time === null) { toast('시간은 00:12.34처럼 적어 주세요.'); input.value = formatTime(entry.time); return; }
    shiftEntry(entry, time - entry.time);
  } else if (input.dataset.act === 'text') {
    const text = input.value.trim();
    if (text === entry.text) return;
    entry.text = text;
    delete entry.words;
  } else if (input.dataset.act === 'sub') {
    const sub = input.value.trim();
    if (sub) entry.sub = sub;
    else delete entry.sub;
  } else if (input.dataset.act === 'word-time') {
    const word = entry.words?.[Number(input.dataset.word)];
    if (!word) return;
    if (!input.value.trim()) word.time = null;
    else {
      const time = parseTime(input.value);
      if (time === null) { toast('시간은 00:12.34처럼 적어 주세요.'); input.value = word.time === null ? '' : formatTime(word.time); return; }
      word.time = time;
      if (Number(input.dataset.word) === 0) entry.time = time;
    }
  }
  changed();
});

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-shift]')) {
  button.addEventListener('click', () => {
    for (const entry of state.entries) shiftEntry(entry, Number(button.dataset.shift));
    changed();
    toast(`모든 줄을 ${Math.abs(Number(button.dataset.shift))}초 ${Number(button.dataset.shift) < 0 ? '앞당겼어요' : '늦췄어요'}.`);
  });
}

let lastActive = -2;
function updateEditActive(time: number) {
  if (step !== 'edit') return;
  const index = activeIndex(state.entries, time);
  if (index === lastActive) return;
  editList.querySelector('.edit-item.active')?.classList.remove('active');
  const item = editList.querySelector<HTMLElement>(`[data-index="${index}"]`);
  item?.classList.add('active');
  lastActive = index;
  const editing = document.activeElement instanceof HTMLInputElement && editList.contains(document.activeElement);
  if (item && $<HTMLInputElement>('follow').checked && player && !player.paused && !editing) item.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

// Waveform

let waveNote = '노래를 넣으면 파형이 보여요.';
const waveform = new WaveformView($<HTMLCanvasElement>('wave'), {
  getTime: () => player?.currentTime ?? 0,
  isPlaying: () => !!player && !player.paused,
  getEntries: () => state.entries,
  seek: (time) => player?.seek(time),
  onMove: (index, word, time) => {
    const entry = state.entries[index];
    if (!entry) return;
    if (word === null) shiftEntry(entry, time - entry.time);
    else if (entry.words?.[word]) entry.words[word].time = time;
    const input = editList.querySelector<HTMLInputElement>(`[data-index="${index}"] .edit-row .time`);
    if (input && word === null) input.value = formatTime(entry.time);
  },
  onDrop: () => changed(),
});
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-zoom]')) {
  button.addEventListener('click', () => waveform.zoom(Number(button.dataset.zoom) as 1 | -1));
}

// ---------- 5. Save ----------

const saveName = $<HTMLInputElement>('save-name');
const saveTitle = $<HTMLInputElement>('save-title-input');
const saveArtist = $<HTMLInputElement>('save-artist');
const saveWords = $<HTMLInputElement>('save-words');

const saveSubs = $<HTMLInputElement>('save-subs');

function exportText(format: Format): string {
  const options: ExportOptions = {
    words: saveWords.checked && !saveWords.disabled,
    subs: saveSubs.checked && !saveSubs.disabled,
    title: state.title,
    artist: state.artist,
    duration: player?.duration ?? 0,
  };
  switch (format) {
    case 'lrc': return toLrc(state.entries, options);
    case 'srt': return toSrt(state.entries, options);
    case 'vtt': return toVtt(state.entries, options);
    case 'ass': return toAss(state.entries, options);
  }
}

function renderSave() {
  if (!saveName.value) saveName.value = safeFileName(state.sourceName || state.title || '가사');
  saveTitle.value = state.title;
  saveArtist.value = state.artist;
  const karaoke = state.entries.filter(hasWordTimes).length;
  saveWords.disabled = !karaoke;
  $('save-words-label').textContent = karaoke
    ? `단어별 시간 넣기 (.lrc · .vtt · .ass 가라오케, ${karaoke}줄)`
    : '단어별 시간 넣기 (단어별 싱크를 맞춘 줄이 없어요)';
  const subs = state.entries.filter((e) => e.text && e.sub).length;
  saveSubs.disabled = !subs;
  $('save-subs-label').textContent = subs
    ? `아랫줄 넣기 (두 줄 자막, ${subs}줄)`
    : '아랫줄 넣기 (2단계에서 아랫줄 가사를 고르면 쓸 수 있어요)';
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-format]')) {
    button.setAttribute('aria-selected', String(button.dataset.format === previewFormat));
  }
  $('save-preview').textContent = exportText(previewFormat);
}

saveTitle.addEventListener('input', () => { state.title = saveTitle.value; persist(); renderSave(); });
saveArtist.addEventListener('input', () => { state.artist = saveArtist.value; persist(); renderSave(); });
saveWords.addEventListener('change', renderSave);
saveSubs.addEventListener('change', renderSave);
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-format]')) {
  button.addEventListener('click', () => { previewFormat = button.dataset.format as Format; renderSave(); });
}
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-save]')) {
  button.addEventListener('click', () => {
    const format = button.dataset.save as Format;
    download(exportText(format), `${safeFileName(saveName.value)}.${format}`);
    toast(`.${format} 파일을 저장했어요.`);
  });
}

// ---------- Player bar ----------

const playButton = $<HTMLButtonElement>('pb-play');
const seek = $<HTMLInputElement>('pb-seek');
let seeking = false;

function updatePlayButton() {
  const playing = !!player && !player.paused;
  playButton.textContent = playing ? '❚❚' : '▶';
  playButton.setAttribute('aria-label', playing ? '멈춤' : '재생');
  for (const id of ['pb-play', 'pb-back', 'pb-fwd']) $<HTMLButtonElement>(id).disabled = !player;
  seek.disabled = !player;
}

function togglePlay() {
  if (!player) return;
  if (player.paused) player.play(); else player.pause();
}
function skip(by: number) { if (player) player.seek(Math.max(0, player.currentTime + by)); }

playButton.addEventListener('click', togglePlay);
$('pb-back').addEventListener('click', () => skip(-3));
$('pb-fwd').addEventListener('click', () => skip(3));
seek.addEventListener('input', () => { seeking = true; $('pb-time').textContent = formatTime(Number(seek.value)); });
seek.addEventListener('change', () => { player?.seek(Number(seek.value)); seeking = false; });
$<HTMLSelectElement>('pb-rate').addEventListener('change', (e) => player?.setRate(Number((e.target as HTMLSelectElement).value)));

// ---------- Live preview ----------

const pvCurrent = $('pv-current');
const pvNext = $('pv-next');
const pvSub = $('pv-sub');
let previewKey = '';

function updatePreview(time: number) {
  const entries = sortedEntries(state.entries);
  const index = activeIndex(entries, time);
  const entry = entries[index];
  const showing = entry && entry.text && time < lineEnd(entries, index, player?.duration ?? 0) ? entry : null;
  const next = entries.slice(index + 1).find((e) => e.text);
  const key = `${index}|${showing?.text}|${showing?.sub}|${showing?.words?.map((w) => w.time).join(',')}|${next?.text}`;
  if (key !== previewKey) {
    previewKey = key;
    if (!showing) pvCurrent.replaceChildren(el('span', 'pv-rest', entries.length ? '♪' : '맞춘 가사가 여기 보여요'));
    else if (hasWordTimes(showing)) pvCurrent.replaceChildren(...showing.words!.map((w) => el('span', 'kw', w.text)));
    else pvCurrent.replaceChildren(el('span', 'kw whole', showing.text));
    pvNext.textContent = next?.text ?? '';
    pvSub.textContent = showing?.sub ?? '';
  }
  if (showing && hasWordTimes(showing)) {
    const words = showing.words!;
    const end = lineEnd(entries, index, player?.duration ?? 0);
    pvCurrent.querySelectorAll<HTMLElement>('.kw').forEach((span, w) => {
      const start = words[w].time!;
      const stop = Math.max(start + 0.05, w + 1 < words.length ? words[w + 1].time! : Math.min(end, start + 1));
      span.style.setProperty('--fill', String(Math.min(1, Math.max(0, (time - start) / (stop - start)))));
    });
  }
}

// ---------- Keyboard ----------

const typingIn = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) &&
  !(target instanceof HTMLInputElement && ['range', 'checkbox', 'radio', 'button'].includes(target.type));

// While timing, these keys belong to the session wherever the focus is.
for (const type of ['keydown', 'keyup'] as const) {
  window.addEventListener(type, (e) => {
    if (!session || e.metaKey || e.ctrlKey || e.altKey) return;
    const keys = session.kind === 'line' ? ['Space', 'KeyG', 'KeyZ', 'Escape'] : ['Space', 'KeyZ', 'Escape'];
    if (!keys.includes(e.code)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (type === 'keyup' || e.repeat) return;
    if (e.code === 'Escape') stopSession();
    else if (session.kind === 'line') lineAction(e.code === 'Space' ? 'tap' : e.code === 'KeyG' ? 'gap' : 'undo');
    else wordAction(e.code === 'Space' ? 'tap' : 'undo');
  }, true);
}

window.addEventListener('keydown', (e) => {
  if (session || e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
  if (e.code === 'KeyK' || (e.code === 'Space' && (e.target === document.body || e.target === document.documentElement))) {
    e.preventDefault();
    togglePlay();
  } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
    if (e.target instanceof HTMLInputElement && e.target.type === 'range') return;
    e.preventDefault();
    skip(e.code === 'ArrowLeft' ? -3 : 3);
  }
});

// Clicking the video moves the keyboard into it, where the page cannot hear Space.
window.addEventListener('blur', () => {
  if (session) window.setTimeout(() => { if (document.activeElement instanceof HTMLIFrameElement) toast('키보드가 영상 안에 있어요. 페이지 빈 곳을 한 번 눌러 주세요.'); }, 0);
});

// ---------- Loop ----------

let lastShownTime = -1;
function frame() {
  const time = player?.currentTime ?? 0;
  const duration = player?.duration ?? 0;
  if (!seeking) {
    seek.max = String(duration || 0);
    seek.value = String(time);
    if (Math.abs(time - lastShownTime) >= 0.01) $('pb-time').textContent = formatTime(time);
  }
  $('pb-duration').textContent = duration ? formatTime(duration).slice(0, 5) : '00:00';
  lastShownTime = time;
  if (session && player) {
    if (session.timer.rewindTo(time)) {
      if (session.kind === 'line') state.entries = applySubs(session.timer.entries);
      renderSync();
    }
  }
  updatePreview(time);
  updateEditActive(time);
  if (step === 'edit') {
    waveform.draw();
    const empty = $('wave-empty');
    if (empty.textContent !== waveNote) empty.textContent = waveNote;
    empty.hidden = !waveNote;
  }
  requestAnimationFrame(frame);
}

// ---------- Start ----------

$('reset').addEventListener('click', () => {
  if ((state.rawLyrics || state.entries.length) && !confirm('가사와 맞춘 시간을 모두 지우고 새로 시작할까요? 저장하지 않은 작업은 사라져요.')) return;
  localStorage.removeItem(STORAGE_KEY);
  location.reload();
});

if (restore()) {
  const from = state.youtubeId ? ' 유튜브 영상은 다시 열어 주세요.' : state.sourceName ? ' 노래 파일은 다시 넣어 주세요.' : '';
  toast(`지난 작업을 불러왔어요.${from}`);
  if (state.youtubeId) $<HTMLInputElement>('youtube-url').value = `https://www.youtube.com/watch?v=${state.youtubeId}`;
}
showMedia('empty');
renderLyrics();
go('song');
updatePlayButton();
requestAnimationFrame(frame);
