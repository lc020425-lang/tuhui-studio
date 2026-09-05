ALTER TABLE "GeneratedImage" ADD COLUMN "diagnostics" TEXT NOT NULL DEFAULT '{}';

INSERT OR IGNORE INTO "ApiConfig" (
    "id",
    "provider",
    "displayName",
    "apiProtocol",
    "apiKey",
    "isActive",
    "models",
    "capabilities",
    "baseUrl",
    "proxyUrl",
    "createdAt",
    "updatedAt"
) VALUES (
    'ad6fe786-bdad-49c6-97a2-988665103000',
    'aicat',
    NULL,
    'gemini',
    '',
    false,
    '["nana-banana-2","gpt-image-2"]',
    NULL,
    'https://988665.xyz/v1',
    NULL,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
);
