/** The preview is derived from the immutable generation id, never from user input or prompt text. */
export function imageArtifacts(image: { id: string; imageUrl: string; thumbnailUrl: string }) {
  const urls = [image.imageUrl, image.thumbnailUrl].filter(Boolean);
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(image.id))
    urls.push('/uploads/study-references/' + image.id + '.webp');
  return urls;
}
