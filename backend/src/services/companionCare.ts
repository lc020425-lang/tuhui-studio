import { outboundFetch } from './aiProviders/proxyFetch';
import { fetchCompanionWeather, type CompanionWeather } from './companionWeather';

export interface CompanionCareChoice { label: string; choice: string; prompt?: string }
export interface CompanionCareNudge {
  id: string;
  kind: 'weather' | 'note' | 'thought';
  text: string;
  choices: CompanionCareChoice[];
  source?: { title: string; url: string };
}
export interface CompanionCareBrief {
  place: '重庆两江新区';
  weather: CompanionWeather | null;
  notes: Array<{ title: string; url: string }>;
  nudges: CompanionCareNudge[];
  fetchedAt: string;
}

type CareFetch = (input: string, init?: RequestInit) => Promise<Response>;

const LIANGJIANG = { latitude: 29.6426, longitude: 106.567 };
const NEWS_PAGE = 'https://www.liangjiang.gov.cn/mixmedia/640051d712344756cbb2c140';
const CACHE_MS = 20 * 60 * 1000;
const CARE_FETCH_TIMEOUT_MS = 10_000;
let cache: { at: number; brief: CompanionCareBrief } | null = null;
let inFlight: Promise<CompanionCareBrief> | null = null;

function cleanTitle(value: string) {
  return value.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
}

export function parseLiangjiangNotes(html: string) {
  const notes: Array<{ title: string; url: string }> = [];
  const pattern = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{6,180}?)<\/a>/gi;
  for (const match of html.matchAll(pattern)) {
    const title = cleanTitle(match[2]).replace(/\d{4}-\d{2}-\d{2}$/, '').trim();
    if (title.length < 8 || title.length > 42 || /更多|首页|登录|搜索|导航/.test(title)) continue;
    let url: URL;
    try { url = new URL(match[1], NEWS_PAGE); } catch { continue; }
    if (
      url.protocol !== 'https:'
      || !(url.hostname === 'liangjiang.gov.cn' || url.hostname.endsWith('.liangjiang.gov.cn'))
    ) continue;
    if (notes.some(item => item.title === title)) continue;
    notes.push({ title, url: url.href });
    if (notes.length === 3) break;
  }
  return notes;
}

function weatherCare(weather: CompanionWeather): string {
  const rain = weather.today.precipitationChance >= 50 || /雨|雪/.test(weather.condition);
  const cold = weather.temperatureC <= 12;
  const hot = weather.temperatureC >= 30;
  if (rain) return `两江这边${weather.condition}，${weather.temperatureC}°C，出门记得带伞。`;
  if (cold) return `两江现在${weather.temperatureC}°C，有点凉，加件外套再忙吧。`;
  if (hot) return `两江现在${weather.temperatureC}°C，有点热，记得多喝水。`;
  return `两江现在${weather.condition}，${weather.temperatureC}°C，挺适合安心做图。`;
}

export function buildCareNudges(weather: CompanionWeather | null, notes: Array<{ title: string; url: string }>): CompanionCareNudge[] {
  const nudges: CompanionCareNudge[] = [];
  if (weather) {
    nudges.push({
      id: 'liangjiang-weather',
      kind: 'weather',
      text: weatherCare(weather),
      choices: [
        { label: '聊聊天气', choice: 'care-weather', prompt: '请根据刚才的重庆两江新区天气，用关心的口吻给我一句出门和休息建议，不要编造未返回的数据。' },
        { label: '我知道啦', choice: 'later' },
      ],
    });
  }
  for (const [index, note] of notes.slice(0, 2).entries()) {
    nudges.push({
      id: 'liangjiang-note-' + index,
      kind: 'note',
      text: '两江有条新鲜事：' + note.title,
      source: note,
      choices: [
        { label: '聊聊这个', choice: 'care-note', prompt: '请根据这条两江新区公开资讯，用轻松的口吻陪我聊两句，不要编造正文没有的事实：' + note.title },
        { label: '换一句', choice: 'later' },
      ],
    });
  }
  if (!nudges.length) {
    nudges.push({
      id: 'care-fallback',
      kind: 'thought',
      text: '忙了这么久，两江的风也该让你歇一会儿。',
      choices: [{ label: '陪我歇会儿', choice: 'rest' }, { label: '先不用', choice: 'later' }],
    });
  }
  return nudges;
}

async function loadBrief(fetcher: CareFetch): Promise<CompanionCareBrief> {
  const timeoutSignal = AbortSignal.timeout(CARE_FETCH_TIMEOUT_MS);
  const weather = await fetchCompanionWeather('两江新区', fetcher, timeoutSignal, LIANGJIANG).catch(() => null);
  const page = await fetcher(NEWS_PAGE, { signal: timeoutSignal, headers: { accept: 'text/html' } }).catch(() => null);
  const html = page?.ok ? await page.text().catch(() => '') : '';
  const notes = parseLiangjiangNotes(html);
  return { place: '重庆两江新区', weather, notes, nudges: buildCareNudges(weather, notes), fetchedAt: new Date().toISOString() };
}

function awaitWithCallerSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      error => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

export async function getCompanionCareBrief(fetcher: CareFetch = (input, init) => outboundFetch(input, init), signal?: AbortSignal, now = Date.now()): Promise<CompanionCareBrief> {
  if (cache && now - cache.at < CACHE_MS) return cache.brief;
  if (!inFlight) {
    // Do not bind the shared in-flight request to the first caller's AbortSignal so one disconnect
    // cannot cancel concurrent callers waiting on the same brief.
    inFlight = loadBrief(fetcher)
      .then(brief => {
        if (brief.weather || brief.notes.length) cache = { at: now, brief };
        return brief;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return awaitWithCallerSignal(inFlight, signal);
}

export function resetCompanionCareCache() {
  cache = null;
  inFlight = null;
}
