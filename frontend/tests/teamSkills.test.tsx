import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ skills: vi.fn() }));
vi.mock('../src/api', () => ({ getAgentSkills: api.skills }));
import { TeamSkillPicker } from '../src/components/agent/TeamSkillPicker';
const skills = [{ id: 'rules', name: '团队布光', promptSuffix: '柔光，保留材质', requiresReference: false }, { id: 'edit', name: '商品精修', promptSuffix: '保持商品不变', requiresReference: true }];
beforeEach(() => { vi.resetAllMocks(); api.skills.mockResolvedValue(skills); });
afterEach(cleanup);
async function choose(id: string) { await waitFor(() => expect(screen.getByRole('combobox', { name: '团队 Skill' })).toBeEnabled()); fireEvent.change(screen.getByRole('combobox', { name: '团队 Skill' }), { target: { value: id } }); }
describe('team skills in canvas and video', () => {
  it.each(['canvas', 'video'] as const)('loads the assigned %s rules and appends without replacing the draft', async workspace => {
    const change = vi.fn(); render(<TeamSkillPicker workspace={workspace} prompt="商品场景" onChange={change} hasReference={false} />);
    await choose('rules'); expect(api.skills).toHaveBeenCalledWith(workspace); expect(change).toHaveBeenCalledWith('商品场景\n\n柔光，保留材质');
  });
  it('requires an image for an editing skill', async () => {
    const change = vi.fn(); render(<TeamSkillPicker workspace="canvas" prompt="原需求" onChange={change} hasReference={false} />);
    await choose('edit'); expect(change).not.toHaveBeenCalled(); expect(screen.getByRole('status')).toHaveTextContent('先添加参考图');
  });
  it('keeps the entire draft when appending would exceed the limit', async () => {
    const change = vi.fn(); render(<TeamSkillPicker workspace="video" prompt={'字'.repeat(4000)} onChange={change} hasReference />);
    await choose('rules'); expect(change).not.toHaveBeenCalled(); expect(screen.getByRole('status')).toHaveTextContent('4000');
  });
  it('does not append the same rule twice', async () => {
    const change = vi.fn(); render(<TeamSkillPicker workspace="canvas" prompt="商品场景\n\n柔光，保留材质" onChange={change} hasReference />);
    await choose('rules'); expect(change).not.toHaveBeenCalled();
  });
  it('allows retrying after loading fails', async () => {
    api.skills.mockRejectedValueOnce(new Error('offline'));
    render(<TeamSkillPicker workspace="video" prompt="" onChange={vi.fn()} hasReference={false} />);
    fireEvent.click(await screen.findByRole('button', { name: '重试' }));
    await choose('rules'); expect(api.skills).toHaveBeenCalledTimes(2);
  });
});
