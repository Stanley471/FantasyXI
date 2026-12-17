import assert from "node:assert/strict";
import SwaggerParser from "@apidevtools/swagger-parser";
import { openApiSpec } from "../../docs/openapi.js";

type SchemaObj = Record<string, any>;
type SpecObj = { paths: Record<string, Record<string, any>> };

let cachedSpec: SpecObj | null = null;

export async function getDereferencedOpenApiSpec(): Promise<SpecObj> {
  if (cachedSpec) return cachedSpec;
  const clone = JSON.parse(JSON.stringify(openApiSpec));
  cachedSpec = (await SwaggerParser.dereference(clone)) as unknown as SpecObj;
  return cachedSpec;
}

export function validateAgainstSchema(
  value: unknown,
  schema: SchemaObj | undefined,
  pointer = "$"
): string[] {
  if (!schema || typeof schema !== "object") return [];
  const errors: string[] = [];

  if (value === null) {
    if (schema.nullable === true) return [];
    if (schema.type && schema.type !== "null") {
      errors.push(`${pointer}: expected ${schema.type}, got null`);
    }
    return errors;
  }

  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      errors.push(...validateAgainstSchema(value, sub, pointer));
    }
    return errors;
  }

  if (Array.isArray(schema.oneOf)) {
    const matches = schema.oneOf.filter(
      (sub: SchemaObj) => validateAgainstSchema(value, sub, pointer).length === 0
    );
    if (matches.length === 0) {
      errors.push(`${pointer}: value did not match any oneOf branch`);
    }
    return errors;
  }

  if (Array.isArray(schema.anyOf)) {
    const matches = schema.anyOf.filter(
      (sub: SchemaObj) => validateAgainstSchema(value, sub, pointer).length === 0
    );
    if (matches.length === 0) {
      errors.push(`${pointer}: value did not match any anyOf branch`);
    }
    return errors;
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${pointer}: expected one of ${JSON.stringify(schema.enum)}, got ${JSON.stringify(value)}`);
  }

  switch (schema.type) {
    case "string":
      if (typeof value !== "string") {
        errors.push(`${pointer}: expected string, got ${typeof value}`);
      }
      break;
    case "number":
      if (typeof value !== "number" || Number.isNaN(value)) {
        errors.push(`${pointer}: expected number, got ${typeof value}`);
      }
      break;
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) {
        errors.push(`${pointer}: expected integer, got ${JSON.stringify(value)}`);
      }
      break;
    case "boolean":
      if (typeof value !== "boolean") {
        errors.push(`${pointer}: expected boolean, got ${typeof value}`);
      }
      break;
    case "array":
      if (!Array.isArray(value)) {
        errors.push(`${pointer}: expected array, got ${typeof value}`);
      } else if (schema.items) {
        value.forEach((item, idx) => {
          errors.push(...validateAgainstSchema(item, schema.items, `${pointer}[${idx}]`));
        });
      }
      break;
    case "object":
      if (typeof value !== "object" || Array.isArray(value)) {
        errors.push(`${pointer}: expected object, got ${Array.isArray(value) ? "array" : typeof value}`);
      } else {
        const record = value as Record<string, unknown>;
        if (Array.isArray(schema.required)) {
          for (const reqKey of schema.required) {
            if (!(reqKey in record) || record[reqKey] === undefined) {
              errors.push(`${pointer}.${reqKey}: missing required property`);
            }
          }
        }
        if (schema.properties && typeof schema.properties === "object") {
          for (const [propKey, propSchema] of Object.entries(schema.properties)) {
            if (propKey in record && record[propKey] !== undefined) {
              errors.push(
                ...validateAgainstSchema(record[propKey], propSchema as SchemaObj, `${pointer}.${propKey}`)
              );
            }
          }
        }
      }
      break;
    default:
      break;
  }

  return errors;
}

export async function assertResponseMatchesOpenApi(opts: {
  method: "get" | "post" | "put" | "patch" | "delete";
  path: string;
  status: number;
  contentType?: string;
  body: unknown;
}): Promise<void> {
  const spec = await getDereferencedOpenApiSpec();
  const pathItem = spec.paths[opts.path];
  assert.ok(pathItem, `OpenAPI spec is missing path ${opts.path}`);

  const operation = pathItem[opts.method];
  assert.ok(operation, `OpenAPI spec is missing ${opts.method.toUpperCase()} ${opts.path}`);

  const responseSpec =
    operation.responses?.[String(opts.status)] ?? operation.responses?.default;
  assert.ok(
    responseSpec,
    `${opts.method.toUpperCase()} ${opts.path} returned undocumented status ${opts.status} (documented: ${Object.keys(
      operation.responses ?? {}
    ).join(", ")})`
  );

  const jsonContent = responseSpec.content?.["application/json"];
  if (jsonContent) {
    if (opts.contentType) {
      assert.match(
        opts.contentType,
        /application\/json/i,
        `${opts.method.toUpperCase()} ${opts.path} (${opts.status}) expected JSON content-type`
      );
    }
    if (jsonContent.schema) {
      const schemaErrors = validateAgainstSchema(
        opts.body,
        jsonContent.schema,
        `${opts.method.toUpperCase()} ${opts.path} [${opts.status}]`
      );
      assert.deepEqual(schemaErrors, [], `Schema contract violation:\n${schemaErrors.join("\n")}`);
    }
  }
}
