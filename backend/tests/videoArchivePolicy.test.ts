import { afterEach, describe, expect, it, vi } from 'vitest';
import { archiveFailure, nextArchiveAttempt, isLocalVideoUrl, videoMediaState, videoArchiveNotice, archiveDueWhere, remoteArchiveLocation,
  VideoDownloadHttpError, VideoArchiveConfigurationError, VideoArchiveSourceError, VIDEO_ARCHIVE_MAX_ATTEMPTS } from '../src/services/videoArchivePolicy';
const base = { id: '11111111-1111-4111-8111-111111111111', status: 'completed', videoUrl: 'https://remote.invalid/private?secret=do-not-echo', archiveAttempts: 0 };
const now = new Date('2026-11-14T00:00:00Z');
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
describe('independent video archive state, never a generation verdict', () => {
  it.each([400,401,403,404,410,422])('stops HTTP %s without a refund or a terminal state change', code => {
    const result = archiveFailure(new VideoDownloadHttpError(code), 1, now);
    expect(result).toMatchObject({ archiveReviewRequired: true, archiveNextAttemptAt: null, archiveErrorCode: `HTTP_${code}` });
    expect(result).not.toHaveProperty('status'); expect(result).not.toHaveProperty('videoUrl');
  });
  it.each([408,429,500,502,503])('limits HTTP %s retries, persistable across restart', code => {
    const failure = new VideoDownloadHttpError(code);
    expect(archiveFailure(failure, 1, now)).toMatchObject({ archiveReviewRequired: false, archiveNextAttemptAt: new Date(+now + 1800000) });
    expect(archiveFailure(failure, 4, now).archiveNextAttemptAt).toEqual(new Date(+now + 4 * 3600000));
    expect(archiveFailure(failure, 5, now)).toMatchObject({ archiveReviewRequired: true, archiveNextAttemptAt: null });
  });
  it('stops revoked/missing credentials or invalid sources without leaking error text', () => {
    expect(archiveFailure(new VideoArchiveConfigurationError(), 1, now).archiveErrorCode).toBe('CHANNEL_UNAVAILABLE');
    expect(archiveFailure(new VideoArchiveSourceError(), 1, now).archiveReviewRequired).toBe(true);
    expect(JSON.stringify(archiveFailure(Error('Bearer private-url-token'), 1, now))).not.toContain('private-url-token');
  });
  it('a completed provider result is not a locally playable file', () => {
    expect(videoMediaState(base)).toBe('pending_archive');
    expect(videoMediaState({...base, videoUrl: ''})).toBe('needs_review');
    expect(videoMediaState({...base, videoUrl: '/videos/example.mp4'})).toBe('available');
    expect(videoMediaState({...base, archiveReviewRequired: true})).toBe('needs_review');
    expect(videoArchiveNotice(base)).toContain('尚未归档');
    expect(videoArchiveNotice({...base, archiveReviewRequired:true})).toContain('已停止自动下载');
  });
  it('a crashed last attempt is visibly held after its lease expires', () => {
    vi.useFakeTimers();vi.setSystemTime(now);
    const row={...base,archiveAttempts:VIDEO_ARCHIVE_MAX_ATTEMPTS,pollLeaseUntil:new Date(+now+1000)};
    expect(videoMediaState(row)).toBe('pending_archive');vi.advanceTimersByTime(1001);
    expect(videoMediaState(row)).toBe('needs_review');expect(nextArchiveAttempt(5,now)).toBeNull();
  });
  it.each(['https://host.invalid/videos/a.mp4','//host.invalid/videos/a.mp4','/videos/../secret.mp4','/videos/%2e%2e/a.mp4','/videos/a.mp4#secret'])('never hands a nonlocal video to browser: %s', url=>expect(isLocalVideoUrl(url)).toBe(false));
  it('resolves relative provider locators only against the configured upstream origin, never the app',()=>{
    expect(remoteArchiveLocation('/videos/example.mp4','https://original.invalid/v1')).toBe('https://original.invalid/videos/example.mp4');
    expect(remoteArchiveLocation('media/file.mp4','https://original.invalid/v1')).toBe('https://original.invalid/v1/media/file.mp4');
    for(const s of ['//other.invalid/foo','https://user:pass@other.invalid/','file:///video','']) expect(remoteArchiveLocation(s,'https://original.invalid')).toBeNull();
  });
  it('due predicate has persistent review, budget, retry and lease gates',()=>{
    expect(archiveDueWhere(now)).toMatchObject({archiveReviewRequired:false,archiveAttempts:{lt:5},status:'completed',AND:expect.any(Array)});
  });
  it('operator hold works without touching the DB, also after module reload',async()=>{
    vi.stubEnv('VIDEO_ARCHIVE_MANUAL_REVIEW_IDS',base.id);
    vi.resetModules();const {videoMediaState,archiveDueWhere}=await import('../src/services/videoArchivePolicy');
    expect(videoMediaState(base)).toBe('needs_review');expect(archiveDueWhere(now).id).toMatchObject({notIn:[base.id]});
  });
});
