import { nanoid } from 'nanoid';
import { CanvasNodeType, type CanvasNodeData } from '@ic/types/canvas';
import { uploadImage } from '@ic/services/image-storage';
import { imageMetadata } from '@ic/lib/canvas/canvas-node-factory';
import { fitNodeSize } from '@ic/lib/canvas/canvas-node-size';
import { useCanvasStore } from '@ic/stores/canvas/use-canvas-store';
import { assertCanvasAccount } from '@ic/lib/canvas-account';
import { ensurePersonalAssets } from './personalAssets';

export async function exportMaskEditToCanvas(source: string, overlay: string, mask: string, prompt: string, target: { projectId: string } | { newTitle: string }): Promise<string> {
  const scope = await ensurePersonalAssets();
  const original = await uploadImage(source);
  const annotation = await uploadImage(overlay);
  const selection = await uploadImage(mask);
  assertCanvasAccount(scope);
  const store = useCanvasStore.getState();
  const projectId = 'projectId' in target ? target.projectId : store.createProject(target.newTitle.trim() || '蒙版改图');
  const project = store.openProject(projectId);
  if (!project) throw new Error('画布不存在或已被删除');
  const edge = project.nodes.reduce((right, node) => Math.max(right, node.position.x + node.width), -200);
  const x = edge + 200;
  const size = fitNodeSize(original.width, original.height, 320, 320);
  const originalId = nanoid(); const maskId = nanoid(); const resultId = nanoid();
  const instructions = '参考原图和蓝色蒙版标注，只修改标注区域，保留其他区域，结果不保留蓝色标注。修改要求：' + prompt;
  const nodes: CanvasNodeData[] = [
    { id: originalId, type: CanvasNodeType.Image, title: '改图原图', position: { x, y: 0 }, ...size, metadata: imageMetadata(original) },
    { id: maskId, type: CanvasNodeType.Image, title: '蒙版标注', position: { x, y: size.height + 96 }, ...size, metadata: imageMetadata(annotation) },
    { id: resultId, type: CanvasNodeType.Image, title: prompt.slice(0, 32) || '局部改图', position: { x: x + size.width + 96, y: 0 }, ...size, metadata: { prompt: instructions, count: 1, maskEdit: { mode: 'guided', source: { storageKey: original.storageKey, url: original.url }, mask: { storageKey: selection.storageKey, url: selection.url } }, references: [original.storageKey || original.url, selection.storageKey || selection.url] } },
  ];
  assertCanvasAccount(scope);
  store.updateProject(projectId, {
    nodes: [...project.nodes, ...nodes],
    connections: [...project.connections, { id: nanoid(), fromNodeId: originalId, toNodeId: resultId }, { id: nanoid(), fromNodeId: maskId, toNodeId: resultId }],
    viewport: { x: 120 - x * 0.8, y: 100, k: 0.8 },
  });
  return projectId;
}
