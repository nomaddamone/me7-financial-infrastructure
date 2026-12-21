import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CrossOrder } from '../src/core/cross.ts';
import { CrossPairOff, fetchCrossQuote } from '../src/net/cross.ts';
import { CROSS } from '../src/net/endpoints.ts';

const order: CrossOrder = { origin: CROSS.origin, destination: CROSS.destination, recipient: 'TD2hoY84YjjaDKLgP2qzbpZwELEvhSwjsq', refundTo: '0x2191AAdA5B32A6A76a0D945B4C16b62ef34Ec5F8', amountOut: 22_750_000n, slippageBps: CROSS.slippageBps, deadline: Date.now() + CROSS.lifetime };
const answers = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })));

afterEach(() => vi.unstubAllGlobals());

describe('asking the crossing service', () => {
  it('tells a direction the service has closed apart from a service that is silent or wrong', async () => {
    // The service's own words on 2026-12-21, when it took nothing into Tron.
    answers(400, { message: 'Quoting for this pair is not available', correlationId: 'x', path: '/v0/quote' });
    await expect(fetchCrossQuote('https://cross', order, true, CROSS)).rejects.toBeInstanceOf(CrossPairOff);

    // Any other refusal, and an answer with nothing in it, stay what they were: no quote.
    answers(400, { message: 'Amount is too low' });
    const low = await fetchCrossQuote('https://cross', order, true, CROSS).catch((e: unknown) => e);
    expect(low).toBeInstanceOf(Error);
    expect(low).not.toBeInstanceOf(CrossPairOff);
    answers(200, {});
    expect(await fetchCrossQuote('https://cross', order, true, CROSS).catch((e: unknown) => e)).not.toBeInstanceOf(CrossPairOff);
  });
});
