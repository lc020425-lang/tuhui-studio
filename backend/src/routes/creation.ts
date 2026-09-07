import {Router,json} from 'express';
import {identityActor,requireUserPermission,userAuthMiddleware,UserAuthRequest} from '../middleware/auth';
import {asyncHandler} from '../utils/asyncHandler';
import {objectFields} from '../identity/types';
import {prisma} from '../utils/prisma';
import {createCreationService,CreationService} from '../creation/service';
import {createDefaultPlanningAdapter} from '../creation/planner';
import {createSamplesService} from '../samples/service';
import {sampleBatchesRouter} from './samples';
export function createCreationRouter(service:CreationService=createCreationService(prisma,createDefaultPlanningAdapter())) {
 const router=Router();router.use(userAuthMiddleware,requireUserPermission('canUseWorkspace'));
 router.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');res.vary('Authorization');next();});
 router.use(json({limit:'64kb',strict:true,inflate:false}));
 const samples=createSamplesService(prisma);
 router.use('/schemes/:id/samples',sampleBatchesRouter(samples));
 router.post('/schemes/:id/sample-selection',asyncHandler<UserAuthRequest>(async(req,res)=>res.json(await samples.select(identityActor(req),req.params.id,req.body))));
 router.post('/image-jobs/:jobId/reconcile',asyncHandler<UserAuthRequest>(async(req,res)=>res.json(await samples.reconcile(identityActor(req),req.params.jobId,req.body))));
 router.use((req,_res,next)=>{try{objectFields(req.query,req.method==='GET'&&/^\/schemes\/[^/]+\/plans$/.test(req.path)?['page','pageSize']:[]);next();}catch(error){next(error);}});
 router.get('/catalog',asyncHandler<UserAuthRequest>(async(req,res)=>res.json(await service.catalog(identityActor(req)))));
 router.get('/schemes/:id',asyncHandler<UserAuthRequest>(async(req,res)=>res.json(await service.get(identityActor(req),req.params.id))));
 router.put('/schemes/:id',asyncHandler<UserAuthRequest>(async(req,res)=>res.json(await service.save(identityActor(req),req.params.id,req.body))));
 router.post('/schemes/:id/plans',asyncHandler<UserAuthRequest>(async(req,res)=>res.json(await service.plan(identityActor(req),req.params.id,req.body))));
 router.get('/schemes/:id/plans',asyncHandler<UserAuthRequest>(async(req,res)=>res.json(await service.runs(identityActor(req),req.params.id,Number(req.query.page||1),Number(req.query.pageSize||10)))));
 router.get('/schemes/:id/plans/:runId',asyncHandler<UserAuthRequest>(async(req,res)=>res.json(await service.runDetail(identityActor(req),req.params.id,req.params.runId))));
 router.post('/schemes/:id/direction',asyncHandler<UserAuthRequest>(async(req,res)=>res.json(await service.select(identityActor(req),req.params.id,req.body))));
 return router;
}
