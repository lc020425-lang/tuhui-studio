import { describe, expect, it, vi } from 'vitest';
import { buildCareNudges, getCompanionCareBrief, parseLiangjiangNotes, resetCompanionCareCache } from '../src/services/companionCare';

const weather = {
  place: '重庆 · 两江新区 · 中国', observedAt: '2026-10-27T21:00', temperatureC: 18, apparentTemperatureC: 17,
  humidityPercent: 70, windKph: 8, condition: '小雨', today: { highC: 20, lowC: 15, precipitationChance: 80, condition: '小雨' },
};

describe('companion care', () => {
  it('keeps only short public Liangjiang titles', () => {
    const html = '<a href="/news/1">两江新区人民医院跨百里送医</a><a href="https://evil.test/x">不该出现的外部标题</a><a href="/more">更多</a>';
    expect(parseLiangjiangNotes(html)).toEqual([{ title: '两江新区人民医院跨百里送医', url: 'https://www.liangjiang.gov.cn/news/1' }]);
  });

  it('turns rain and a local note into two-choice nudges', () => {
    const nudges = buildCareNudges(weather, [{ title: '两江新区城市形象宣传语进入评审', url: 'https://www.liangjiang.gov.cn/news/2' }]);
    expect(nudges[0].kind).toBe('weather');
    expect(nudges[0].text).toContain('带伞');
    expect(nudges[0].choices).toHaveLength(2);
    expect(nudges[1].text).toContain('宣传语');
  });

  it('uses the fixed Liangjiang forecast and caches the brief', async () => {
    resetCompanionCareCache();
    const fetcher = vi.fn(async (input: string) => {
      if (String(input).includes('open-meteo.com')) return new Response(JSON.stringify({ current: { time: '2026-10-27T21:00', temperature_2m: 18, apparent_temperature: 17, relative_humidity_2m: 70, weather_code: 61, wind_speed_10m: 8 }, daily: { weather_code: [61], temperature_2m_max: [20], temperature_2m_min: [15], precipitation_probability_max: [80] } }));
      return new Response('<a href="/a">两江新区启动首批托育巡园</a>');
    });
    const first = await getCompanionCareBrief(fetcher);
    const second = await getCompanionCareBrief(fetcher);
    expect(String(fetcher.mock.calls[0][0])).toContain('latitude=29.6426');
    expect(first.nudges[0].text).toContain('18°C');
    expect(second).toBe(first);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
