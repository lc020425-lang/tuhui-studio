import { outboundFetch } from './aiProviders/proxyFetch';

export interface CompanionWeather {
  place: string;
  observedAt: string;
  temperatureC: number;
  apparentTemperatureC: number;
  humidityPercent: number;
  windKph: number;
  condition: string;
  today: { highC: number; lowC: number; precipitationChance: number; condition: string };
}

type WeatherFetch = (input: string, init?: RequestInit) => Promise<Response>;

const WEATHER_REQUEST = /天气|气温|温度|下雨|降雨|降水|刮风|风力|湿度|冷不冷|热不热/;
const PLACE_SUFFIX = '(?:特别行政区|自治区|自治州|地区|盟|市|县|区|旗)?';
const CONDITIONS: Record<number, string> = {
  0: '晴', 1: '大部晴朗', 2: '多云', 3: '阴',
  45: '雾', 48: '雾凇',
  51: '小毛毛雨', 53: '毛毛雨', 55: '大毛毛雨',
  61: '小雨', 63: '中雨', 65: '大雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
  80: '小阵雨', 81: '中阵雨', 82: '强阵雨',
  85: '小阵雪', 86: '大阵雪',
  95: '雷暴', 96: '雷暴伴小冰雹', 99: '雷暴伴大冰雹',
};

export function companionWeatherQuery(content: string): string {
  const text = content.replace(/\s+/g, ' ').trim();
  if (!WEATHER_REQUEST.test(text)) return '';
  const explicit = text.match(new RegExp(`([\\u4e00-\\u9fa5]{2,12}?)${PLACE_SUFFIX}(?:的)?(?:现在|今天|今日|明天)?(?:天气|气温|温度)`));
  if (explicit?.[1]) return explicit[1].replace(/(现在|今天|今日|明天|这里|那边|当地)$/u, '');
  const loose = text.match(/([\u4e00-\u9fa5]{2,8})(?:怎么样|怎样|如何)/);
  return loose && !/天气|气温|温度/.test(loose[1]) ? loose[1] : '';
}

function numberField(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('invalid weather field: ' + name);
  return value;
}

function conditionOf(code: unknown): string {
  return CONDITIONS[Number(code)] || '未知天气';
}

export async function fetchCompanionWeather(place: string, fetcher: WeatherFetch = (input, init) => outboundFetch(input, init), signal?: AbortSignal, fixed?: { latitude: number; longitude: number }): Promise<CompanionWeather> {
  const query = place.trim();
  if (!/^[\u4e00-\u9fa5]{2,12}$/.test(query)) throw new Error('invalid weather place');
  let hit: { name: string; latitude: number; longitude: number; country?: string; admin1?: string };
  if (fixed) hit = { name: query, latitude: fixed.latitude, longitude: fixed.longitude, admin1: '重庆', country: '中国' };
  else {
    const geoUrl = 'https://geocoding-api.open-meteo.com/v1/search?count=1&language=zh&format=json&name=' + encodeURIComponent(query);
    const geoResponse = await fetcher(geoUrl, { signal, headers: { accept: 'application/json' } });
    if (!geoResponse.ok) throw new Error('weather geocoding failed');
    const geo = await geoResponse.json() as { results?: Array<{ name?: string; latitude?: number; longitude?: number; country?: string; admin1?: string }> };
    const found = geo.results?.[0];
    if (!found || typeof found.latitude !== 'number' || typeof found.longitude !== 'number' || !found.name) throw new Error('weather place not found');
    hit = { name: found.name, latitude: found.latitude, longitude: found.longitude, country: found.country, admin1: found.admin1 };
  }
  const forecastUrl = new URL('https://api.open-meteo.com/v1/forecast');
  forecastUrl.searchParams.set('latitude', String(hit.latitude));
  forecastUrl.searchParams.set('longitude', String(hit.longitude));
  forecastUrl.searchParams.set('current', 'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m');
  forecastUrl.searchParams.set('daily', 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max');
  forecastUrl.searchParams.set('timezone', 'auto');
  forecastUrl.searchParams.set('forecast_days', '1');
  const response = await fetcher(forecastUrl.toString(), { signal, headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error('weather forecast failed');
  const body = await response.json() as {
    current?: Record<string, unknown>;
    daily?: Record<string, unknown[]>;
  };
  const current = body.current || {};
  const daily = body.daily || {};
  return {
    place: [hit.admin1, hit.name, hit.country].filter(Boolean).join(' · '),
    observedAt: String(current.time || ''),
    temperatureC: numberField(current.temperature_2m, 'temperature'),
    apparentTemperatureC: numberField(current.apparent_temperature, 'apparent'),
    humidityPercent: numberField(current.relative_humidity_2m, 'humidity'),
    windKph: numberField(current.wind_speed_10m, 'wind'),
    condition: conditionOf(current.weather_code),
    today: {
      highC: numberField(daily.temperature_2m_max?.[0], 'high'),
      lowC: numberField(daily.temperature_2m_min?.[0], 'low'),
      precipitationChance: numberField(daily.precipitation_probability_max?.[0], 'precipitation'),
      condition: conditionOf(daily.weather_code?.[0]),
    },
  };
}

export function formatCompanionWeather(weather: CompanionWeather): string {
  return [
    '以下是 Open-Meteo 实时天气，只能引用这些字段，不要补充未返回的预警或空气质量：',
    `地点：${weather.place}`,
    `观测时间：${weather.observedAt || '未知'}`,
    `当前：${weather.condition}，${weather.temperatureC}°C，体感 ${weather.apparentTemperatureC}°C`,
    `湿度：${weather.humidityPercent}% ，风速：${weather.windKph} km/h`,
    `今日：${weather.today.condition}，${weather.today.lowC}–${weather.today.highC}°C，降水概率 ${weather.today.precipitationChance}%`,
  ].join('\n');
}
