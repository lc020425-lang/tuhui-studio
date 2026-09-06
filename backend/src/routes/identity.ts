import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { authMiddleware, AuthRequest, identityActor } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { createIdentityService } from '../identity/service';
import { prisma } from '../utils/prisma';
export function createIdentityRouter() {
  const router=Router(); const service=createIdentityService(prisma);
  router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
  const invitationRateLimit=rateLimit({windowMs:15*60*1000,limit:30,standardHeaders:'draft-7',legacyHeaders:false,message:{error:'Too many invitation requests; try again later'}});
  router.post('/invitations/preview',invitationRateLimit,asyncHandler(async(req,res)=>res.json(await service.preview(req.body))));
  router.post('/invitations/accept',invitationRateLimit,asyncHandler(async(req,res)=>res.status(201).json(await service.accept(req.body))));
  router.use(authMiddleware);
  router.get('/members',asyncHandler<AuthRequest>(async(req,res)=>res.json(await service.members(identityActor(req),Number(req.query.page||1),Number(req.query.pageSize||30)))));
  router.patch('/members/:id',asyncHandler<AuthRequest>(async(req,res)=>res.json(await service.updateMember(identityActor(req),req.params.id,req.body))));
  router.get('/invitations',asyncHandler<AuthRequest>(async(req,res)=>res.json(await service.invitations(identityActor(req),Number(req.query.page||1),Number(req.query.pageSize||30)))));
  router.post('/invitations',asyncHandler<AuthRequest>(async(req,res)=>res.status(201).json(await service.invite(identityActor(req),req.body))));
  router.post('/invitations/:id/revoke',asyncHandler<AuthRequest>(async(req,res)=>res.json(await service.revoke(identityActor(req),req.params.id))));
  router.get('/handoff-candidates',asyncHandler<AuthRequest>(async(req,res)=>res.json(await service.candidates(identityActor(req),req.query))));
  router.post('/handoffs',asyncHandler<AuthRequest>(async(req,res)=>res.json(await service.handoff(identityActor(req),req.body))));
  router.get('/events',asyncHandler<AuthRequest>(async(req,res)=>res.json(await service.events(identityActor(req),Number(req.query.page||1),Number(req.query.pageSize||30)))));
  return router;
}
