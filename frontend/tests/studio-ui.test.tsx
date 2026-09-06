import { useRef, useState } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  Button, Dialog, Drawer, EmptyState, ErrorState, Input, LoadingState,
  Popover, Select, StudioUiScope, Textarea,
} from '../src/components/studio-ui';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import styles from '../src/components/studio-ui/studio-ui.module.css';

// Exercise real Radix primitives. No application stores, network calls or services.
// jsdom has no scrolling/layout engine; only this absent browser method is shimmed.
const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
beforeAll(() => {
  if (!originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} });
});
afterAll(() => {
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});
afterEach(() => cleanup());

const studioCss = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../src/components/studio-ui/studio-ui.module.css'), 'utf8');

const qualityOptions = [
  { value: 'low', label: '低质量' },
  { value: 'medium', label: '中质量' },
  { value: 'high', label: '高质量', disabled: true },
];

describe('Studio UI controls', () => {
  it('scopes content explicitly without requiring the application shell', () => {
    render(<StudioUiScope aria-label="创作区"><Button>保存</Button></StudioUiScope>);
    expect(screen.getByLabelText('创作区')).toHaveAttribute('data-studio-ui');
    expect(screen.getByRole('button', { name: '保存' })).toHaveAttribute('type', 'button');
  });

  it('only invokes an enabled button and preserves its accessible name while loading', () => {
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick} variant="secondary" size="sm">保存方案</Button>);
    fireEvent.click(screen.getByRole('button', { name: '保存方案' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(<Button disabled onClick={onClick}>保存方案</Button>);
    fireEvent.click(screen.getByRole('button', { name: '保存方案' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(<Button loading onClick={onClick}>保存方案</Button>);
    const button = screen.getByRole('button', { name: '保存方案' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('associates input labels, help and errors, preserving caller descriptions', () => {
    const onChange = vi.fn();
    render(<><p id="external-help">不会修改其他方案</p><Input label="方案名称" description="便于团队识别" error="名称不能为空" aria-describedby="external-help" onChange={onChange} required /></>);
    const input = screen.getByRole('textbox', { name: '方案名称' });
    expect(input).toBeRequired();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('不会修改其他方案 便于团队识别 名称不能为空');
    fireEvent.change(input, { target: { value: '夏季主图' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(input).toHaveValue('夏季主图');
    expect(screen.getByRole('alert')).toHaveTextContent('名称不能为空');
  });

  it('supports textarea labels and native disabled behavior', () => {
    const { rerender } = render(<Textarea label="文字要求" defaultValue="保留产品颜色" rows={5} />);
    expect(screen.getByRole('textbox', { name: '文字要求' })).toHaveValue('保留产品颜色');
    rerender(<Textarea label="文字要求" disabled error="暂无编辑权限" />);
    expect(screen.getByRole('textbox', { name: '文字要求' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: '文字要求' })).toHaveAccessibleDescription('暂无编辑权限');
  });

  it('selects through real Radix options and lets the parent own the value', async () => {
    const onChange = vi.fn();
    function Example() {
      const [value, setValue] = useState('');
      return <Select label="图片质量" value={value} onValueChange={next => { onChange(next); setValue(next); }} options={qualityOptions} placeholder="选择质量" />;
    }
    const { container } = render(<Example />);
    const trigger = screen.getByRole('combobox', { name: '图片质量' });
    expect(trigger).toHaveTextContent('选择质量');
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const option = await screen.findByRole('option', { name: '中质量' });
    const listbox = screen.getByRole('listbox');
    expect(container.contains(listbox)).toBe(false);
    expect(listbox).toHaveAttribute('data-studio-ui');
    expect(listbox).toHaveAccessibleName('图片质量');
    expect(listbox).toHaveClass(styles.scope);
    fireEvent.keyDown(option, { key: 'Enter' });
    await waitFor(() => expect(trigger).toHaveTextContent('中质量'));
    expect(onChange).toHaveBeenCalledWith('medium');
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('does not commit disabled options or mutate a controlled value on its own', async () => {
    const onChange = vi.fn();
    render(<Select label="质量" value="low" onValueChange={onChange} options={qualityOptions} />);
    const trigger = screen.getByRole('combobox', { name: '质量' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const disabled = await screen.findByRole('option', { name: '高质量' });
    expect(disabled).toHaveAttribute('aria-disabled', 'true');
    fireEvent.keyDown(disabled, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('option', { name: '中质量' }), { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('medium');
    expect(trigger).toHaveTextContent('低质量');
  });

  it('closes Select with Escape and exposes label, error and disabled state', async () => {
    const { rerender } = render(<Select label="模型" value="" onValueChange={() => {}} options={qualityOptions} error="请选择可用模型" />);
    const trigger = screen.getByRole('combobox', { name: '模型' });
    expect(trigger).toHaveAttribute('aria-invalid', 'true');
    expect(trigger).toHaveAccessibleDescription('请选择可用模型');
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    await screen.findByRole('listbox');
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
    rerender(<Select label="模型" value="" onValueChange={() => {}} options={qualityOptions} disabled />);
    expect(screen.getByRole('combobox', { name: '模型' })).toBeDisabled();
  });
});

describe('Studio UI overlays', () => {
  it('labels a portalled Dialog, focuses its field and restores trigger focus on Escape', async () => {
    function Example() {
      const [open, setOpen] = useState(false);
      const inputRef = useRef<HTMLInputElement>(null);
      return <StudioUiScope><Dialog open={open} onOpenChange={setOpen} title="生成参数" description="应用到下一次请求" trigger={<Button>打开参数</Button>} initialFocusRef={inputRef} footer={<Button onClick={() => setOpen(false)}>应用参数</Button>}><Input ref={inputRef} label="数量" /></Dialog></StudioUiScope>;
    }
    const { container } = render(<Example />);
    const trigger = screen.getByRole('button', { name: '打开参数' });
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: '生成参数' });
    expect(dialog).toHaveAccessibleDescription('应用到下一次请求');
    expect(dialog).toHaveAttribute('data-studio-ui');
    expect(dialog).toHaveClass(styles.scope);
    expect(container.contains(dialog)).toBe(false);
    await waitFor(() => expect(within(dialog).getByRole('textbox', { name: '数量' })).toHaveFocus());
    expect(within(dialog).getByRole('button', { name: '应用参数' })).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('keeps programmatic focus inside an open modal', async () => {
    function Example() {
      const [open, setOpen] = useState(false);
      return <><Button>外部操作</Button><Dialog open={open} onOpenChange={setOpen} title="检查参数" trigger={<Button>打开检查</Button>}><Input label="名称" /></Dialog></>;
    }
    render(<Example />);
    const outside = screen.getByRole('button', { name: '外部操作' });
    fireEvent.click(screen.getByRole('button', { name: '打开检查' }));
    const dialog = await screen.findByRole('dialog', { name: '检查参数' });
    act(() => outside.focus());
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('lets Escape close a nested Select without dismissing its Dialog', async () => {
    function Example() {
      const [open, setOpen] = useState(true);
      return <Dialog open={open} onOpenChange={setOpen} title="设置"><Select label="输出质量" value="low" onValueChange={() => {}} options={qualityOptions} /></Dialog>;
    }
    render(<Example />);
    const trigger = screen.getByRole('combobox', { name: '输出质量' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const listbox = await screen.findByRole('listbox', { name: '输出质量' });
    fireEvent.keyDown(listbox, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
    expect(screen.getByRole('dialog', { name: '设置' })).toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('requests controlled Dialog closure without hiding it until the parent updates', async () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(<Dialog open onOpenChange={onOpenChange} title="保存前确认"><p>检查产品颜色</p></Dialog>);
    const dialog = await screen.findByRole('dialog', { name: '保存前确认' });
    expect(dialog).not.toHaveAttribute('aria-describedby');
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭对话框' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(dialog).toBeInTheDocument();
    rerender(<Dialog open={false} onOpenChange={onOpenChange} title="保存前确认"><p>检查产品颜色</p></Dialog>);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('restores an explicit focus target for a programmatically opened Drawer', async () => {
    function Example() {
      const [open, setOpen] = useState(false);
      const returnFocusRef = useRef<HTMLButtonElement>(null);
      return <><Button ref={returnFocusRef} onClick={() => setOpen(true)}>更多参数</Button><Drawer open={open} onOpenChange={setOpen} title="图片参数" description="只修改本次设置" returnFocusRef={returnFocusRef} footer={<Button onClick={() => setOpen(false)}>保存设置</Button>}><Input label="宽度" defaultValue="2048" /></Drawer></>;
    }
    render(<Example />);
    const trigger = screen.getByRole('button', { name: '更多参数' });
    fireEvent.click(trigger);
    const drawer = await screen.findByRole('dialog', { name: '图片参数' });
    expect(drawer).toHaveAttribute('data-studio-ui');
    expect(drawer).toHaveAttribute('data-studio-overlay', 'drawer');
    expect(drawer).toHaveAccessibleDescription('只修改本次设置');
    fireEvent.click(within(drawer).getByRole('button', { name: '保存设置' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('uses a real Popover trigger, portalled content, side option and Escape dismissal', async () => {
    const onOpenChange = vi.fn();
    const { container } = render(<Popover label="资产用途" trigger={<Button>查看用途</Button>} content={<p>仅作为场景参考</p>} side="right" avoidCollisions={false} onOpenChange={onOpenChange} />);
    const trigger = screen.getByRole('button', { name: '查看用途' });
    fireEvent.click(trigger);
    const popover = await screen.findByRole('dialog', { name: '资产用途' });
    expect(popover).toHaveTextContent('仅作为场景参考');
    expect(popover).toHaveAttribute('data-studio-ui');
    expect(popover).toHaveClass(styles.scope);
    expect(container.contains(popover)).toBe(false);
    expect(popover).toHaveAttribute('data-side', 'right');
    expect(onOpenChange).toHaveBeenCalledWith(true);
    fireEvent.keyDown(popover, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('honors controlled Popover close requests without maintaining a second open state', async () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(<Popover open onOpenChange={onOpenChange} label="说明" trigger={<Button>查看说明</Button>} content="不会自动保存" />);
    const popover = await screen.findByRole('dialog', { name: '说明' });
    fireEvent.click(within(popover).getByRole('button', { name: '关闭浮层' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(popover).toBeInTheDocument();
    rerender(<Popover open={false} onOpenChange={onOpenChange} label="说明" trigger={<Button>查看说明</Button>} content="不会自动保存" />);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('dismisses a Drawer through its close button and Escape', async () => {
    function Example() {
      const [open, setOpen] = useState(false);
      return <Drawer open={open} onOpenChange={setOpen} title="手机参数" trigger={<Button>展开参数</Button>}><p>保留本次选择</p></Drawer>;
    }
    render(<Example />);
    const trigger = screen.getByRole('button', { name: '展开参数' });
    fireEvent.click(trigger);
    const drawer = await screen.findByRole('dialog', { name: '手机参数' });
    fireEvent.click(within(drawer).getByRole('button', { name: '关闭对话框' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(trigger);
    fireEvent.keyDown(await screen.findByRole('dialog', { name: '手机参数' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('closes only the topmost Popover when nested inside a Dialog', async () => {
    function Example() {
      const [open, setOpen] = useState(true);
      return <Dialog open={open} onOpenChange={setOpen} title="参数"><Popover label="帮助" trigger={<Button>查看帮助</Button>} content={<p>使用实际请求尺寸</p>} /></Dialog>;
    }
    render(<Example />);
    fireEvent.click(screen.getByRole('button', { name: '查看帮助' }));
    const popover = await screen.findByRole('dialog', { name: '帮助' });
    fireEvent.keyDown(popover, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '帮助' })).not.toBeInTheDocument());
    expect(screen.getByRole('dialog', { name: '参数' })).toBeInTheDocument();
  });
});

describe('Studio UI honest states', () => {
  it('only renders an empty-state action when a real callback is supplied', () => {
    const onClick = vi.fn();
    const { rerender } = render(<EmptyState title="暂无素材" description="上传产品事实图后开始创作" />);
    expect(screen.getByText('暂无素材')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    rerender(<EmptyState title="暂无素材" action={{ label: '上传素材', onClick }} />);
    fireEvent.click(screen.getByRole('button', { name: '上传素材' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('announces errors and invokes retry, disabling repeat attempts while retrying', () => {
    const onRetry = vi.fn();
    const { rerender } = render(<ErrorState description="连接已断开，成功图片仍会保留" onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('连接已断开');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    rerender(<ErrorState description="正在重新查询" onRetry={onRetry} retrying />);
    const retry = screen.getByRole('button', { name: '重试' });
    expect(retry).toBeDisabled();
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
    rerender(<ErrorState description="无权限访问此资产" />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('announces loading without invented progress or success', () => {
    render(<LoadingState label="正在加载素材" description="请稍候" />);
    expect(screen.getByRole('status')).toHaveTextContent('正在加载素材');
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

// Static layout contracts only; viewport geometry/collision proof belongs to browser QA.
describe('Studio UI style isolation', () => {
  it('defines its own light tokens without global selectors or important overrides', () => {
    expect(studioCss).toContain('color-scheme: light');
    expect(studioCss).toContain('--studio-ui-text: #172033');
    expect(studioCss).not.toMatch(/!important|:global|:root|var\(--theme-/);
    expect(studioCss).toContain('min-height: 0');
    expect(studioCss).toContain('overflow-y: auto');
    expect(studioCss).toContain('--radix-popover-content-available-height');
    expect(studioCss).toContain('--radix-select-content-available-height');
  });

  it('reserves the mobile safe area even when a Drawer has no footer', () => {
    expect(studioCss).toMatch(/\.drawer \.modalBody:last-child\s*\{/);
    expect(studioCss).toContain('env(safe-area-inset-bottom, 0px)');
    expect(studioCss).toContain('@media (prefers-reduced-motion: reduce)');
  });
});