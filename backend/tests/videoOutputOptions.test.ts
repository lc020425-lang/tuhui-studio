import { describe, it, expect } from 'vitest';
import { GROK_VIDEO_SIZES, usesGrokVideo, validateVideoSize, videoOutputOptions } from '../src/services/videoOutputOptions';
import { createGrokVideoPayload } from '../src/services/grokVideo';
describe('video dimensions match provider payload',()=>{
  it.each(GROK_VIDEO_SIZES)('$label submits precisely its ratio and resolution',size=>{
    const payload=createGrokVideoPayload({model:'grok-imagine-video',prompt:'fixture',mode:'text',width:size.width,height:size.height,numFrames:121,frameRate:24});
    expect(payload).toMatchObject({aspect_ratio:size.aspectRatio,resolution:size.resolution});
    expect(payload).not.toHaveProperty('width');
  });
  it('uses protocol configuration even when the model is an alias',()=>{
    expect(videoOutputOptions('grok-video','custom-alias').sizes).toEqual(GROK_VIDEO_SIZES);
    expect(usesGrokVideo('agnes-video','grok-imagine-video-1.5')).toBe(true);
    expect(videoOutputOptions('agnes-video','wan2.1').sizes).toHaveLength(6);
    expect(validateVideoSize('agnes-video','wan2.1',1152,768).aspectRatio).toBe('3:2');
  });
  it('does not infer Grok from unrelated model name substrings',()=>expect(usesGrokVideo('agnes-video','not-grok-language')).toBe(false));
});
