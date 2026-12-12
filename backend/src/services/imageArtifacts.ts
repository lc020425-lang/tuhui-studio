// A successful optional save marks the otherwise opaque attempt filename. This
// lets retention, deletion and rollback find its sibling without a schema change,
// exposing a second public URL, or trusting a path supplied by the provider.
export function imageMaster(imageUrl: string, generationId: string) {
  const match = /^\/uploads\/([a-zA-Z0-9_-]{1,160})-hd-(jpg|png|webp)\.(?:jpg|png|webp)$/.exec(imageUrl);
  if (!match || !generationId || (match[1] !== generationId && !match[1].startsWith(generationId + '-'))) return null;
  return { name: '.' + match[1] + '.master.' + match[2], extension: match[2] };
}

/** The preview is derived from the immutable generation id, never from user input or prompt text. */
export function imageArtifacts(image: { id: string; imageUrl: string; thumbnailUrl: string }) {
  const urls = [image.imageUrl, image.thumbnailUrl].filter(Boolean);
  const master = imageMaster(image.imageUrl, image.id);
  if (master) urls.push('/uploads/' + master.name);
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(image.id))
    urls.push('/uploads/study-references/' + image.id + '.webp');
  return urls;
}
