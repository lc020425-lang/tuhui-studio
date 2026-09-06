import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
vi.hoisted(async()=>{(await import('./databaseFixture')).allocateDatabaseFixture();});
import request from 'supertest';
import {prisma} from '../src/utils/prisma';
import {createApp} from '../src/app';
import {accountSession} from '../src/identity/session';
const app=createApp();let token:string;
beforeAll(async()=>{const user=await prisma.user.create({data:{username:'creation-route-fixture',password:'not-a-login',roles:{create:{role:'operator'}}},include:{roles:true}});token=accountSession(user).token;});
afterAll(()=>prisma.$disconnect());
describe('real application authoritative creation route',()=>{
 it('requires actual authentication instead of falling through to API-not-found',async()=>{expect((await request(app).get('/api/creation/catalog')).status).toBe(401);});
 it('reports missing planning configuration honestly without contacting an upstream',async()=>{const response=await request(app).get('/api/creation/catalog').auth(token,{type:'bearer'});expect(response.status).toBe(200);expect(response.body.models).toEqual([]);expect(response.body.configured).toBe(false);});
});
