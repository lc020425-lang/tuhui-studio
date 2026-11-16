// Explicit operator hold for an accepted remote task with unknowable outcome.
// Not a terminal status: keep the original DB row, remote IDs and quota intact.
const ids = new Set((process.env.VIDEO_MANUAL_REVIEW_IDS || '').split(',').map(id => id.trim()).filter(Boolean));
for (const id of ids) if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) throw Error('Invalid VIDEO_MANUAL_REVIEW_IDS');
export const videoReviewIds = [...ids];
export function isVideoOnReviewHold(id: string): boolean { return ids.has(id); }
export const videoReviewNotice = '待核对：上游受理结果未确认；保留原任务，不重新提交、不自动退款';
