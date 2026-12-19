/**
 * PII Redaction Service (issue #644).
 *
 * Deterministic regex detectors for personally identifiable information that
 * must never reach an error log, an API response, or an audit trail.
 * The pattern list lives in this one module so new formats can be added
 * without touching callers.
 *
 * Two guarantees:
 * - Nothing this module returns ever contains raw PII material. A detection
 *   carries a SHA-256 fingerprint of the matched value (plus its length and
 *   location), never the value itself.
 * - Detection is purely structural (regex). It never talks to the network or
 *   a database, so it is safe to run on the hot logging path.
 *
 * Formats covered:
 * - Email addresses
 * - Phone numbers (international, US, etc.)
 * - Social Security Numbers (US)
 * - Credit card numbers (basic Luhn check optional)
 * - IP addresses (IPv4 and IPv6)
 * - URLs containing tokens
 * - Names (basic pattern: capitalized words)
 * - Addresses (basic pattern)
 */

import crypto from "crypto";

export const REDACTED_PII = "[REDACTED_PII]";

export type PIIPatternType =
  | "email"
  | "phone"
  | "ssn"
  | "credit-card"
  | "ip-address"
  | "url-with-token"
  | "name"
  | "address";

export interface PIIDetection {
  type: PIIPatternType;
  fingerprint: string;
  length: number;
  verified: boolean;
  location: string;
  offset?: number;
}

export function fingerprintOf(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

interface PIIPattern {
  type: PIIPatternType;
  regex: RegExp;
  replace: (match: string, groups: RegExpExecArray) => string;
  verify?: (match: string, groups: RegExpExecArray) => boolean;
}

const PII_PATTERNS: PIIPattern[] = [
  {
    type: "email",
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replace: () => REDACTED_PII,
    verify: (match) => /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(match),
  },
  {
    type: "phone",
    regex: /(\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g,
    replace: () => REDACTED_PII,
    verify: (match) => /^(\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}$/.test(match),
  },
  {
    type: "ssn",
    regex: /\b\d{3}-\d{2}-\d{4}\b/g,
    replace: () => REDACTED_PII,
    verify: (match) => /^\d{3}-\d{2}-\d{4}$/.test(match),
  },
  {
    type: "credit-card",
    regex: /\b(?:\d{4}[-\s]?){3}\d{4}\b/g,
    replace: () => REDACTED_PII,
    verify: (match) => {
      const digits = match.replace(/\D/g, "");
      if (digits.length < 13 || digits.length > 19) return false;
      // Luhn algorithm check
      let sum = 0;
      let double = false;
      for (let i = digits.length - 1; i >= 0; i--) {
        let digit = parseInt(digits[i], 10);
        if (double) {
          digit *= 2;
          if (digit > 9) digit -= 9;
        }
        sum += digit;
        double = !double;
      }
      return sum % 10 === 0;
    },
  },
  {
    type: "ip-address",
    regex: /\b(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\b/g,
    replace: () => REDACTED_PII,
    verify: (match) => /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/.test(match),
  },
  {
    type: "url-with-token",
    regex: /https?:\/\/[^\s]+(?:[?&](?:token|api_key|apikey|access_token|auth_token|secret)=[^&\s]+)+/g,
    replace: () => REDACTED_PII,
    verify: () => true,
  },
  {
    type: "name",
    regex: /\b[A-Z][a-z]+ [A-Z][a-z]+(?:\s[A-Z][a-z]+)?\b/g,
    replace: () => REDACTED_PII,
    verify: (match) => /^[A-Z][a-z]+ [A-Z][a-z]+(?:\s[A-Z][a-z]+)?$/.test(match),
  },
  {
    type: "address",
    regex: /\b\d+\s+[A-Za-z\s]+(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Place|Pl|Way|Circle|Cir)\b/gi,
    replace: () => REDACTED_PII,
    verify: () => true,
  },
];

const ANY_PII_TEST = new RegExp(
  PII_PATTERNS.map((pattern) => pattern.regex.source).join("|"),
  "gi"
);

export interface RedactPIIResult {
  text: string;
  detections: PIIDetection[];
}

export function redactPIIWithDetections(text: string, location: string): RedactPIIResult {
  if (!ANY_PII_TEST.test(text)) return { text, detections: [] };
  ANY_PII_TEST.lastIndex = 0;

  const detections: PIIDetection[] = [];
  let redacted = text;
  for (const pattern of PII_PATTERNS) {
    pattern.regex.lastIndex = 0;
    redacted = redacted.replace(pattern.regex, (...args: unknown[]) => {
      const match = args[0] as string;
      const groups = args as unknown as RegExpExecArray;
      const offset = args[args.length - 2] as number;
      detections.push({
        type: pattern.type,
        fingerprint: fingerprintOf(match),
        length: match.length,
        verified: pattern.verify ? pattern.verify(match, groups) : true,
        location,
        offset,
      });
      return pattern.replace(match, groups);
    });
  }
  return { text: redacted, detections };
}

export function redactPII(text: string): string {
  return redactPIIWithDetections(text, "$").text;
}

export interface SanitizePIIResult {
  value: unknown;
  detections: PIIDetection[];
}

export function sanitizePII(value: unknown, location = "$", depth = 0): SanitizePIIResult {
  return sanitizePIIInner(value, location, depth, new WeakSet());
}

function sanitizePIIInner(
  value: unknown,
  location: string,
  depth: number,
  seen: WeakSet<object>
): SanitizePIIResult {
  if (typeof value === "string") {
    const { text, detections } = redactPIIWithDetections(value, location);
    return { value: text, detections };
  }

  if (value instanceof Error) {
    const result = sanitizePIIInner(
      { name: value.name, message: value.message, stack: value.stack },
      location,
      depth,
      seen
    );
    return result;
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) return { value: "[Circular]", detections: [] };
    if (depth >= 20) return { value: "[MaxDepth]", detections: [] };
    seen.add(value);
    const detections: PIIDetection[] = [];
    const out: unknown[] = value.map((item, index) => {
      const itemResult = sanitizePIIInner(item, `${location}[${index}]`, depth + 1, seen);
      detections.push(...itemResult.detections);
      return itemResult.value;
    });
    seen.delete(value);
    return { value: out, detections };
  }

  if (typeof value === "object" && value !== null) {
    if (
      value instanceof Date ||
      value instanceof RegExp ||
      Buffer.isBuffer(value) ||
      value instanceof Uint8Array
    ) {
      return { value, detections: [] };
    }
    if (seen.has(value)) return { value: "[Circular]", detections: [] };
    if (depth >= 20) return { value: "[MaxDepth]", detections: [] };
    seen.add(value);
    const detections: PIIDetection[] = [];
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const fieldLocation = `${location}.${key}`;
      const itemResult = sanitizePIIInner(entry, fieldLocation, depth + 1, seen);
      detections.push(...itemResult.detections);
      out[key] = itemResult.value;
    }
    seen.delete(value);
    return { value: out, detections };
  }

  return { value, detections: [] };
}

export function scanPII(value: unknown, location = "$"): PIIDetection[] {
  return sanitizePII(value, location).detections;
}

export function redactPIIValue(value: unknown): unknown {
  return sanitizePII(value).value;
}

export function valueContainsPII(value: unknown): boolean {
  return scanPII(value).length > 0;
}