CREATE TABLE "ChatAttachment" (
  "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "name" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL, "kind" TEXT NOT NULL, "size" INTEGER NOT NULL,
  "storageDir" TEXT NOT NULL, "text" TEXT NOT NULL DEFAULT '',
  "truncated" BOOLEAN NOT NULL DEFAULT false, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ChatAttachment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ChatAttachment_userId_createdAt_idx" ON "ChatAttachment"("userId", "createdAt");
ALTER TABLE "ChatAttachment" ADD CONSTRAINT "ChatAttachment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TABLE "_AgentChatMessageToChatAttachment" ("A" TEXT NOT NULL, "B" TEXT NOT NULL);
CREATE UNIQUE INDEX "_AgentChatMessageToChatAttachment_AB_unique" ON "_AgentChatMessageToChatAttachment"("A", "B");
CREATE INDEX "_AgentChatMessageToChatAttachment_B_index" ON "_AgentChatMessageToChatAttachment"("B");
ALTER TABLE "_AgentChatMessageToChatAttachment" ADD CONSTRAINT "_AgentChatMessageToChatAttachment_A_fkey" FOREIGN KEY ("A") REFERENCES "AgentChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "_AgentChatMessageToChatAttachment" ADD CONSTRAINT "_AgentChatMessageToChatAttachment_B_fkey" FOREIGN KEY ("B") REFERENCES "ChatAttachment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
