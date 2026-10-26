import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const stream=vi.hoisted(()=>vi.fn());
vi.mock('../src/api/agent',()=>({streamAgentSession:stream}));
import { connectAgentSession } from '../src/store/agentTurnController';
beforeEach(()=>{vi.useFakeTimers();stream.mockReset();});afterEach(()=>{vi.useRealTimers();});
describe('Agent session transport lifecycle',()=>{
 it('disconnects and removes compensation timers on unmount without cancelling a turn',async()=>{let signal:AbortSignal|undefined;stream.mockImplementation((_id,_update,abort)=>{signal=abort;return new Promise(resolve=>abort.addEventListener('abort',resolve));});const refresh=vi.fn(async()=>undefined);const stop=connectAgentSession('session',vi.fn(),refresh);await vi.advanceTimersByTimeAsync(0);expect(stream).toHaveBeenCalledTimes(1);expect(refresh).toHaveBeenCalledTimes(1);stop();expect(signal?.aborted).toBe(true);await vi.advanceTimersByTimeAsync(20000);expect(stream).toHaveBeenCalledTimes(1);expect(refresh).toHaveBeenCalledTimes(1);});
 it('repairs detail before reconnecting after a closed stream',async()=>{stream.mockResolvedValue(undefined);const refresh=vi.fn(async()=>undefined);const stop=connectAgentSession('session',vi.fn(),refresh);await vi.advanceTimersByTimeAsync(3001);expect(stream).toHaveBeenCalledTimes(2);expect(refresh.mock.calls.length).toBeGreaterThanOrEqual(2);stop();});
});
