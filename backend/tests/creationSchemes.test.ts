import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCreationSchemeService, SchemeDatabase } from '../src/services/creationSchemes';
const scheme={findMany:vi.fn(),findUnique:vi.fn(),create:vi.fn(),updateMany:vi.fn()};
const project={findUnique:vi.fn()};const platform={findUnique:vi.fn()};
const db={creationScheme:scheme,productProject:project,commercePlatform:platform,$transaction:(fn:any)=>fn({creationScheme:scheme,productProject:project,commercePlatform:platform})} as SchemeDatabase;
const service=createCreationSchemeService(db);const owner='owner';
const projectRow={id:'p',ownerId:owner,visibility:'internal',archivedAt:null};
const row={id:'s',projectId:'p',platformId:'x',name:'A',ownerId:owner,createdById:owner,visibility:'inherit',stage:'directions',revision:1,requirements:'r',draft:'{}',archivedAt:null,createdAt:new Date(),updatedAt:new Date(),project:projectRow};
beforeEach(()=>{vi.resetAllMocks();project.findUnique.mockResolvedValue(projectRow);platform.findUnique.mockResolvedValue({id:'x',isActive:true});scheme.findUnique.mockResolvedValue(row);});
describe('creation scheme persistence',()=>{
 it('persists the requested first stage instead of resetting to requirements',async()=>{scheme.create.mockResolvedValue(row);await service.create({userId:owner},{projectId:'p',platformId:'x',name:'A',stage:'directions',draft:{directions:[1]}});expect(scheme.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({stage:'directions',ownerId:owner,createdById:owner,draft:'{"directions":[1]}'})}));});
 it('ignores forged ownership and requires an active platform',async()=>{platform.findUnique.mockResolvedValue({id:'x',isActive:false});await expect(service.create({userId:owner},{projectId:'p',platformId:'x',name:'A',ownerId:'other'})).rejects.toThrow('active platform');expect(scheme.create).not.toHaveBeenCalled();});
 it('conceals private projects during creation',async()=>{project.findUnique.mockResolvedValue({...projectRow,ownerId:'other',visibility:'private'});await expect(service.create({userId:owner},{projectId:'p',platformId:'x',name:'A'})).rejects.toThrow('not found');});
 it('filters scheme lists before returning rows',async()=>{scheme.findMany.mockResolvedValue([]);await service.list({userId:owner},'p');expect(scheme.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({projectId:'p',archivedAt:null,OR:expect.any(Array)})}));});
 it('uses revision and owner conditions for updates',async()=>{scheme.updateMany.mockResolvedValue({count:1});await service.update({userId:owner},'s',{revision:1,name:'A',visibility:'inherit',stage:'samples',requirements:'r',draft:{}});expect(scheme.updateMany).toHaveBeenCalledWith({where:{id:'s',revision:1,ownerId:owner,archivedAt:null},data:expect.objectContaining({stage:'samples',revision:{increment:1}})});});
 it('rejects stale changes and invalid stages',async()=>{scheme.updateMany.mockResolvedValue({count:0});await expect(service.update({userId:owner},'s',{revision:1,name:'A',visibility:'inherit',stage:'samples',draft:{}})).rejects.toThrow('changed');await expect(service.update({userId:owner},'s',{revision:1,name:'A',visibility:'inherit',stage:'skipped',draft:{}})).rejects.toThrow('stage');});
});
