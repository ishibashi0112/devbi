import { z } from "zod";
import { dashboardSchemas, type SchemaNames } from "./dashboard.js";
import { metricsInput } from "./metrics.js";
import { TILE_TYPES, TILE_TYPE_NAMES, type TileOptionSchema, type TileTypeInfo } from "./tiles.js";

type JsonSchema = Record<string, unknown>;

function toJson(schema: z.ZodType): JsonSchema {
  return z.toJSONSchema(schema, { target: "draft-7", io: "input", unrepresentable: "any" }) as JsonSchema;
}

/** Drop zod's `maximum: Number.MAX_SAFE_INTEGER` on integers: noise in editors. */
function tidy(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(tidy);
  if (!node || typeof node !== "object") return node;
  const out: JsonSchema = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === "maximum" && v === Number.MAX_SAFE_INTEGER) continue;
    if (k === "minimum" && v === Number.MIN_SAFE_INTEGER) continue;
    out[k] = tidy(v);
  }
  return out;
}

/** A copy of a schema with every `action` property (a row button's, `options.add`'s) limited to these names. */
function withActionNames(node: unknown, actions: [string, ...string[]]): unknown {
  if (Array.isArray(node)) return node.map((n) => withActionNames(n, actions));
  if (!node || typeof node !== "object") return node;
  const out: JsonSchema = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === "properties" && v && typeof v === "object" && "action" in v) {
      const props = withActionNames(v, actions) as JsonSchema;
      out[k] = { ...props, action: { ...(props.action as JsonSchema), enum: actions } };
    } else out[k] = withActionNames(v, actions);
  }
  return out;
}

/**
 * An option as JSON Schema: the GUI editor's `label` and `input` stay out; `enumLabels` is VS Code's `enumDescriptions`.
 * With `actions`, the buttons' `action` is one of them.
 */
function optionSchema(info: TileTypeInfo, actions?: [string, ...string[]]): JsonSchema {
  const option = (o: TileOptionSchema): JsonSchema =>
    o.schema
      ? { ...(actions ? (withActionNames(o.schema, actions) as JsonSchema) : o.schema), description: o.description }
      : {
          ...(o.type ? { type: o.type } : {}),
          ...(o.enum ? { enum: o.enum } : {}),
          ...(o.enumLabels ? { enumDescriptions: o.enumLabels } : {}),
          description: o.description,
        };
  return {
    type: "object",
    properties: Object.fromEntries(Object.entries(info.options).map(([k, o]) => [k, option(o)])),
    additionalProperties: false,
  };
}

/**
 * JSON Schema (draft-07) for `*.dash.json`, for editor completion and checks.
 * With `names`, metrics files, measures, dimensions and filter fields are limited to the project's names.
 */
export function dashboardJsonSchema(names?: SchemaNames): JsonSchema {
  const schema = tidy(toJson(dashboardSchemas(names).dashboard)) as JsonSchema;
  const tiles = (schema.properties as Record<string, JsonSchema>).tiles!;
  const tile = tiles.items as JsonSchema;
  const props = tile.properties as Record<string, JsonSchema>;
  // The built-in types, with hover text for each in VS Code's completion list. (Loading accepts any string, so a
  // typo is that one tile's error.)
  props.type = { ...props.type, enum: TILE_TYPE_NAMES, enumDescriptions: TILE_TYPE_NAMES.map((t) => TILE_TYPES[t].description) };
  delete props.type.minLength;
  // Exactly one of type / component (the zod refinement, which JSON Schema output drops).
  tile.oneOf = [{ required: ["type"] }, { required: ["component"] }];
  // Options per tile type.
  tile.allOf = TILE_TYPE_NAMES.map((t) => ({
    if: { properties: { type: { const: t } }, required: ["type"] },
    then: { properties: { options: optionSchema(TILE_TYPES[t], names?.actions?.length ? (names.actions as [string, ...string[]]) : undefined) } },
  }));
  return schema;
}

/** JSON Schema (draft-07) for `*.metrics.yaml`, for editor completion and checks (YAML extensions read JSON Schema). */
export function metricsJsonSchema(): JsonSchema {
  return tidy(toJson(metricsInput)) as JsonSchema;
}

export type { SchemaNames };
