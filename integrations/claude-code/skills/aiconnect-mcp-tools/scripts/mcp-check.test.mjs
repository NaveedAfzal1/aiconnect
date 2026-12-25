// The check of an MCP server, run as a site owner runs it, against a server whose one tool refuses the sample call.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./mcp-check.mjs', import.meta.url));

const TOOL = {
  name: 'list_events',
  description: 'Lists the events that take place on the day the visitor names.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object',
    properties: { day: { type: 'string', format: 'date', maxLength: 10, description: 'The day, as 2027-01-15' } },
    required: ['day'],
  },
};

const RESULTS = {
  'tools/list': { tools: [TOOL] },
  'tools/call': { content: [{ type: 'text', text: 'day is not a date' }], isError: true },
};

test('a tool that refuses the sample arguments reads as not tested, and the check asks for --calls', async (t) => {
  const server = createServer(async (request, response) => {
    const { id, method } = JSON.parse((await request.toArray()).join(''));
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ jsonrpc: '2.0', id, result: RESULTS[method] ?? {} }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const { code, stdout } = await new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, '--url', url], (error, output) => {
      resolve({ code: error?.code ?? 0, stdout: output });
    });
  });
  assert.match(stdout, /^NOT TESTED {2}list_events .*\n.*day is not a date\n.*pass --calls/m);
  assert.equal(code, 1);
});
