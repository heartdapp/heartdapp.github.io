/**
 * Zero-dependency TypeScript validator for the Uniswap Token List v1 Schema
 * (`tokenlist.schema.json`, MIT License, Uniswap Labs).
 */

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

const ROOT_PROPERTIES = new Set([
  "name",
  "timestamp",
  "version",
  "tokens",
  "tokenMap",
  "keywords",
  "tags",
  "logoURI",
]);

const VERSION_PROPERTIES = new Set(["major", "minor", "patch"]);

const TAG_DEFINITION_PROPERTIES = new Set(["name", "description"]);

const TOKEN_INFO_PROPERTIES = new Set([
  "chainId",
  "address",
  "decimals",
  "name",
  "symbol",
  "logoURI",
  "tags",
  "extensions",
]);

const LIST_NAME_PATTERN = /^[\w ]+$/;
const KEYWORD_PATTERN = /^[\w ]+$/;
const TAG_IDENTIFIER_PATTERN = /^\w+$/;
const TAG_NAME_PATTERN = /^[ \w]+$/;
const TAG_DESCRIPTION_PATTERN = /^[ \w.,:]+$/;
const EXTENSION_IDENTIFIER_PATTERN = /^\w+$/;
const EVM_ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;
const TOKEN_NAME_PATTERN = /^[ \S]+$/;
const TOKEN_SYMBOL_PATTERN = /^\S+$/;

const ISO_DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:([Zz])|([+-])(\d{2}):(\d{2}))$/;

const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const URI_SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*$/;
const URI_USERINFO_PATTERN =
  /^(?:[A-Za-z0-9\-._~!$&'()*+,;=:]|%[0-9A-Fa-f]{2})*$/;
const URI_REG_NAME_PATTERN =
  /^(?:[A-Za-z0-9\-._~!$&'()*+,;=]|%[0-9A-Fa-f]{2})*$/;
const URI_IP_LITERAL_PATTERN =
  /^\[(?:[0-9A-Fa-f:.]+|[Vv][0-9A-Fa-f]+\.[A-Za-z0-9\-._~!$&'()*+,;=:]+)\]$/;
const URI_PORT_PATTERN = /^\d*$/;
const URI_PATH_PATTERN =
  /^(?:[A-Za-z0-9\-._~!$&'()*+,;=:@/]|%[0-9A-Fa-f]{2})*$/;
const URI_QUERY_OR_FRAGMENT_PATTERN =
  /^(?:[A-Za-z0-9\-._~!$&'()*+,;=:@/?]|%[0-9A-Fa-f]{2})*$/;

const MAX_TOKENS = 10_000;
const MAX_KEYWORDS = 20;
const MAX_ROOT_TAGS = 20;
const MAX_TOKEN_TAGS = 10;
const MAX_EXTENSION_PROPERTIES = 10;
const MAX_EXTENSION_OBJECT_NESTING = 2;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function charLength(value: string): number {
  return [...value].length;
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function isValidIsoDateTime(value: string): boolean {
  const match = ISO_DATE_TIME_PATTERN.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  if (month < 1 || month > 12) return false;
  const maxDay =
    month === 2 && isLeapYear(year) ? 29 : (DAYS_IN_MONTH[month] ?? 0);
  if (day < 1 || day > maxDay) return false;

  const isUtc = match[7] !== undefined;
  const tzSign = match[8] === "-" ? -1 : 1;
  const tzHour = isUtc ? 0 : Number(match[9]);
  const tzMinute = isUtc ? 0 : Number(match[10]);

  if (tzHour > 23 || tzMinute > 59) return false;
  if (hour > 23 || minute > 59 || second > 60) return false;

  if (second === 60) {
    // RFC 3339 leap second is only valid at 23:59 UTC.
    const totalUtcMinutes =
      (((hour * 60 + minute - tzSign * (tzHour * 60 + tzMinute)) % 1440) +
        1440) %
      1440;
    return totalUtcMinutes === 23 * 60 + 59;
  }

  return true;
}

function isValidUri(value: string): boolean {
  const colonIndex = value.indexOf(":");
  if (colonIndex <= 0) return false;

  const scheme = value.slice(0, colonIndex);
  if (!URI_SCHEME_PATTERN.test(scheme)) return false;

  let rest = value.slice(colonIndex + 1);

  const hashIndex = rest.indexOf("#");
  if (hashIndex !== -1) {
    const fragment = rest.slice(hashIndex + 1);
    if (!URI_QUERY_OR_FRAGMENT_PATTERN.test(fragment)) return false;
    rest = rest.slice(0, hashIndex);
  }

  const queryIndex = rest.indexOf("?");
  if (queryIndex !== -1) {
    const query = rest.slice(queryIndex + 1);
    if (!URI_QUERY_OR_FRAGMENT_PATTERN.test(query)) return false;
    rest = rest.slice(0, queryIndex);
  }

  if (rest.length === 0) return false;

  if (rest.startsWith("//")) {
    const afterSlashes = rest.slice(2);
    const slashIndex = afterSlashes.indexOf("/");
    const authority =
      slashIndex === -1 ? afterSlashes : afterSlashes.slice(0, slashIndex);
    const path = slashIndex === -1 ? "" : afterSlashes.slice(slashIndex);

    if (!URI_PATH_PATTERN.test(path)) return false;

    const atIndex = authority.lastIndexOf("@");
    const userinfo = atIndex === -1 ? undefined : authority.slice(0, atIndex);
    const hostPort = atIndex === -1 ? authority : authority.slice(atIndex + 1);

    if (userinfo !== undefined && !URI_USERINFO_PATTERN.test(userinfo)) {
      return false;
    }

    if (hostPort.startsWith("[")) {
      const closeBracket = hostPort.indexOf("]");
      if (closeBracket === -1) return false;
      const host = hostPort.slice(0, closeBracket + 1);
      const portPart = hostPort.slice(closeBracket + 1);
      if (!URI_IP_LITERAL_PATTERN.test(host)) return false;
      if (
        portPart.length > 0 &&
        (!portPart.startsWith(":") || !URI_PORT_PATTERN.test(portPart.slice(1)))
      ) {
        return false;
      }
    } else {
      const portColon = hostPort.lastIndexOf(":");
      const host = portColon === -1 ? hostPort : hostPort.slice(0, portColon);
      const port = portColon === -1 ? undefined : hostPort.slice(portColon + 1);

      if (!URI_REG_NAME_PATTERN.test(host)) return false;
      if (port !== undefined && !URI_PORT_PATTERN.test(port)) return false;
      if (host.length === 0 && scheme.toLowerCase() !== "file") return false;
      if (host.length === 0 && path.length === 0) return false;
    }
  } else if (!URI_PATH_PATTERN.test(rest)) {
    return false;
  }

  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

function checkUnknownProperties(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  errors: string[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      errors.push(`${path}: unknown property "${key}"`);
    }
  }
}

function validateString(
  value: unknown,
  path: string,
  options: {
    minLength?: number;
    maxLength?: number;
    pattern?: RegExp;
    patternDescription?: string;
  },
  errors: string[],
): void {
  if (typeof value !== "string") {
    errors.push(`${path}: must be a string`);
    return;
  }
  const len = charLength(value);
  if (options.minLength !== undefined && len < options.minLength) {
    errors.push(
      `${path}: must be at least ${options.minLength} character(s) (got ${len})`,
    );
  }
  if (options.maxLength !== undefined && len > options.maxLength) {
    errors.push(
      `${path}: must be at most ${options.maxLength} character(s) (got ${len})`,
    );
  }
  if (options.pattern !== undefined && !options.pattern.test(value)) {
    const desc = options.patternDescription ?? options.pattern.toString();
    errors.push(`${path}: must match ${desc}`);
  }
}

function validateInteger(
  value: unknown,
  path: string,
  options: { minimum?: number; maximum?: number },
  errors: string[],
): void {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    errors.push(`${path}: must be an integer`);
    return;
  }
  if (options.minimum !== undefined && value < options.minimum) {
    errors.push(`${path}: must be >= ${options.minimum} (got ${value})`);
  }
  if (options.maximum !== undefined && value > options.maximum) {
    errors.push(`${path}: must be <= ${options.maximum} (got ${value})`);
  }
}

function validateUri(value: unknown, path: string, errors: string[]): void {
  if (typeof value !== "string") {
    errors.push(`${path}: must be a string URI`);
    return;
  }
  if (!isValidUri(value)) {
    errors.push(`${path}: must be a valid URI`);
  }
}

function validateTagIdentifier(
  value: unknown,
  path: string,
  errors: string[],
): void {
  validateString(
    value,
    path,
    {
      minLength: 1,
      maxLength: 10,
      pattern: TAG_IDENTIFIER_PATTERN,
      patternDescription: "/^\\w+$/",
    },
    errors,
  );
}

function validateExtensionIdentifier(
  key: string,
  path: string,
  errors: string[],
): void {
  validateString(
    key,
    path,
    {
      minLength: 1,
      maxLength: 40,
      pattern: EXTENSION_IDENTIFIER_PATTERN,
      patternDescription: "/^\\w+$/",
    },
    errors,
  );
}

function validateExtensionPrimitive(
  value: unknown,
  path: string,
  errors: string[],
): boolean {
  if (value === null || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      errors.push(`${path}: number must be finite`);
    }
    return true;
  }
  if (typeof value === "string") {
    validateString(value, path, { minLength: 1, maxLength: 42 }, errors);
    return true;
  }
  return false;
}

function validateExtensionValue(
  value: unknown,
  path: string,
  remainingObjectDepth: number,
  errors: string[],
): void {
  if (validateExtensionPrimitive(value, path, errors)) {
    return;
  }
  if (isPlainObject(value)) {
    if (remainingObjectDepth <= 0) {
      errors.push(
        `${path}: exceeds maximum extension nesting depth (primitives only at this level)`,
      );
      return;
    }
    validateExtensionObject(value, path, remainingObjectDepth - 1, errors);
    return;
  }
  errors.push(
    remainingObjectDepth > 0
      ? `${path}: must be a string (1..42 chars), finite number, boolean, null, or plain object`
      : `${path}: must be a string (1..42 chars), finite number, boolean, or null`,
  );
}

function validateExtensionObject(
  value: unknown,
  path: string,
  remainingObjectDepth: number,
  errors: string[],
): void {
  if (!isPlainObject(value)) {
    errors.push(`${path}: must be a plain object`);
    return;
  }
  const keys = Object.keys(value);
  if (keys.length > MAX_EXTENSION_PROPERTIES) {
    errors.push(
      `${path}: must have at most ${MAX_EXTENSION_PROPERTIES} properties (got ${keys.length})`,
    );
  }
  for (const key of keys) {
    validateExtensionIdentifier(key, `${path} key "${key}"`, errors);
    validateExtensionValue(
      value[key],
      `${path}.${key}`,
      remainingObjectDepth,
      errors,
    );
  }
}

function validateVersion(value: unknown, path: string, errors: string[]): void {
  if (!isPlainObject(value)) {
    errors.push(`${path}: must be a plain object`);
    return;
  }
  checkUnknownProperties(value, VERSION_PROPERTIES, path, errors);

  for (const field of ["major", "minor", "patch"] as const) {
    if (!Object.hasOwn(value, field)) {
      errors.push(`${path}.${field}: is required`);
    } else {
      validateInteger(value[field], `${path}.${field}`, { minimum: 0 }, errors);
    }
  }
}

function validateTagDefinition(
  value: unknown,
  path: string,
  errors: string[],
): void {
  if (!isPlainObject(value)) {
    errors.push(`${path}: must be a plain object`);
    return;
  }
  checkUnknownProperties(value, TAG_DEFINITION_PROPERTIES, path, errors);

  if (!Object.hasOwn(value, "name")) {
    errors.push(`${path}.name: is required`);
  } else {
    validateString(
      value.name,
      `${path}.name`,
      {
        minLength: 1,
        maxLength: 20,
        pattern: TAG_NAME_PATTERN,
        patternDescription: "/^[ \\w]+$/",
      },
      errors,
    );
  }

  if (!Object.hasOwn(value, "description")) {
    errors.push(`${path}.description: is required`);
  } else {
    validateString(
      value.description,
      `${path}.description`,
      {
        minLength: 1,
        maxLength: 200,
        pattern: TAG_DESCRIPTION_PATTERN,
        patternDescription: "/^[ \\w.,:]+$/",
      },
      errors,
    );
  }
}

function validateTokenInfo(
  value: unknown,
  path: string,
  errors: string[],
): void {
  if (!isPlainObject(value)) {
    errors.push(`${path}: must be a plain object`);
    return;
  }
  checkUnknownProperties(value, TOKEN_INFO_PROPERTIES, path, errors);

  if (!Object.hasOwn(value, "chainId")) {
    errors.push(`${path}.chainId: is required`);
  } else {
    validateInteger(value.chainId, `${path}.chainId`, { minimum: 1 }, errors);
  }

  if (!Object.hasOwn(value, "address")) {
    errors.push(`${path}.address: is required`);
  } else {
    validateString(
      value.address,
      `${path}.address`,
      {
        pattern: EVM_ADDRESS_PATTERN,
        patternDescription: "/^0x[a-fA-F0-9]{40}$/",
      },
      errors,
    );
  }

  if (!Object.hasOwn(value, "decimals")) {
    errors.push(`${path}.decimals: is required`);
  } else {
    validateInteger(
      value.decimals,
      `${path}.decimals`,
      { minimum: 0, maximum: 255 },
      errors,
    );
  }

  if (!Object.hasOwn(value, "name")) {
    errors.push(`${path}.name: is required`);
  } else {
    validateString(
      value.name,
      `${path}.name`,
      {
        minLength: 1,
        maxLength: 60,
        pattern: TOKEN_NAME_PATTERN,
        patternDescription: "/^[ \\S]+$/",
      },
      errors,
    );
  }

  if (!Object.hasOwn(value, "symbol")) {
    errors.push(`${path}.symbol: is required`);
  } else {
    validateString(
      value.symbol,
      `${path}.symbol`,
      {
        minLength: 1,
        maxLength: 20,
        pattern: TOKEN_SYMBOL_PATTERN,
        patternDescription: "/^\\S+$/",
      },
      errors,
    );
  }

  if (Object.hasOwn(value, "logoURI")) {
    validateUri(value.logoURI, `${path}.logoURI`, errors);
  }

  if (Object.hasOwn(value, "tags")) {
    const tags = value.tags;
    if (!Array.isArray(tags)) {
      errors.push(`${path}.tags: must be an array`);
    } else {
      if (tags.length > MAX_TOKEN_TAGS) {
        errors.push(
          `${path}.tags: must have at most ${MAX_TOKEN_TAGS} items (got ${tags.length})`,
        );
      }
      for (let i = 0; i < tags.length; i++) {
        validateTagIdentifier(tags[i], `${path}.tags[${i}]`, errors);
      }
    }
  }

  if (Object.hasOwn(value, "extensions")) {
    validateExtensionObject(
      value.extensions,
      `${path}.extensions`,
      MAX_EXTENSION_OBJECT_NESTING,
      errors,
    );
  }
}

function validateKeywords(
  value: unknown,
  path: string,
  errors: string[],
): void {
  if (!Array.isArray(value)) {
    errors.push(`${path}: must be an array`);
    return;
  }
  if (value.length > MAX_KEYWORDS) {
    errors.push(
      `${path}: must have at most ${MAX_KEYWORDS} items (got ${value.length})`,
    );
  }
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    validateString(
      item,
      `${path}[${i}]`,
      {
        minLength: 1,
        maxLength: 20,
        pattern: KEYWORD_PATTERN,
        patternDescription: "/^[\\w ]+$/",
      },
      errors,
    );
    if (typeof item === "string") {
      if (seen.has(item)) {
        errors.push(`${path}[${i}]: duplicate keyword "${item}"`);
      } else {
        seen.add(item);
      }
    }
  }
}

function validateRootTags(
  value: unknown,
  path: string,
  errors: string[],
): void {
  if (!isPlainObject(value)) {
    errors.push(`${path}: must be a plain object`);
    return;
  }
  const keys = Object.keys(value);
  if (keys.length > MAX_ROOT_TAGS) {
    errors.push(
      `${path}: must have at most ${MAX_ROOT_TAGS} properties (got ${keys.length})`,
    );
  }
  for (const key of keys) {
    validateTagIdentifier(key, `${path} key "${key}"`, errors);
    validateTagDefinition(value[key], `${path}.${key}`, errors);
  }
}

function validateTokenMap(
  value: unknown,
  path: string,
  errors: string[],
): void {
  if (!isPlainObject(value)) {
    errors.push(`${path}: must be a plain object`);
    return;
  }
  const keys = Object.keys(value);
  if (keys.length < 1) {
    errors.push(`${path}: must have at least 1 property`);
  }
  if (keys.length > MAX_TOKENS) {
    errors.push(
      `${path}: must have at most ${MAX_TOKENS} properties (got ${keys.length})`,
    );
  }
  for (const key of keys) {
    validateTokenInfo(value[key], `${path}["${key}"]`, errors);
  }
}

/** Validates an unknown value against the Uniswap Token List v1 schema. */
export function validateTokenList(value: unknown): ValidationResult {
  const errors: string[] = [];

  if (!isPlainObject(value)) {
    errors.push("root: must be a plain object");
    return { valid: false, errors };
  }

  checkUnknownProperties(value, ROOT_PROPERTIES, "root", errors);

  if (!Object.hasOwn(value, "name")) {
    errors.push("name: is required");
  } else {
    validateString(
      value.name,
      "name",
      {
        minLength: 1,
        maxLength: 30,
        pattern: LIST_NAME_PATTERN,
        patternDescription: "/^[\\w ]+$/",
      },
      errors,
    );
  }

  if (!Object.hasOwn(value, "timestamp")) {
    errors.push("timestamp: is required");
  } else if (typeof value.timestamp !== "string") {
    errors.push("timestamp: must be a string");
  } else if (!isValidIsoDateTime(value.timestamp)) {
    errors.push("timestamp: must be a valid ISO-8601 date-time string");
  }

  if (!Object.hasOwn(value, "version")) {
    errors.push("version: is required");
  } else {
    validateVersion(value.version, "version", errors);
  }

  if (!Object.hasOwn(value, "tokens")) {
    errors.push("tokens: is required");
  } else if (!Array.isArray(value.tokens)) {
    errors.push("tokens: must be an array");
  } else {
    if (value.tokens.length < 1) {
      errors.push("tokens: must have at least 1 item");
    }
    if (value.tokens.length > MAX_TOKENS) {
      errors.push(
        `tokens: must have at most ${MAX_TOKENS} items (got ${value.tokens.length})`,
      );
    }
    for (let i = 0; i < value.tokens.length; i++) {
      validateTokenInfo(value.tokens[i], `tokens[${i}]`, errors);
    }
  }

  if (Object.hasOwn(value, "tokenMap")) {
    validateTokenMap(value.tokenMap, "tokenMap", errors);
  }

  if (Object.hasOwn(value, "keywords")) {
    validateKeywords(value.keywords, "keywords", errors);
  }

  if (Object.hasOwn(value, "tags")) {
    validateRootTags(value.tags, "tags", errors);
  }

  if (Object.hasOwn(value, "logoURI")) {
    validateUri(value.logoURI, "logoURI", errors);
  }

  return { valid: errors.length === 0, errors };
}
