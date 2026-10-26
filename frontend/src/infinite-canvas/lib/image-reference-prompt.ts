import type { ReferenceImage } from "@ic/types/image";

import i18n from "@ic/i18n";

export function imageReferenceLabel(index: number) {
    return i18n.t("imageReferences.label", { index: index + 1 });
}

export function buildImageReferencePromptText(prompt: string, references: ReferenceImage[]) {
    const text = prompt.trim();
    if (!references.length) return text;
    const labels = references.map((_, index) => imageReferenceLabel(index));
    return i18n.t("imageReferences.promptPrefix", { labels: labels.join(i18n.t("imageReferences.separator")), prompt: text });
}

export function platformImageReferenceNotice(model: string, count: number): string | undefined {
    return model.startsWith("platform::") && count > 1 ? "平台模型当前只使用第 1 张参考图" : undefined;
}
