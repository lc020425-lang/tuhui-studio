import { describe, expect, it } from 'vitest';
import { AgentMarkerFilter, parseAgentReply } from '../src/services/agent/tool-parser';
describe('Agent marker arbitrary boundaries',()=>{
 const text='说明<<<IMAGE_GEN\n{"prompt":"a configured product","count":1}\n>>>结束';
 it.each(Array.from({length:text.length+1},(_,i)=>i))('does not leak valid markers at split %i',index=>{const f=new AgentMarkerFilter();const visible=f.push(text.slice(0,index))+f.push(text.slice(index))+f.flush();expect(visible).toBe('说明结束');});
 it('preserves invalid JSON while keeping valid image requests',()=>{const result=parseAgentReply('<<<IMAGE_GEN {bad} >>>'+text);expect(result.text).toContain('{bad}');expect(result.images).toHaveLength(1);});
});
