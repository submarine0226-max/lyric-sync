/** What the timing screens need from a song, whether it is a file or a YouTube video. */
export interface Player {
  readonly currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly title: string;
  play(): void;
  pause(): void;
  seek(time: number): void;
  setRate(rate: number): void;
  destroy(): void;
}

export interface PlayerEvents {
  onChange(): void;
  onEnded(): void;
  onError(message: string): void;
}

export class FilePlayer implements Player {
  private readonly audio = new Audio();
  private readonly url: string;
  readonly title: string;

  constructor(file: File, events: PlayerEvents) {
    this.url = URL.createObjectURL(file);
    this.title = file.name.replace(/\.[^.]+$/, '');
    this.audio.preload = 'auto';
    this.audio.src = this.url;
    for (const type of ['play', 'pause', 'loadedmetadata', 'durationchange', 'ratechange']) {
      this.audio.addEventListener(type, () => events.onChange());
    }
    this.audio.addEventListener('ended', () => { events.onChange(); events.onEnded(); });
    this.audio.addEventListener('error', () => events.onError('이 파일은 재생할 수 없어요. mp3, m4a, wav 같은 음악 파일을 넣어 주세요.'));
  }

  /** Resolves when the browser can read the file, so a broken file is reported right away. */
  ready(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.audio.readyState >= 1) { resolve(); return; }
      this.audio.addEventListener('loadedmetadata', () => resolve(), { once: true });
      this.audio.addEventListener('error', () => reject(new Error('이 파일은 재생할 수 없어요. mp3, m4a, wav 같은 음악 파일을 넣어 주세요.')), { once: true });
    });
  }

  get currentTime() { return this.audio.currentTime; }
  get duration() { return Number.isFinite(this.audio.duration) ? this.audio.duration : 0; }
  get paused() { return this.audio.paused; }
  play() { void this.audio.play().catch(() => {}); }
  pause() { this.audio.pause(); }
  seek(time: number) { if (Number.isFinite(time)) this.audio.currentTime = Math.max(0, Math.min(time, this.duration || time)); }
  setRate(rate: number) { this.audio.playbackRate = rate; }
  destroy() {
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    URL.revokeObjectURL(this.url);
  }
}

/** Accepts watch, youtu.be, shorts, embed and music.youtube.com links, or a bare video id. */
export function parseYouTubeId(input: string): string | null {
  const text = input.trim();
  if (/^[\w-]{11}$/.test(text)) return text;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^(?:www|m|music)\./, '');
  let id: string | null = null;
  if (host === 'youtu.be') id = url.pathname.split('/')[1] ?? null;
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = url.searchParams.get('v') ?? url.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]{11})/)?.[1] ?? null;
  }
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

export function youtubeErrorMessage(code: number): string {
  switch (code) {
    case 2: return '영상 주소를 읽지 못했어요. 링크를 다시 확인해 주세요.';
    case 5: return '이 영상은 재생할 수 없어요. 다른 영상으로 시도해 주세요.';
    case 100: return '영상을 찾지 못했어요. 링크를 다시 확인해 주세요.';
    case 101:
    case 150: return '이 영상은 다른 사이트에서 재생할 수 없게 막혀 있어요. 다른 영상이나 음악 파일로 해 주세요.';
    case 153: return '플레이어가 사이트 정보를 확인하지 못했어요. https:// 또는 localhost에서 열어 주세요.';
    default: return '유튜브 영상을 재생하지 못했어요. 다른 영상으로 시도해 주세요.';
  }
}

const LOAD_MESSAGE = '유튜브 플레이어를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.';

interface PlayerApi {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlaybackRate(): number;
  setPlaybackRate(rate: number): void;
  getVideoData?(): { title?: string };
  getIframe(): HTMLIFrameElement;
  destroy(): void;
}
interface PlayerEvent { target: PlayerApi; data: number }
interface YouTubeApi {
  Player: new (element: HTMLElement, options: {
    width: string; height: string; videoId: string; host?: string;
    playerVars: Record<string, string | number>;
    events: {
      onReady(event: PlayerEvent): void;
      onStateChange(event: PlayerEvent): void;
      onError(event: PlayerEvent): void;
    };
  }) => PlayerApi;
}
declare global {
  interface Window {
    YT?: YouTubeApi;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiPromise: Promise<YouTubeApi> | null = null;

function loadApi(): Promise<YouTubeApi> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise<YouTubeApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    const fail = () => {
      window.clearTimeout(timer);
      script.remove();
      apiPromise = null;
      reject(new Error(LOAD_MESSAGE));
    };
    const timer = window.setTimeout(fail, 15000);
    script.onerror = fail;
    window.onYouTubeIframeAPIReady = () => {
      window.clearTimeout(timer);
      if (window.YT?.Player) resolve(window.YT);
      else fail();
    };
    document.head.append(script);
  });
  return apiPromise;
}

const PLAYING = 1;
const BUFFERING = 3;
const ENDED = 0;

export class YouTubePlayer implements Player {
  private api: PlayerApi | null = null;
  private readonly host = document.createElement('div');
  private ready = false;
  private disposed = false;
  private state = -1;
  private rate = 1;
  /** The API reports time in coarse steps, so between reports the time is moved on by the clock. */
  private reported = 0;
  private reportedAt = 0;

  constructor(container: HTMLElement, private readonly events: PlayerEvents) {
    container.replaceChildren(this.host);
  }

  async load(videoId: string) {
    const yt = await loadApi();
    if (this.disposed) throw new Error('disposed');
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error(LOAD_MESSAGE)), 15000);
      this.api = new yt.Player(this.host, {
        width: '100%', height: '100%', videoId,
        host: 'https://www.youtube-nocookie.com',
        playerVars: { autoplay: 0, controls: 1, playsinline: 1, rel: 0, origin: location.origin },
        events: {
          onReady: (event) => {
            window.clearTimeout(timer);
            if (this.disposed) { event.target.destroy(); return; }
            this.ready = true;
            const iframe = event.target.getIframe();
            iframe.title = '유튜브 영상';
            iframe.setAttribute('allow', 'autoplay; encrypted-media; fullscreen; picture-in-picture');
            resolve();
            this.events.onChange();
          },
          onStateChange: (event) => {
            if (this.disposed) return;
            this.state = event.data;
            this.sync();
            this.events.onChange();
            if (event.data === ENDED) this.events.onEnded();
          },
          onError: (event) => {
            if (this.disposed) return;
            const message = youtubeErrorMessage(event.data);
            if (!this.ready) { window.clearTimeout(timer); reject(new Error(message)); }
            else this.events.onError(message);
          },
        },
      });
    });
  }

  private sync() {
    this.reported = this.api?.getCurrentTime() ?? 0;
    this.reportedAt = performance.now();
  }

  get title() {
    try { return this.api?.getVideoData?.().title ?? ''; } catch { return ''; }
  }
  get paused() { return this.state !== PLAYING && this.state !== BUFFERING; }
  get currentTime() {
    if (!this.ready || this.disposed || !this.api) return 0;
    const now = performance.now();
    const actual = this.api.getCurrentTime();
    if (actual !== this.reported) { this.reported = actual; this.reportedAt = now; return actual; }
    if (this.state !== PLAYING) return actual;
    // Never run more than half a second past the last report.
    return actual + Math.min(0.5, ((now - this.reportedAt) / 1000) * this.rate);
  }
  get duration() { return this.ready && !this.disposed ? this.api?.getDuration() ?? 0 : 0; }
  play() { if (this.ready && !this.disposed) this.api?.playVideo(); }
  pause() { if (this.ready && !this.disposed) this.api?.pauseVideo(); }
  seek(time: number) {
    if (!this.ready || this.disposed || !Number.isFinite(time)) return;
    this.api?.seekTo(Math.max(0, time), true);
    this.sync();
    this.reported = Math.max(0, time);
  }
  setRate(rate: number) {
    this.rate = rate;
    if (this.ready && !this.disposed) this.api?.setPlaybackRate(rate);
  }
  destroy() {
    if (this.disposed) return;
    this.disposed = true;
    this.api?.destroy();
    this.api = null;
    this.host.remove();
  }
}
