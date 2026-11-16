import { HttpError } from '../../utils/httpError';
export interface MessagePageRequest { limit: number; before?: number }
/** Numeric position cursor uses the session-scoped unique ordering, not time.
 * Concurrent append cannot shift earlier pages (unlike offset pagination). */
export function parseMessagePage(query: { limit?: unknown; before?: unknown }): MessagePageRequest | undefined {
  if (query.limit === undefined && query.before === undefined) return undefined;
  const integer = (value: unknown) => typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value));
  if (!integer(query.limit) || Number(query.limit) < 1 || Number(query.limit) > 100) throw new HttpError(400,'消息分页大小必须为1至100');
  if (query.before !== undefined && (!integer(query.before) || Number(query.before) < 0)) throw new HttpError(400,'消息游标无效');
  return {limit:Number(query.limit), ...(query.before !== undefined ? {before:Number(query.before)} : {})};
}
export type MessagePageQuery =
  | {where:{sessionId:string;position?:{lt:number}};take:number}
  | {where:{sessionId:string}};
/** Paged reads use position order with `take`; the only caller orders the
 * bounded reverse result by the same unique position unless explicitly descending. */
export function messagePageQuery(sessionId: string, page?: MessagePageRequest): MessagePageQuery {
  return page
    ? {where:{sessionId,...(page.before === undefined ? {} : {position:{lt:page.before}})},take:page.limit+1}
    : {where:{sessionId}};
}
export function sliceMessagePage<T extends {position:number}>(rows:T[], page:MessagePageRequest) {
  const selected=rows.slice(0,page.limit).reverse();
  return {records:selected,pagination:{hasOlder:rows.length>page.limit,nextBefore:rows.length>page.limit?selected[0]?.position??null:null}};
}
