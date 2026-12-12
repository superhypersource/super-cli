import type { ToolJsonSchema } from "../types.ts";

export const JSON_RPC_INVALID_PARAMS = -32602;

export class ToolValidationError extends Error {
  readonly code = JSON_RPC_INVALID_PARAMS;
  readonly toolName: string;

  constructor(toolName: string, detail: string) {
    super(`Invalid arguments for ${toolName}: ${detail}`);
    this.name = "ToolValidationError";
    this.toolName = toolName;
  }
}

export type SchemaValidationResult =
  | { valid: true }
  | { valid: false; message: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function matchesJsonType(value: unknown, expectedType: string): boolean {
  switch (expectedType) {
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "array":
      return Array.isArray(value);
    case "object":
      return isPlainObject(value);
    case "null":
      return value === null;
    default:
      return true;
  }
}

/**
 * Shared zero-dependency runtime JSON Schema validator for CORE_TOOLS.
 * Used identically by both executeCoreTool() and handleMcpMessage() / createMcpServer().
 */
export function validateToolArguments(
  toolName: string,
  schema: ToolJsonSchema,
  rawArgs: unknown,
): SchemaValidationResult {
  if (!isPlainObject(rawArgs)) {
    return {
      valid: false,
      message: `Invalid arguments for ${toolName}: expected an object`,
    };
  }

  const properties = schema.properties ?? {};
  const required = Array.isArray(schema.required) ? schema.required : [];

  for (const reqKey of required) {
    if (!Object.prototype.hasOwnProperty.call(rawArgs, reqKey) || rawArgs[reqKey] === undefined) {
      return {
        valid: false,
        message: `Invalid arguments for ${toolName}: missing required property "${reqKey}"`,
      };
    }
  }

  for (const [key, value] of Object.entries(rawArgs)) {
    const hasProperty = Object.prototype.hasOwnProperty.call(properties, key);
    if (!hasProperty) {
      if (schema.additionalProperties === false) {
        return {
          valid: false,
          message: `Invalid arguments for ${toolName}: unknown property "${key}" is not allowed`,
        };
      }
      continue;
    }

    if (value === undefined) {
      continue;
    }

    const propSchema = properties[key];
    if (!isPlainObject(propSchema)) {
      continue;
    }

    if (typeof propSchema.type === "string" && !matchesJsonType(value, propSchema.type)) {
      return {
        valid: false,
        message: `Invalid arguments for ${toolName}: property "${key}" must be of type ${propSchema.type}`,
      };
    }

    if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(value)) {
      const allowed = propSchema.enum.map((item) => JSON.stringify(item)).join(", ");
      return {
        valid: false,
        message: `Invalid arguments for ${toolName}: property "${key}" must be one of [${allowed}]`,
      };
    }
  }

  return { valid: true };
}

export function assertValidToolArguments(
  toolName: string,
  schema: ToolJsonSchema,
  rawArgs: unknown,
): asserts rawArgs is Record<string, unknown> {
  const result = validateToolArguments(toolName, schema, rawArgs);
  if (!result.valid) {
    const prefix = `Invalid arguments for ${toolName}: `;
    const detail = result.message.startsWith(prefix)
      ? result.message.slice(prefix.length)
      : result.message;
    throw new ToolValidationError(toolName, detail);
  }
}
