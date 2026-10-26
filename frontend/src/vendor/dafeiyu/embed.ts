import { DafeiyuAssistant, type AssistantOptions } from './widget';
export { DafeiyuAssistant };
export function mount(options: Partial<AssistantOptions> = {}) {
  const element = document.createElement('dafeiyu-assistant') as DafeiyuAssistant;
  element.configure(options);
  document.body.append(element);
  return element;
}
const script = document.currentScript as HTMLScriptElement | null;
if (script && script.dataset.auto !== 'false') {
  const options: Partial<AssistantOptions> = {
    endpoint: script.dataset.endpoint || new URL('./api/chat', script.src).href,
    assetsBase: script.dataset.assets || new URL('./pet/', script.src).href,
    storageKey: script.dataset.storageKey || 'dafeiyu:v1',
  };
  const start = () => {
    if (!document.querySelector('dafeiyu-assistant')) mount(options);
  };
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}
