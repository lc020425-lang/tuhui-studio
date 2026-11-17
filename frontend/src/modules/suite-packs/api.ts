import { apiClient as api } from '../../core/http/client';

export type SuiteExpandStage = 'samples' | 'results';
export interface SuiteShotTask {
  taskId: string; slotId: string; kind: 'main' | 'scene' | 'detail' | 'selling-point' | 'custom';
  title: string; index: number; count: number; prompt: string; dependsOn: string[];
  source: 'product'; styleRef: 'sample' | 'none';
}
export interface SuitePlan {
  packId: string; packVersion: number; skillId?: string; stage: SuiteExpandStage; tasks: SuiteShotTask[];
}
export const expandSuitePack = (data: {
  packId?: string; packVersion?: number; stage: SuiteExpandStage;
  requirement: string; directionPrompt: string; counts?: Record<string, number>; skillId?: string;
}) => api.post<SuitePlan>('/suite-packs/expand', data).then(r => r.data);
