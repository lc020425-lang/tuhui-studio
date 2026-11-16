import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ config: vi.fn(), resolve: vi.fn(), stream: vi.fn(), research: vi.fn(), fetch: vi.fn() }));
vi.mock('../src/services/languageModelConfig', () => ({ loadLanguageModelConfig: mocks.config, resolveLanguageModel: mocks.resolve, languageModelLabel: () => '推荐模型' }));
vi.mock('../src/services/agent/provider-stream', () => ({ streamLanguageChat: mocks.stream }));
vi.mock('../src/services/agent/web-research', () => ({ researchWebForAgent: mocks.research }));
vi.mock('../src/services/aiProviders/proxyFetch', () => ({ outboundFetch: mocks.fetch }));

import { answerCompanion } from '../src/services/companionChat';
import { companionWeatherQuery } from '../src/services/companionWeather';

const json = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;

describe('companion weather', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.config.mockResolvedValue({ model: 'recommended', bindings: {} });
    mocks.resolve.mockReturnValue({ selection: 'recommended', provider: 'lang', model: 'chat', apiProtocol: 'openai-messages', multimodal: false });
  });

  it('extracts a city only from weather questions', () => {
    expect(companionWeatherQuery('北京今天天气怎么样')).toBe('北京');
    expect(companionWeatherQuery('杭州的气温')).toBe('杭州');
    expect(companionWeatherQuery('图片太大怎么办')).toBe('');
  });

  it('adds Open-Meteo facts before answering a weather question', async () => {
    mocks.fetch
      .mockResolvedValueOnce(json({ results: [{ name: '北京', latitude: 39.9, longitude: 116.4, country: '中国', admin1: '北京市' }] }))
      .mockResolvedValueOnce(json({
        current: { time: '2026-10-27T18:00', temperature_2m: 16.2, apparent_temperature: 15, relative_humidity_2m: 48, weather_code: 1, wind_speed_10m: 12 },
        daily: { weather_code: [2], temperature_2m_max: [18], temperature_2m_min: [8], precipitation_probability_max: [10] },
      }));
    mocks.stream.mockImplementationOnce(async (input: { webSearch: string; onDelta: (text: string) => void }) => {
      expect(input.webSearch).toBe('off');
      expect(mocks.fetch).not.toHaveBeenCalled();
      const content = '<<<WEB_SEARCH {"query":"北京今天天气"} >>>';
      input.onDelta(content);
      return { ok: true, content };
    }).mockImplementationOnce(async (input: { messages: Array<{ content: string }> ; onDelta: (text: string) => void }) => {
      expect(input.messages.at(-1)?.content).toContain('Open-Meteo');
      expect(input.messages.at(-1)?.content).toContain('16.2°C');
      expect(input.messages.at(-1)?.content).not.toContain('116.4');
      input.onDelta('北京现在多云，16°C。');
      return { ok: true, content: '北京现在多云，16°C。' };
    });
    await answerCompanion({ messages: [{ role: 'user', content: '北京今天天气怎么样' }] }, new AbortController().signal, vi.fn());
    expect(String(mocks.fetch.mock.calls[0][0])).toContain('geocoding-api.open-meteo.com');
    expect(String(mocks.fetch.mock.calls[1][0])).toContain('api.open-meteo.com');
    expect(mocks.research).not.toHaveBeenCalled();
    expect(mocks.stream).toHaveBeenCalledTimes(2);
  });
});
