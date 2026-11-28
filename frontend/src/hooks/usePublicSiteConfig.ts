import { useCallback, useEffect, useRef, useState } from 'react';
import { getPublicSiteConfig } from '../api';
import { readApplicationProfile, type ApplicationProfile } from '../contexts/ApplicationProfile';

export function usePublicSiteConfig() {
  const [config, setConfig] = useState<Record<string, string>>({});
  const [profile, setProfile] = useState<ApplicationProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const mounted = useRef(false);

  const reload = useCallback(async () => {
    const request = ++generation.current;
    setLoading(true);
    setError('');
    try {
      const next = await getPublicSiteConfig();
      if (!mounted.current || request !== generation.current) return;
      if (!next || typeof next !== 'object' || Array.isArray(next)) throw new Error('站点配置响应无效');
      const nextProfile = readApplicationProfile(next);
      setConfig(next);
      setProfile(nextProfile);
    } catch {
      if (mounted.current && request === generation.current) {
        // Keep a previously confirmed personal mode during a transient failure.
        // When there is no confirmed profile, the UI retains its legacy controls
        // and explicitly displays an unknown mode; the server always authorizes.
        setError('运行模式暂时无法读取');
      }
    } finally {
      if (mounted.current && request === generation.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    const request = ++generation.current;
    void getPublicSiteConfig()
      .then(next => {
        if (!mounted.current || request !== generation.current) return;
        if (!next || typeof next !== 'object' || Array.isArray(next)) throw new Error('站点配置响应无效');
        const nextProfile = readApplicationProfile(next);
        setConfig(next);
        setProfile(nextProfile);
        setError('');
      })
      .catch(() => {
        if (mounted.current && request === generation.current) {
          setError('运行模式暂时无法读取');
        }
      })
      .finally(() => {
        if (mounted.current && request === generation.current) setLoading(false);
      });
    return () => { mounted.current = false; generation.current += 1; };
  }, []);

  return { config, profile, loading, error, reload };
}
