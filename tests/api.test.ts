import test from 'node:test';
import assert from 'node:assert/strict';
import { POST } from '../app/api/scan-receipt/route';
import { MAX_SCAN_BYTES } from '../src/scan-contract';

test('receipt route verifies login and whitelist, uses Gemini structured output, and never writes images', async (suite) => {
  const originalFetch = globalThis.fetch;
  const env = { ...process.env };
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://scan-test.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'public-test-key';
  process.env.GEMINI_API_KEY = 'server-only-test-secret';
  delete process.env.GEMINI_MODEL;
  let auth = true,
    rate = false,
    calls: string[] = [];
  let output: Record<string, unknown> = {
    category: 'Transfer',
    amount: 102500,
    is_transfer: true,
    from_bank: 'BCA',
    to_bank: 'Mandiri',
    notes: 'Biaya admin Rp2.500',
  };
  let modelReply: (() => Response) | undefined;
  let sentPrompt = '';
  const png = new Uint8Array(64);
  png.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const request = (body: Uint8Array = png, headers: Record<string, string> = {}) =>
    new Request('http://localhost/api/scan-receipt', {
      method: 'POST',
      headers: {
        authorization: 'Bearer verified-test-token',
        'content-type': 'image/png',
        ...headers,
      },
      body,
    });
  globalThis.fetch = async (input, options) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    if (url.endsWith('/auth/v1/user'))
      return Response.json(
        auth
          ? { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'a@example.com' }
          : { message: 'Invalid token' },
        { status: auth ? 200 : 401 },
      );
    if (url.endsWith('/rest/v1/rpc/reserve_receipt_scan')) {
      assert.equal(String(options?.body), '{}');
      return rate
        ? Response.json({ code: '54000', message: 'Batas pembacaan' }, { status: 400 })
        : new Response(null, { status: 204 });
    }
    assert.match(
      url,
      /generativelanguage\.googleapis\.com\/.*models\/gemini-3\.5-flash-lite:generateContent/,
    );
    const body = JSON.parse(String(options?.body));
    sentPrompt = body.contents[0].parts[0].text;
    assert.equal(body.contents[0].parts[1].inlineData.mimeType, 'image/png');
    assert.equal(body.contents[0].parts[1].inlineData.data, Buffer.from(png).toString('base64'));
    assert.equal(body.generationConfig.responseMimeType, 'application/json');
    assert.equal(body.generationConfig.temperature, undefined);
    assert.deepEqual(body.generationConfig.thinkingConfig, { thinkingLevel: 'MINIMAL' });
    assert.deepEqual(body.generationConfig.responseSchema.properties.category.enum, [
      'Makan',
      'Belanja',
      'Pendidikan',
      'Transportasi',
      'Tagihan',
      'Transfer',
      'Lainnya',
    ]);
    if (modelReply) return modelReply();
    return Response.json({
      candidates: [
        {
          content: { parts: [{ text: JSON.stringify(output) }], role: 'model' },
          finishReason: 'STOP',
        },
      ],
    });
  };
  try {
    await suite.test('no token and unverified token cannot spend model quota', async () => {
      calls = [];
      assert.equal((await POST(request(png, { authorization: '' }))).status, 401);
      assert.equal(calls.length, 0);
      auth = false;
      assert.equal((await POST(request())).status, 401);
      assert.equal(calls.length, 1);
      auth = true;
    });
    await suite.test(
      'invalid MIME, oversize and disguised files are rejected before inference',
      async () => {
        for (const req of [
          request(png, { 'content-type': 'text/html' }),
          request(png, { 'content-length': String(MAX_SCAN_BYTES + 1) }),
          request(new TextEncoder().encode('<svg onload="evil()"></svg>')),
        ]) {
          calls = [];
          assert.ok([413, 415].includes((await POST(req)).status));
          assert.equal(calls.length, 1);
        }
        calls = [];
        assert.equal((await POST(request(new Uint8Array(MAX_SCAN_BYTES + 1)))).status, 413);
        assert.equal(calls.length, 1);
      },
    );
    await suite.test(
      'database quota check cannot be bypassed by a different serverless instance',
      async () => {
        rate = true;
        calls = [];
        assert.equal((await POST(request())).status, 429);
        assert.equal(calls.length, 2);
        rate = false;
      },
    );
    await suite.test(
      'official SDK receives only the in-memory image and constrained schema',
      async () => {
        calls = [];
        const response = await POST(request());
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await response.json(), output);
        assert.equal(calls.length, 3);
        assert.ok(!calls.some((url) => /storage\/|\/transactions|\/wallets/.test(url)));
      },
    );
    await suite.test(
      'prompt distinguishes payment evidence from internal movement and unpaid totals',
      async () => {
        modelReply = undefined;
        await POST(request());
        for (const rule of [
          /QRIS.*expense/i,
          /wifi.*Tagihan/i,
          /internal.*confirm/i,
          /pending.*checkout.*hold/i,
          /cropped.*0/i,
          /discount.*coins.*shipping/i,
          /balance.*never/i,
          /fee.*once/i,
        ])
          assert.match(sentPrompt, rule);
      },
    );
    await suite.test('Gemini HTTP failures have sanitized actionable classifications', async () => {
      for (const [upstream, status, code] of [
        [400, 502, 'SCAN_UPSTREAM'],
        [401, 503, 'SCAN_UPSTREAM_AUTH'],
        [403, 503, 'SCAN_UPSTREAM_AUTH'],
        [429, 429, 'SCAN_UPSTREAM_QUOTA'],
        [500, 502, 'SCAN_UPSTREAM'],
        [503, 502, 'SCAN_UPSTREAM'],
        [504, 504, 'SCAN_TIMEOUT'],
      ] as const) {
        modelReply = () =>
          Response.json(
            { error: { code: upstream, message: 'PRIVATE-UPSTREAM-DETAIL', status: 'UNKNOWN' } },
            { status: upstream },
          );
        const response = await POST(request());
        assert.equal(response.status, status);
        const body = await response.json();
        assert.equal(body.code, code);
        assert.equal(typeof body.error, 'string');
        assert.ok(!JSON.stringify(body).includes('PRIVATE-UPSTREAM-DETAIL'));
        assert.equal(response.headers.get('cache-control'), 'no-store');
      }
      modelReply = undefined;
    });
    await suite.test(
      'transport failures are distinct from unreadable model responses',
      async () => {
        for (const [error, status, code] of [
          [new DOMException('PRIVATE', 'TimeoutError'), 504, 'SCAN_TIMEOUT'],
          [new TypeError('fetch failed PRIVATE'), 502, 'SCAN_NETWORK'],
        ] as const) {
          modelReply = () => {
            throw error;
          };
          const response = await POST(request());
          assert.equal(response.status, status);
          assert.equal((await response.json()).code, code);
        }
        for (const reply of [
          {},
          { candidates: [{ content: { parts: [{ text: 'not JSON PRIVATE' }] } }] },
          { promptFeedback: { blockReason: 'SAFETY' } },
        ]) {
          modelReply = () => Response.json(reply);
          const response = await POST(request());
          assert.equal(response.status, 422);
          const body = await response.json();
          assert.equal(body.code, 'SCAN_UNREADABLE');
          assert.ok(!JSON.stringify(body).includes('PRIVATE'));
        }
        modelReply = undefined;
      },
    );
    await suite.test(
      'unreadable or inconsistent model output never becomes a financial record',
      async () => {
        output = { ...output, amount: 0 };
        assert.equal((await POST(request())).status, 422);
        output = { ...output, amount: 10000, category: 'Makan' };
        assert.equal((await POST(request())).status, 422);
        output = { ...output, category: 'Transfer', injected: 'unexpected' };
        assert.equal((await POST(request())).status, 422);
      },
    );
    await suite.test(
      'invalid GEMINI_MODEL override fails closed before contacting auth or model',
      async () => {
        process.env.GEMINI_MODEL = '../bad-model-path';
        calls = [];
        const res = await POST(request());
        assert.equal(res.status, 503);
        assert.equal((await res.json()).code, 'SCAN_MODEL_UNAVAILABLE');
        assert.equal(calls.length, 0);
        delete process.env.GEMINI_MODEL;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of [
      'NEXT_PUBLIC_SUPABASE_URL',
      'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
      'GEMINI_API_KEY',
      'GEMINI_MODEL',
    ])
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
  }
});
