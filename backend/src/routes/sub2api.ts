import {Router} from 'express';
import {authMiddleware,AuthRequest,identityActor} from '../middleware/auth';
import {asyncHandler} from '../utils/asyncHandler';
import {objectFields} from '../identity/types';
import {prisma} from '../utils/prisma';
import {createSub2ApiCatalogService,Sub2ApiCatalogService} from '../sub2api/service';
import {createSub2ApiInvocationService} from '../sub2api/invocation';
export function createSub2ApiCatalogRouter(service:Sub2ApiCatalogService=createSub2ApiCatalogService(prisma)){
 const router=Router(),invocation=createSub2ApiInvocationService(prisma);router.use(authMiddleware);
 router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');res.vary('Authorization');try{objectFields(req.query,[]);next();}catch(error){next(error);}});
 router.get('/',asyncHandler<AuthRequest>(async(req,res)=>res.json(await service.get(identityActor(req)))));
 router.post('/sync',asyncHandler<AuthRequest>(async(req,res)=>res.json(await service.sync(identityActor(req),req.body))));
 router.post('/import',asyncHandler<AuthRequest>(async(req,res)=>res.json(await service.importModel(identityActor(req),req.body))));
 router.get('/invocation',asyncHandler<AuthRequest>(async(req,res)=>res.json(await invocation.get(identityActor(req)))));
 router.post('/invocation/candidates',asyncHandler<AuthRequest>(async(req,res)=>res.json(await invocation.candidates(identityActor(req),req.body))));
 router.post('/invocation/bind',asyncHandler<AuthRequest>(async(req,res)=>res.json(await invocation.bind(identityActor(req),req.body))));
 return router;
}
