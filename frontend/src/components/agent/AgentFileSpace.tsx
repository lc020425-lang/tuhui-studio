import { Download, FileText, FolderOpen, Images } from 'lucide-react';
import type { AgentChatMessage } from '../../api/agent';
import { agentFileLinks } from '../../services/agentResources';
import { ChatAttachmentCard } from './ChatAttachments';
import { AgentImageGrid } from './AgentImageGrid';

export function AgentFileSpace({ messages, onPreview }: { messages: AgentChatMessage[]; onPreview: (url: string) => void }) {
  const batches = messages.map(message => ({ message, files: agentFileLinks(message) })).filter(item => item.message.images.length || item.files.length || item.message.attachments?.length);
  if (!batches.length) return <div className="agent-files-empty"><FolderOpen size={28} strokeWidth={1.5} /><h3>此对话还没有文件</h3><p>上传的附件、生成的图片和回复中的文件链接会收在这里。</p></div>;
  return <div className="agent-file-batches">
    {batches.map(({ message, files }, index) => {
      const completed = message.images.filter(image => image.status === 'completed').length;
      const pending = message.images.filter(image => image.status === 'pending' || image.status === 'running').length;
      return <section key={message.id} id={'agent-resource-' + message.id} className="agent-file-batch">
        <header className="agent-file-batch-header"><Images size={15} /><h3>第 {index + 1} 轮{message.images.length ? '图片' : '文件'}</h3><span>{pending ? pending + ' 张生成中' : message.images.length ? completed + '/' + message.images.length + ' 张完成' : (files.length + (message.attachments?.length || 0)) + ' 个文件'}</span></header>
        {message.attachments?.map(attachment => <ChatAttachmentCard key={attachment.id} attachment={attachment} onPreview={onPreview} />)}
        {message.images.length > 0 && <AgentImageGrid images={message.images} onPreview={onPreview} />}
        {files.map(file => <a key={file.url} className="agent-file-link" href={file.url} download target="_blank" rel="noopener noreferrer"><FileText size={19} /><span title={file.name}>{file.name}</span><Download size={16} aria-hidden="true" /></a>)}
      </section>;
    })}
  </div>;
}
