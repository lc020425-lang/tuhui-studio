import {Router} from 'express';
import {objectFields} from '../identity/types';
import {UserAuthRequest,identityActor} from '../middleware/auth';
import {asyncHandler} from '../utils/asyncHandler';
import type {createSamplesService} from '../samples/service';
export function sampleBatchesRouter(service:ReturnType<typeof createSamplesService>){
 const router=Router({mergeParams:true});
 router.use((req,_res,next)=>{try{objectFields(req.query,req.method==='GET'&&req.path==='/'?['page']:[]);next();}catch(error){next(error);}});
 router.get('/',asyncHandler<UserAuthRequest>(async(req,res)=>res.json(await service.get(identityActor(req),req.params.id,req.query.page===undefined?1:Number(req.query.page)))));
 router.post('/',asyncHandler<UserAuthRequest>(async(req,res)=>res.status(202).json(await service.submit(identityActor(req),req.params.id,req.body))));
 router.get('/by-request/:key',asyncHandler<UserAuthRequest>(async(req,res)=>res.json(await service.byRequest(identityActor(req),req.params.id,req.params.key))));
 return router;
}
