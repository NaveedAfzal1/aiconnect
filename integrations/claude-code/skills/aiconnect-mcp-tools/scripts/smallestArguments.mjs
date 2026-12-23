// The arguments the check calls a tool with when no --calls file names any: every required field with the smallest
// value its schema allows. A server refuses a value its schema does not allow before the tool runs, and that refusal
// reads like the error a tool gives for a missing item, so a field no value can be made for is named in place of
// a call that would check nothing.

// The texts tried for each format, the first one the field's pattern takes. They are tried for a pattern alone too:
// zod writes a time with no zone as its pattern, with no format, since JSON Schema's own `time` asks for a zone.
const FORMAT_SAMPLES = {
  date: ['2026-01-15'],
  'date-time': ['2026-01-15T10:00:00Z', '2026-01-15T10:00:00'],
  time: ['10:00:00Z', '10:00:00'],
  email: ['visitor@site.example'],
  uri: ['https://site.example/'],
  uuid: ['3f2b8c1e-5d4a-4f6b-9c7d-1a2b3c4d5e6f'],
};

// Past this depth a schema is taken to require itself, which no value of finite size can satisfy.
const MAX_DEPTH = 16;

// A field no value can be made for: `path` names it, as in `party.adults`.
export class NoSampleError extends Error {
  constructor(path, reason) {
    super(`${path} ${reason}`);
    this.name = 'NoSampleError';
  }
}

// The schema a reference such as `#/$defs/Party` names within the tool's input schema.
function referenced(ref, { root, path }) {
  const keys = ref.split('/').slice(1).map((key) => key.replaceAll('~1', '/').replaceAll('~0', '~'));
  const schema = ref.startsWith('#') ? keys.reduce((inner, key) => inner?.[key], root) : undefined;
  if (schema === undefined) {
    throw new NoSampleError(path, `refers to ${ref}, which its schema does not hold`);
  }
  return schema;
}

function matches(pattern, text) {
  try {
    return new RegExp(pattern, 'u').test(text);
  } catch {
    // A pattern this engine cannot read, such as Python's `(?P<name>...)`, is left to the server.
    return true;
  }
}

function smallestText({ format, pattern, minLength = 0, maxLength }, path) {
  const samples = FORMAT_SAMPLES[format]
    ?? ['test'.padEnd(minLength, 'test').slice(0, maxLength), ...Object.values(FORMAT_SAMPLES).flat()];
  const text = samples.find((sample) => pattern === undefined || matches(pattern, sample));
  if (text === undefined) {
    throw new NoSampleError(path, `takes the pattern ${pattern}`);
  }
  return text;
}

// The minimum, or 1 where the schema sets none, moved inside an exclusive bound and onto a multiple.
function smallestNumber(schema, path) {
  const { type, minimum, exclusiveMinimum, maximum = Infinity, exclusiveMaximum = Infinity, multipleOf } = schema;
  const step = multipleOf ?? 1;
  const fits = (value) => value >= (minimum ?? -Infinity) && value > (exclusiveMinimum ?? -Infinity)
    && value <= maximum && value < exclusiveMaximum;
  const floor = Math.max(minimum ?? -Infinity, exclusiveMinimum ?? -Infinity);
  const ceiling = Math.min(maximum, exclusiveMaximum);
  const low = Number.isFinite(floor) ? floor : Math.min(1, ceiling);
  const onStep = Math.ceil(low / step) * step;
  const candidates = [onStep, onStep + step, onStep - step];
  if (type === 'number' && multipleOf === undefined) {
    candidates.unshift(low);
    candidates.push((low + ceiling) / 2);
  }
  const value = candidates.find(fits);
  if (value === undefined) {
    throw new NoSampleError(path, 'has bounds the check finds no number in');
  }
  return value;
}

// The value of the first choice one can be made for. Null comes last, since it tells little about the tool.
function firstChoice(choices, { root, path, depth }) {
  let refusal;
  for (const choice of [...choices].sort((a, b) => Number(a.type === 'null') - Number(b.type === 'null'))) {
    try {
      return smallestValue(choice, { root, path, depth });
    } catch (error) {
      if (!(error instanceof NoSampleError)) {
        throw error;
      }
      refusal ??= error;
    }
  }
  throw refusal ?? new NoSampleError(path, 'has no choice to take');
}

function smallestObject({ properties = {}, required = [] }, { root, path, depth }) {
  return Object.fromEntries(required.map((key) => (
    [key, smallestValue(properties[key], { root, path: path ? `${path}.${key}` : key, depth })])));
}

function smallestOfType(schema, at) {
  const types = [schema.type].flat();
  const type = types.find((name) => name !== 'null') ?? types[0];
  switch (type) {
    case 'integer':
    case 'number':
      return smallestNumber({ ...schema, type }, at.path);
    case 'boolean':
      return false;
    case 'null':
      return null;
    case 'array':
      return Array.from({ length: schema.minItems ?? 0 }, () => (
        smallestValue(schema.items, { ...at, path: `${at.path}[]` })));
    case 'object':
      return smallestObject(schema, at);
    default:
      return schema.properties ? smallestObject(schema, at) : smallestText(schema, at.path);
  }
}

// A value the schema names wins: its constant, its first enum value, its first example, then its default.
function smallestValue(schema, { root, path, depth }) {
  if (depth > MAX_DEPTH) {
    throw new NoSampleError(path, 'requires itself');
  }
  if (typeof schema !== 'object' || schema === null) {
    return 'test';
  }
  const named = [schema.const, schema.enum?.[0], schema.examples?.[0], schema.default]
    .find((value) => value !== undefined);
  if (named !== undefined) {
    return named;
  }
  const at = { root, path, depth: depth + 1 };
  const { $ref, allOf, ...own } = schema;
  if ($ref !== undefined) {
    return smallestValue({ ...referenced($ref, at), ...own }, at);
  }
  if (allOf?.length) {
    return smallestValue(allOf.length === 1 ? { ...allOf[0], ...own } : mergedParts(allOf, own, at), at);
  }
  const choices = schema.anyOf ?? schema.oneOf;
  return choices ? firstChoice(choices, at) : smallestOfType(schema, at);
}

// The parts of an `allOf` as one schema, with the fields and the required names of each.
function mergedParts(parts, own, at) {
  const read = [...parts, own].map((part) => (part.$ref === undefined ? part : referenced(part.$ref, at)));
  const merged = Object.assign({}, ...read);
  const properties = Object.assign({}, ...read.map((part) => part.properties));
  const required = [...new Set(read.flatMap((part) => part.required ?? []))];
  return Object.keys(properties).length ? { ...merged, properties, required } : merged;
}

/** The smallest arguments the tool's input schema allows. Throws a NoSampleError that names a field with none. */
export function smallestArguments({ inputSchema }) {
  const root = inputSchema ?? {};
  return smallestObject(root, { root, path: '', depth: 0 });
}
