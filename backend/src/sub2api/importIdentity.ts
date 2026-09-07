import {createHash} from 'node:crypto';
export const importProtocols:Record<string,readonly string[]>={language:['openai-messages','openai-completions','anthropic-messages','google-gemini'],image:['openai-images','openai-chat'],video:['agnes-video','grok-video']};
export function importedProviderId(baseUrl:string,groupId:number,model:string,group:string,protocol:string){
 return 'custom-'+createHash('sha256').update(JSON.stringify(['sub2api-catalog',baseUrl,groupId,model,group,protocol])).digest('hex').slice(0,24);
}
