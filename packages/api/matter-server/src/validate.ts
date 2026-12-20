/**
 * Small dependency-free request validator for the standalone Matter service.
 *
 * Each endpoint declares an object schema whose keys are checked against the
 * existing controller request types at compile time. Validation runs before any
 * domain function: missing fields, wrong primitive types, unknown keys and
 * malformed arrays raise {@link ValidationError}, which the service turns into
 * the `http/invalid-request` envelope.
 *
 * @module @matter/matter-server/validate
 */

/** Failure raised when request arguments do not match an endpoint schema. */
export class ValidationError extends Error {
  /** Stable wire code. */
  readonly code = "http/invalid-request"

  /**
   * @param path - dotted location of the offending value.
   * @param message - what was expected.
   */
  constructor(path: string, message: string) {
    super(`${path}: ${message}`)
    this.name = new.target.name
  }
}

/** Runtime schema for one value. */
export interface Schema<T> {
  /** Parse one raw value or throw {@link ValidationError}. */
  parse(value: unknown, path: string): T
  /** Whether an enclosing object may omit the key. */
  readonly optional?: boolean
}

/** Optional wrapper produced by {@link optional}. */
export interface OptionalSchema<T> extends Schema<T> {
  readonly optional: true
}

/**
 * Check that a value is a plain JSON object.
 * @param value - raw value.
 * @returns whether it is an object record rather than null or an array.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Build one string schema.
 * @returns the schema.
 */
export function string(): Schema<string> {
  return {
    parse(value, path) {
      if (typeof value !== "string") throw new ValidationError(path, "expected string")
      return value
    },
  }
}

/**
 * Build one finite-number schema.
 * @returns the schema.
 */
export function number(): Schema<number> {
  return {
    parse(value, path) {
      if (typeof value !== "number" || !Number.isFinite(value)) throw new ValidationError(path, "expected finite number")
      return value
    },
  }
}

/**
 * Build one boolean schema.
 * @returns the schema.
 */
export function boolean(): Schema<boolean> {
  return {
    parse(value, path) {
      if (typeof value !== "boolean") throw new ValidationError(path, "expected boolean")
      return value
    },
  }
}

/**
 * Build one string-array schema.
 * @returns the schema.
 */
export function stringList(): Schema<readonly string[]> {
  return {
    parse(value, path) {
      if (!Array.isArray(value)) throw new ValidationError(path, "expected array of strings")
      return value.map((item, index) => {
        if (typeof item !== "string") throw new ValidationError(`${path}[${String(index)}]`, "expected string")
        return item
      })
    },
  }
}

/**
 * Accept one of a closed set of string literals.
 * @param values - allowed values.
 * @returns the schema.
 */
export function literal<const T extends readonly string[]>(values: T): Schema<T[number]> {
  return {
    parse(value, path) {
      if (typeof value !== "string" || !(values as readonly string[]).includes(value)) {
        throw new ValidationError(path, `expected one of ${values.map(item => JSON.stringify(item)).join(", ")}`)
      }
      return value as T[number]
    },
  }
}

/**
 * Allow `null` in place of one schema's value.
 * @param schema - non-null schema.
 * @returns the nullable schema.
 */
export function nullable<T>(schema: Schema<T>): Schema<T | null> {
  return {
    parse(value, path) {
      return value === null ? null : schema.parse(value, path)
    },
  }
}

/**
 * Allow an enclosing object to omit the key (or send `undefined`).
 * @param schema - schema for the present value.
 * @returns the optional schema.
 */
export function optional<T>(schema: Schema<T>): OptionalSchema<T> {
  return { ...schema, optional: true }
}

/**
 * Build an object schema; unknown keys are rejected so typos cannot silently drop.
 * @param shape - every key of `T` with its schema.
 * @returns the object schema.
 */
export function object<T extends object>(shape: { readonly [K in keyof T]-?: Schema<T[K]> }): Schema<T> {
  const entries = Object.entries(shape) as ReadonlyArray<readonly [string, Schema<unknown>]>
  return {
    parse(value, path) {
      if (!isRecord(value)) throw new ValidationError(path, "expected object")
      for (const key of Object.keys(value)) {
        if (!(key in shape)) throw new ValidationError(`${path}.${key}`, "unexpected field")
      }
      const result: Record<string, unknown> = {}
      for (const [key, schema] of entries) {
        const field = value[key]
        if (field === undefined) {
          if (schema.optional === true) continue
          throw new ValidationError(`${path}.${key}`, "is required")
        }
        result[key] = schema.parse(field, `${path}.${key}`)
      }
      return result as T
    },
  }
}
