export interface Announcement {
  title: string;
  content: string;
  revision: string;
}

const SEEN_KEY = 'ai-draw:announcement:seen';

export function readAnnouncement(config: Record<string, string> | null | undefined, requireEnabled = true): Announcement | null {
  if (!config) return null;
  if (requireEnabled && config.announcement_enabled !== 'true') return null;
  const title = config.announcement_title?.trim() || '';
  const content = config.announcement_content?.trim() || '';
  const revision = config.announcement_revision?.trim() || '';
  if (!title || !content || (requireEnabled && !revision)) return null;
  return { title, content, revision };
}

export function announcementSeen(revision: string): boolean {
  if (!revision) return false;
  try {
    return localStorage.getItem(SEEN_KEY) === revision;
  } catch {
    return false;
  }
}

export function markAnnouncementSeen(revision: string): void {
  if (!revision) return;
  try {
    localStorage.setItem(SEEN_KEY, revision);
  } catch {
    // Private browsing can block storage; the sheet still closes.
  }
}
