import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

function app() {
  const server = express();
  server.use(express.urlencoded({ extended: false, limit: '64kb', parameterLimit: 100 }));
  server.get('/query', (req, res) => res.json(req.query));
  server.post('/form', (req, res) => res.json(req.body));
  server.use((error: any, _req: any, res: any, _next: any) => res.status(error.status || 500).json({ rejected: true }));
  return server;
}

describe('Express 4 parsing with the patched qs override', () => {
  it('preserves nested queries and repeated values', async () => {
    const response = await request(app()).get('/query?filters[tags][]=a&filters[tags][]=b&page=1');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ filters: { tags: ['a', 'b'] }, page: '1' });
  });
  it('preserves the application simple URL-encoded body parser', async () => {
    const response = await request(app()).post('/form').type('form').send('prompt=hello+world&model=test');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ prompt: 'hello world', model: 'test' });
  });
  it('still rejects bodies beyond the application parameter bound', async () => {
    const body = Array.from({ length: 101 }, (_, i) => `p${i}=x`).join('&');
    expect((await request(app()).post('/form').type('form').send(body)).status).toBe(413);
  });
});
