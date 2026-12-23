// The check of a site's MCP server, run as a site owner runs it, against a small server that refuses arguments its
// schema does not allow, as the servers of the MCP SDKs do before a tool runs.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { smallestArguments } from './smallestArguments.mjs';

const SCRIPT = fileURLToPath(new URL('./mcp-check.mjs', import.meta.url));

const requires = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });
const argumentsOf = (properties, rest = {}) => smallestArguments({ inputSchema: { ...requires(properties), ...rest } });

// Runs the check on a server of one tool, `check_table`, that refuses a call whose arguments `accepts` does not take.
async function checkOf(inputSchema, accepts) {
  const received = [];
  const tool = { name: 'check_table', description: 'Lists the free times of the cafe on one day for a party.',
    annotations: { readOnlyHint: true }, inputSchema };
  const answer = ({ method, params }) => {
    if (method !== 'tools/call') {
      return method === 'tools/list' ? { tools: [tool] } : {};
    }
    received.push(params.arguments);
    const ok = accepts(params.arguments);
    return { content: [{ type: 'text', text: ok ? '["19:30"]' : 'Input validation error' }], isError: !ok };
  };
  const server = createServer(async (request, response) => {
    const message = JSON.parse((await request.toArray()).join(''));
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: answer(message) }));
  });
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    return await new Promise((resolve) => {
      execFile(process.execPath, [SCRIPT, '--url', url], (error, stdout) => {
        resolve({ code: error?.code ?? 0, stdout, received });
      });
    });
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

const PARTY = requires({ adults: { type: 'integer', minimum: 1, maximum: 8, description: 'How many adults come' } });

test('a tool that requires a date and an object runs, where the server refused the text sent for each', async () => {
  const { code, stdout, received } = await checkOf(requires({
    day: { type: 'string', format: 'date', maxLength: 10, description: 'The day of the visit' },
    party: { ...PARTY, description: 'Who comes to the table' },
  }), ({ day, party }) => /^\d{4}-\d\d-\d\d$/.test(day) && Number.isInteger(party.adults));
  assert.deepEqual(received, [{ day: '2026-01-15', party: { adults: 1 } }]);
  assert.match(stdout, /PASS {2}check_table .* results, /);
  assert.equal(code, 0);
});

test('a tool with a field no value can be made for gets no call, and the check fails with its name', async () => {
  const { code, stdout, received } = await checkOf(requires({
    code: { type: 'string', maxLength: 6, pattern: '^[A-Z]{2}\\d{4}$', description: 'The booking code' },
  }), () => false);
  assert.deepEqual(received, []);
  assert.match(stdout, /FAIL {2}check_table was not called: code takes the pattern .*--calls/);
  assert.equal(code, 1);
});

test('a reference, an allOf and a nullable choice read as the schema they lead to', () => {
  const party = { $ref: '#/$defs/Party' };
  assert.deepEqual(argumentsOf({
    party,
    described: { allOf: [party], description: 'Who comes' },
    both: { allOf: [party, requires({ name: { type: 'string' } })] },
    optional: { anyOf: [{ type: 'null' }, party] },
    either: { oneOf: [{ type: 'string', pattern: '^[0-9]+$' }, { type: 'boolean' }] },
    listed: { type: ['null', 'integer'] },
  }, { $defs: { Party: PARTY } }), {
    party: { adults: 1 }, described: { adults: 1 }, both: { adults: 1, name: 'test' }, optional: { adults: 1 },
    either: false, listed: 1,
  });
});

test('a value the schema names is taken as it is', () => {
  assert.deepEqual(argumentsOf({
    kind: { const: 'table' },
    room: { type: 'string', enum: ['garden', 'hall'] },
    code: { type: 'string', pattern: '^[A-Z]{2}$', examples: ['AB'] },
    seats: { type: 'integer', default: 2 },
    note: { type: 'string', default: '' },
  }), { kind: 'table', room: 'garden', code: 'AB', seats: 2, note: '' });
});

test('a text, a number and a list stay within the bounds of their schema', () => {
  assert.deepEqual(argumentsOf({
    long: { type: 'string', minLength: 6 },
    short: { type: 'string', maxLength: 2 },
    email: { type: 'string', format: 'email', pattern: '^[^@]+@[^@]+\\.[a-z]+$' },
    zoned: { type: 'string', format: 'time' },
    plain: { type: 'string', pattern: '^\\d\\d:\\d\\d:\\d\\d$' },
    zero: { type: 'integer', minimum: 0 },
    above: { type: 'integer', exclusiveMinimum: 4 },
    below: { type: 'integer', maximum: -3 },
    dozen: { type: 'integer', minimum: 5, multipleOf: 12 },
    share: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1 },
    none: { type: 'array', items: { type: 'string' } },
    two: { type: 'array', minItems: 2, items: { type: 'boolean' } },
  }), {
    long: 'testte', short: 'te', email: 'visitor@site.example', zoned: '10:00:00Z', plain: '10:00:00',
    zero: 0, above: 5, below: -3, dozen: 12, share: 0.5, none: [], two: [false, false],
  });
});

test('a schema that requires itself, and a reference that leads nowhere, name their field', () => {
  assert.throws(() => argumentsOf({ node: { $ref: '#/$defs/Node' } },
    { $defs: { Node: requires({ next: { $ref: '#/$defs/Node' } }) } }), /^NoSampleError: node\.next.* requires itself$/);
  assert.throws(() => argumentsOf({ party: { $ref: '#/$defs/Missing' } }),
    /^NoSampleError: party refers to #\/\$defs\/Missing/);
});

test('a tool with no input schema, or with no required field, gets no arguments', () => {
  assert.deepEqual(smallestArguments({}), {});
  assert.deepEqual(smallestArguments({ inputSchema: requires({ city: { type: 'string' } }, []) }), {});
});
