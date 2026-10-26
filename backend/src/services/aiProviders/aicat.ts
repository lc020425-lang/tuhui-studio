import { aicatImageEngine, AicatImageEngine } from '../aicatImageEngine';
import {
  AIProvider,
  GenerateOptions,
  GenerateResult,
  ModelCapabilities,
  ProviderCredentials,
} from './types';

const MODELS = ['nana-banana-2', 'gpt-image-2'];
const IMAGE_CAPABILITIES: ModelCapabilities = {
  textToImage: true,
  imageToImage: true,
  maskEditing: false,
  strength: false,
};

export class AicatProvider implements AIProvider {
  constructor(private readonly engine: AicatImageEngine = aicatImageEngine) {}

  generate(options: GenerateOptions, credentials: ProviderCredentials): Promise<GenerateResult> {
    return this.engine.generate(options, credentials);
  }

  async listModels(credentials: ProviderCredentials): Promise<string[]> {
    await this.engine.probe(credentials);
    return this.availableModels();
  }

  availableModels(): string[] {
    return [...MODELS];
  }

  getModelCapabilities(model: string): ModelCapabilities | null {
    return MODELS.some(candidate => candidate.toLowerCase() === model.toLowerCase())
      ? { ...IMAGE_CAPABILITIES }
      : null;
  }
}
