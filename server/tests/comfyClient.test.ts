import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ComfyClient,
  ComfyClientError,
  ComfySubmissionRejectedError,
  ComfySubmissionUnknownError,
} from '../src/render/comfyClient.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function mockFetch(responses: Array<Response | Error | ((input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>)>) {
  const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
  let index = 0;
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    calls.push({ input, init });
    const next = responses[index++];
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next(input, init);
    if (!next) throw new Error('unexpected fetch call');
    return next;
  };
  return { fetch, calls };
}

const workflow = { '1': { class_type: 'SaveImage', inputs: {} } };

test('uploads an image with a safe deterministic name and returns the Comfy input file', async () => {
  const mock = mockFetch([jsonResponse({ name: 'business-0.png', subfolder: '', type: 'input' })]);
  const client = new ComfyClient({ baseUrl: 'https://comfy.example', apiKey: 'secret-token', fetch: mock.fetch });
  const result = await client.uploadImage(new Uint8Array([1, 2, 3]), 'business-0.png');
  assert.deepEqual(result, { name: 'business-0.png', subfolder: '', type: 'input' });
  assert.equal(String(mock.calls[0].input), 'https://comfy.example/upload/image');
  assert.equal(mock.calls[0].init?.method, 'POST');
  const body = mock.calls[0].init?.body;
  assert(body instanceof FormData);
  assert.equal(body.get('overwrite'), 'true');
  const image = body.get('image');
  assert(image instanceof Blob);
  assert.equal((image as unknown as { name?: string }).name, 'business-0.png');
});

test('submits a prompt with client id and bearer auth and returns prompt id', async () => {
  const mock = mockFetch([jsonResponse({ prompt_id: 'prompt-123' })]);
  const client = new ComfyClient({
    baseUrl: 'https://comfy.example/api/',
    apiKey: 'secret-token',
    fetch: mock.fetch,
  });

  const result = await client.submitPrompt(workflow, 'client-abc');

  assert.deepEqual(result, { promptId: 'prompt-123' });
  assert.equal(mock.calls.length, 1);
  assert.equal(String(mock.calls[0].input), 'https://comfy.example/api/prompt');
  assert.equal(mock.calls[0].init?.method, 'POST');
  assert.equal(new Headers(mock.calls[0].init?.headers).get('authorization'), 'Bearer secret-token');
  assert.deepEqual(JSON.parse(String(mock.calls[0].init?.body)), { prompt: workflow, client_id: 'client-abc' });
  assert.doesNotMatch(String(mock.calls[0].input), /secret-token/);
});

test('rejects a 4xx prompt response with a typed rejected error and does not retry', async () => {
  const mock = mockFetch([jsonResponse({ error: 'bad workflow' }, 400)]);
  const client = new ComfyClient({ baseUrl: 'https://comfy.example', fetch: mock.fetch });

  await assert.rejects(client.submitPrompt(workflow), (error: unknown) => {
    assert(error instanceof ComfySubmissionRejectedError);
    assert(error instanceof ComfyClientError);
    assert.equal(error.code, 'rejected');
    assert.equal(error.status, 400);
    return true;
  });
  assert.equal(mock.calls.length, 1);
});

test('maps 5xx prompt responses to unknown submission without retrying', async () => {
  const mock = mockFetch([jsonResponse({ error: 'busy' }, 503)]);
  const client = new ComfyClient({ baseUrl: 'https://comfy.example', fetch: mock.fetch });

  await assert.rejects(client.submitPrompt(workflow), (error: unknown) => {
    assert(error instanceof ComfySubmissionUnknownError);
    assert.equal(error.code, 'unknown_submission');
    assert.equal(error.status, 503);
    return true;
  });
  assert.equal(mock.calls.length, 1);
});

test('maps network failures, timeouts, and missing prompt ids to unknown submission', async () => {
  for (const response of [new Error('socket failed'), jsonResponse({}), jsonResponse({ prompt_id: '' })]) {
    const mock = mockFetch([response]);
    const client = new ComfyClient({ baseUrl: 'https://comfy.example', fetch: mock.fetch, timeoutMs: 20 });
    await assert.rejects(client.submitPrompt(workflow), (error: unknown) => {
      assert(error instanceof ComfySubmissionUnknownError);
      assert.equal(error.code, 'unknown_submission');
      return true;
    });
    assert.equal(mock.calls.length, 1);
  }

  const timeoutMock = mockFetch([async (_input, init) => {
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    assert.equal(init?.signal?.aborted, true);
    throw new DOMException('timed out', 'AbortError');
  }]);
  const timeoutClient = new ComfyClient({ baseUrl: 'https://comfy.example', fetch: timeoutMock.fetch, timeoutMs: 5 });
  await assert.rejects(timeoutClient.submitPrompt(workflow), (error: unknown) => {
    assert(error instanceof ComfySubmissionUnknownError);
    return true;
  });
  assert.equal(timeoutMock.calls.length, 1);
});

test('rejects malformed prompt ids returned by ComfyUI before exposing them', async () => {
  const mock = mockFetch([jsonResponse({ prompt_id: '../server-secret' })]);
  const client = new ComfyClient({ baseUrl: 'https://comfy.example', fetch: mock.fetch });

  await assert.rejects(client.submitPrompt(workflow), (error: unknown) => {
    assert(error instanceof ComfySubmissionUnknownError);
    assert.equal(error.code, 'unknown_submission');
    return true;
  });
});

test('returns history status and preserves the ComfyUI history payload', async () => {
  const history = {
    'prompt-123': {
      status: { status_str: 'success', completed: true, messages: [['execution_success', {}]] },
      outputs: { '9': { images: [{ filename: 'result.png', subfolder: 'out', type: 'output' }] } },
    },
  };
  const mock = mockFetch([jsonResponse(history)]);
  const client = new ComfyClient({ baseUrl: 'https://comfy.example', fetch: mock.fetch });

  assert.deepEqual(await client.getHistory('prompt-123'), history['prompt-123']);
  assert.equal(String(mock.calls[0].input), 'https://comfy.example/history/prompt-123');
});

test('returns queue data and classifies server failures as temporary', async () => {
  const queue = { queue_running: [['1', 'prompt-1']], queue_pending: [], exec_info: { queue_remaining: 1 } };
  const successMock = mockFetch([jsonResponse(queue)]);
  const client = new ComfyClient({ baseUrl: 'https://comfy.example', fetch: successMock.fetch });
  assert.deepEqual(await client.getQueue(), queue);

  const failureMock = mockFetch([jsonResponse({ error: 'busy' }, 502)]);
  const failureClient = new ComfyClient({ baseUrl: 'https://comfy.example', fetch: failureMock.fetch });
  await assert.rejects(failureClient.getQueue(), (error: unknown) => {
    assert(error instanceof ComfyClientError);
    assert.equal(error.code, 'temporary');
    assert.equal(error.status, 502);
    return true;
  });
});

test('downloads view bytes with MIME and file information', async () => {
  const bytes = new Uint8Array([137, 80, 78, 71]);
  const mock = mockFetch([new Response(bytes, { status: 200, headers: { 'content-type': 'image/png; charset=binary' } })]);
  const client = new ComfyClient({ baseUrl: 'https://comfy.example', fetch: mock.fetch });

  const result = await client.getView('result final.png', 'nested/output', 'output');

  assert.deepEqual(result.bytes, bytes);
  assert.equal(result.mimeType, 'image/png');
  assert.deepEqual(result.file, { filename: 'result final.png', subfolder: 'nested/output', type: 'output' });
  assert.equal(String(mock.calls[0].input), 'https://comfy.example/view?filename=result+final.png&subfolder=nested%2Foutput&type=output');
});

test('never exposes the API key in request URLs or error messages', async () => {
  const secret = 'very-secret-key';
  const mock = mockFetch([jsonResponse({ message: 'nope' }, 401)]);
  const client = new ComfyClient({ baseUrl: 'https://comfy.example', apiKey: secret, fetch: mock.fetch });

  await assert.rejects(client.getQueue(), (error: unknown) => {
    assert(error instanceof Error);
    assert.doesNotMatch(error.message, new RegExp(secret));
    return true;
  });
  assert.doesNotMatch(String(mock.calls[0].input), new RegExp(secret));
  assert.equal(new Headers(mock.calls[0].init?.headers).get('authorization'), `Bearer ${secret}`);
});

test('rejects unsafe prompt and view parameters before making a request', async () => {
  const mock = mockFetch([jsonResponse({})]);
  const client = new ComfyClient({ baseUrl: 'https://comfy.example', fetch: mock.fetch });

  for (const operation of [
    () => client.getHistory('../prompt'),
    () => client.getHistory('prompt/secret'),
    () => client.getView('../result.png'),
    () => client.getView('result.png', '../outside'),
    () => client.getView('result.png', 'safe', 'output&x=1'),
  ]) {
    await assert.rejects(operation(), (error: unknown) => {
      assert(error instanceof ComfyClientError);
      assert.equal(error.code, 'invalid_request');
      return true;
    });
  }
  assert.equal(mock.calls.length, 0);
});

test('honors a caller AbortSignal for non submission requests', async () => {
  const controller = new AbortController();
  const mock = mockFetch([async (_input, init) => {
    await new Promise<void>((resolve) => {
      init?.signal?.addEventListener('abort', () => resolve(), { once: true });
    });
    throw new DOMException('aborted', 'AbortError');
  }]);
  const client = new ComfyClient({ baseUrl: 'https://comfy.example', fetch: mock.fetch, timeoutMs: 5000 });
  const request = client.getQueue({ signal: controller.signal });
  controller.abort();

  await assert.rejects(request, (error: unknown) => {
    assert(error instanceof ComfyClientError);
    assert.equal(error.code, 'unavailable');
    return true;
  });
});
