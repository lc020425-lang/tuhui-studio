import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';

describe('runtime summary privacy at the real HTTP boundary', () => {
  it('does not expose internal queue counts to an anonymous request', async () => {
    const response = await request(createApp()).get('/api/runtime-status');
    expect(response.status).toBe(401);
    expect(response.body).not.toHaveProperty('active');
    expect(response.body).not.toHaveProperty('queued');
  });
  it('rejects an invalid token rather than returning queue statistics', async () => {
    const response = await request(createApp()).get('/api/runtime-status').set('Authorization', 'Bearer invalid.fixture.token');
    expect(response.status).toBe(401);
    expect(response.body).not.toHaveProperty('active');
  });
});
