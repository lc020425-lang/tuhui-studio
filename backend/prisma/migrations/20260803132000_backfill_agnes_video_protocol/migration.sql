UPDATE "ApiConfig"
SET "apiProtocol" = 'agnes-video'
WHERE "provider" LIKE 'custom-%'
  AND "apiProtocol" IN ('openai-images', 'openai-chat')
  AND "capabilities" IS NOT NULL
  AND json_valid("capabilities")
  AND EXISTS (
    SELECT 1
    FROM json_each("ApiConfig"."capabilities") AS model
    WHERE COALESCE(json_extract(model.value, '$.textToVideo'), 0) = 1
       OR COALESCE(json_extract(model.value, '$.imageToVideo'), 0) = 1
       OR COALESCE(json_extract(model.value, '$.keyframes'), 0) = 1
  )
  AND NOT EXISTS (
    SELECT 1
    FROM json_each("ApiConfig"."capabilities") AS model
    WHERE COALESCE(json_extract(model.value, '$.textToImage'), 0) = 1
       OR COALESCE(json_extract(model.value, '$.imageToImage'), 0) = 1
  );
