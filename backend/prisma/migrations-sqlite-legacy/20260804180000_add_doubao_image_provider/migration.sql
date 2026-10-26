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
    'bb971d22-4892-4e6c-8dbf-3d776fcc8385',
    'doubao',
    NULL,
    'openai-images',
    '',
    false,
    '["doubao-seedream-5-0-260128"]',
    NULL,
    'https://ark.cn-beijing.volces.com/api/v3',
    NULL,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
);
