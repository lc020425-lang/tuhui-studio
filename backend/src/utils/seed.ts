import bcrypt from 'bcryptjs';
import { prisma } from './prisma';
import { logger } from './logger';
import { environment } from '../config/environment';
import { identityWrite } from '../identity/transaction';
import { validatePassword, validateUsername } from '../identity/types';
const DEFAULT_ADMIN_PASSWORD = 'admin123456';
export async function seedAdmin():Promise<void> {
  // Credentials initialize a completely empty installation ONCE. Existing members
  // and legacy administrators are never joined, reactivated, or password-synced.
  await identityWrite(prisma,async tx=>{
    const [users,legacy]=await Promise.all([tx.user.count(),tx.admin.count()]);
    if(users || legacy) {
      if(!await tx.user.count({where:{isActive:true,roles:{some:{role:'admin'}}}})) logger.warn('No canonical administrator is mapped; explicit offline identity mapping is required. Existing accounts are unchanged.');
      return;
    }
    const username=validateUsername(process.env.ADMIN_USERNAME||'admin');
    const password=validatePassword(process.env.ADMIN_PASSWORD,true);
    const member=await tx.user.create({data:{username,password:await bcrypt.hash(password,12),isBootstrap:true,roles:{create:{role:'admin'}}}});
    await tx.identityEvent.create({data:{type:'account.bootstrapped',actorId:member.id,subjectId:member.id,detail:JSON.stringify({source:'empty-installation'})}});
    logger.info('Canonical administrator initialized for an empty installation');
  });
  const defaults = [
    { key: 'site_name', value: 'AI Drawing Platform' },
    { key: 'site_desc', value: 'Explore AI-powered creativity' },
    { key: 'allow_public', value: 'true' },
    { key: 'max_daily_gen', value: '50' },
    { key: 'max_ai_concurrency', value: '4' },
    { key: 'default_provider', value: '' },
    { key: 'default_model', value: '' },
    { key: 'doubao_api_key', value: '' },
    { key: 'doubao_model', value: 'doubao-pro-32k' },
    { key: 'doubao_vision_model', value: '' },
    { key: 'doubao_base_url', value: 'https://ark.cn-beijing.volces.com/api/v3' },
    { key: 'text_model_api_key', value: '' },
    { key: 'text_model_id', value: 'doubao-pro-32k' },
    { key: 'text_model_ids', value: JSON.stringify(['doubao-pro-32k']) },
    { key: 'text_model_base_url', value: 'https://ark.cn-beijing.volces.com/api/v3' },
    { key: 'language_model_api_protocol', value: 'openai-messages' },
    { key: 'language_model_api_protocols', value: '{}' },
    { key: 'language_model_default_binding', value: '' },
    { key: 'multimodal_model_api_key', value: '' },
    { key: 'multimodal_model_id', value: '' },
    { key: 'multimodal_model_ids', value: '[]' },
    { key: 'multimodal_model_base_url', value: 'https://ark.cn-beijing.volces.com/api/v3' },
    { key: 'upload_dir', value: '' },
    { key: 'video_upload_dir', value: '' },
    { key: 'announcement_enabled', value: 'false' },
    { key: 'announcement_title', value: '' },
    { key: 'announcement_content', value: '' },
    { key: 'announcement_revision', value: '' },
  ];
  await prisma.$transaction(defaults.map(config => prisma.siteConfig.upsert({
    where: { key: config.key },
    update: {},
    create: config,
  })));
}


export async function assertProductionAdminSecurity():Promise<void> {
  if(!environment.isProduction)return;
  const admins=await prisma.user.findMany({where:{isActive:true,roles:{some:{role:'admin'}}},select:{password:true}});
  if(!admins.length) throw new Error('An explicitly mapped canonical administrator is required');
  for(const admin of admins) if(await bcrypt.compare(DEFAULT_ADMIN_PASSWORD,admin.password)) throw new Error('A canonical administrator still uses the default password');
}
