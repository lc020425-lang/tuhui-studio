import { useLayoutEffect, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Fish, Sparkles } from 'lucide-react';
import { getUserScopedStorageKey, useGenerateStore, useUserStore } from '../../store';
import { useAgentStore } from '../../store/agentStore';
import { createCompanionFetch } from '../../services/companion';
import { cancelIdleUpdate, scheduleIdleUpdate } from '../../utils/performance';
import type { DafeiyuAssistant } from '../../vendor/dafeiyu/widget';

export function FloatingCompanion({ onOpen, compact = false }: { onOpen?: () => void; compact?: boolean }) {
  const token = useUserStore(state => state.token);
  const userId = useUserStore(state => state.userId);
  const allowed = useUserStore(state => state.permissions?.canUseWorkspace);
  const location = useLocation();
  const workspaceBusy = useGenerateStore(state => state.tasks.some(task => task.status === 'generating'));
  const workspaceCompleted = useGenerateStore(state => state.tasks.reduce((total, task) => total + task.results.filter(image => image.status === 'completed').length, 0));
  const agentBusy = useAgentStore(state => state.messages.some(message => message.images.some(image => image.status === 'pending' || image.status === 'running')));
  const agentCompleted = useAgentStore(state => state.messages.reduce((total, message) => total + message.images.filter(image => image.status === 'completed').length, 0));
  const busy = location.pathname === '/workspace' ? workspaceBusy : location.pathname === '/agent' ? agentBusy : false;
  const completed = location.pathname === '/workspace' ? workspaceCompleted : location.pathname === '/agent' ? agentCompleted : 0;
  const assistant = useRef<DafeiyuAssistant | null>(null);
  const activity = useRef({ busy, completed });
  const previousActivity = useRef({ busy, completed });
  useLayoutEffect(() => { activity.current = { busy, completed }; }, [busy, completed]);
  const [opened, setOpened] = useState(false);
  const [companionName, setCompanionName] = useState('大肥鱼');
  const [characterId, setCharacterId] = useState<string>('deepseek');
  const [loadError, setLoadError] = useState(false);
  const [ready, setReady] = useState(false);
  const [revision, setRevision] = useState(0);
  const key = getUserScopedStorageKey('tuhui:dafeiyu:v1', userId);
  const sessionKey = `${token || ''}:${userId || ''}:${allowed ? '1' : '0'}:${key || ''}:${revision}`;
  const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);
  if (sessionKey !== prevSessionKey) {
    setPrevSessionKey(sessionKey);
    setLoadError(false);
    setReady(false);
    setOpened(false);
    setCompanionName('大肥鱼');
  }

  useEffect(() => {
    if (!token || !userId || !allowed || !key) return;
    let disposed = false;
    let pet: DafeiyuAssistant | undefined;
    let resize: (() => void) | undefined;
    let observer: MutationObserver | undefined;
    let observerFrame = 0;
    const visibilityKey = key + ':visible';
    const loadPet = () => void import('../../vendor/dafeiyu/embed').then(({ mount }) => {
      if (disposed) return;
      const inset = () => {
        const width = window.innerWidth;
        const height = window.visualViewport?.height || window.innerHeight;
        const base = width < 768 ? 76 : 24;
        const petSize = pet?.preferences.size === 'large' ? 192 : pet?.preferences.size === 'normal' ? 152 : 112;
        let result = base;
        const left = width - petSize - 26;
        const top = height - petSize - 28 - base;
        document.querySelectorAll('.composer-dock .composer, .agent-composer .composer, .product-form-footer, .gs-composer, .video-config-footer').forEach(element => {
          const box = element.getBoundingClientRect();
          if (box.width > 0 && box.right > left && box.left < width - 26 && box.bottom > top && box.top < height - base) result = Math.max(result, height - box.top + 12);
        });
        return result;
      };
      pet = mount({ endpoint: '/api/companion/chat', configEndpoint: '/api/companion/config', assetsBase: '/dafeiyu/pet/', storageKey: key, size: 'normal', bottomInset: inset(), motion: !window.matchMedia('(prefers-reduced-motion: reduce)').matches, lockedEndpoint: true, fetcher: createCompanionFetch(userId, token) });
      pet.setAttribute('data-private', '');
      assistant.current = pet;
      setCompanionName(pet.preferences.displayName || '大肥鱼');
      setCharacterId(pet.preferences.characterId || 'deepseek');
      setReady(true);
      pet.addEventListener('dafeiyu:open', () => setOpened(true));
      pet.addEventListener('dafeiyu:close', () => setOpened(false));
      // Avoid covering an editor on first use. Users can opt back in via the existing sidebar button.
      try {
        const preference = localStorage.getItem(visibilityKey);
        if (preference === '0' || (preference === null && document.querySelector('.gs-body'))) pet.setVisible(false);
      } catch { /* Storage can be blocked. */ }
      pet.addEventListener('dafeiyu:visibility', event => {
        const visible = (event as CustomEvent<{ visible: boolean }>).detail.visible;
        try { localStorage.setItem(visibilityKey, visible ? '1' : '0'); } catch { /* Storage can be blocked. */ }
      });
      pet.setGenerationState(activity.current.busy);
      resize = () => {
        if (!pet || disposed) return;
        const bottomInset = inset();
        if (pet.preferences.bottomInset !== bottomInset) pet.configure({ bottomInset });
      };
      window.addEventListener('resize', resize);
      pet.addEventListener('dafeiyu:settings', () => {
        if (!disposed && pet) {
          setCompanionName(pet.preferences.displayName || '大肥鱼');
          setCharacterId(pet.preferences.characterId || 'deepseek');
        }
        resize?.();
      });
      observer = new MutationObserver(() => {
        window.cancelAnimationFrame(observerFrame);
        observerFrame = window.requestAnimationFrame(() => resize?.());
      });
      const main = document.getElementById('main-content');
      if (main) observer.observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
      resize();
    }).catch(() => { if (!disposed) setLoadError(true); });
    // The companion is decorative: start its media once the page is idle so it does not compete with the first screen.
    const idle = scheduleIdleUpdate(loadPet, 2000);
    return () => {
      disposed = true;
      cancelIdleUpdate(idle);
      if (resize) window.removeEventListener('resize', resize);
      observer?.disconnect();
      window.cancelAnimationFrame(observerFrame);
      pet?.remove();
      if (assistant.current === pet) assistant.current = null;
    };
  }, [token, userId, allowed, key, revision]);

  useEffect(() => {
    const previous = previousActivity.current;
    assistant.current?.setGenerationState(busy, previous.busy && !busy && completed > previous.completed);
    previousActivity.current = { busy, completed };
  }, [busy, completed]);

  if (!token || !userId || !allowed) return null;
  const buttonClass = compact
    ? 'sidebar-companion-pill' + (opened ? ' is-open' : '') + (loadError ? ' is-error' : '')
    : 'nav-item';
  const CompanionIcon = characterId && characterId !== 'deepseek' ? Sparkles : Fish;
  return <button type="button" className={buttonClass} data-companion-toggle aria-label={loadError ? '重新加载' + companionName : companionName} aria-expanded={opened} disabled={!ready && !loadError} title={companionName + ' · 悬浮桌宠与创作陪伴'} onClick={() => {
    if (loadError) { setRevision(value => value + 1); return; }
    const pet = assistant.current;
    if (!pet) return;
    pet.setVisible(true);
    onOpen?.();
    // Let a closing mobile navigation drawer restore its focus before focusing the chat.
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => { if (assistant.current === pet && pet.isConnected) pet.open(); }));
  }}><CompanionIcon size={compact ? 14 : 16} aria-hidden="true" /><span className={compact ? 'sidebar-companion-label' : 'min-w-0 truncate'}>{loadError ? (compact ? '重试' : '重试' + companionName) : companionName}</span></button>;
}
