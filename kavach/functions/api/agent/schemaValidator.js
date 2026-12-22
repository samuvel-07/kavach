'use strict';

/**
 * Zero-dependency strict JSON schema validator for KAVACH 2.0 tool inputs,
 * tool outputs, execution plans, and allowlisted UI action payloads.
 */

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function checkType(value, expected) {
  if (expected === 'any') return true;
  if (expected === 'null') return value === null;
  if (expected === 'array') return Array.isArray(value);
  if (expected === 'object') return isPlainObject(value);
  if (expected === 'integer') return typeof value === 'number' && Number.isInteger(value) && Number.isFinite(value);
  if (expected === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (expected === 'string') return typeof value === 'string';
  if (expected === 'boolean') return typeof value === 'boolean';
  return false;
}

function validateValue(value, schema, path, errors) {
  if (!schema || typeof schema !== 'object') return;

  if (value === null || typeof value === 'undefined') {
    if (schema.nullable && value === null) return;
    errors.push(`${path}: value is required`);
    return;
  }

  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some(t => checkType(value, t))) {
      errors.push(`${path}: expected ${types.join('|')}, got ${Array.isArray(value) ? 'array' : typeof value}`);
      return;
    }
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${path}: value "${String(value).slice(0, 40)}" is not in allowed enum [${schema.enum.join(', ')}]`);
    return;
  }

  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      errors.push(`${path}: length ${value.length} < minLength ${schema.minLength}`);
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      errors.push(`${path}: length ${value.length} > maxLength ${schema.maxLength}`);
    }
    if (schema.pattern) {
      const re = schema.pattern instanceof RegExp ? schema.pattern : new RegExp(schema.pattern);
      if (!re.test(value)) {
        errors.push(`${path}: value does not match required pattern`);
      }
    }
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push(`${path}: ${value} < minimum ${schema.minimum}`);
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      errors.push(`${path}: ${value} > maximum ${schema.maximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      errors.push(`${path}: item count ${value.length} < minItems ${schema.minItems}`);
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      errors.push(`${path}: item count ${value.length} > maxItems ${schema.maxItems}`);
    }
    if (schema.items) {
      value.forEach((item, idx) => validateValue(item, schema.items, `${path}[${idx}]`, errors));
    }
  }

  if (isPlainObject(value) && schema.properties) {
    const req = Array.isArray(schema.required) ? schema.required : [];
    for (const key of req) {
      if (!(key in value) || value[key] === undefined) {
        errors.push(`${path}.${key}: missing required field`);
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in schema.properties)) {
          errors.push(`${path}.${key}: unexpected property`);
        }
      }
    }
    for (const [key, propSchema] of Object.entries(schema.properties)) {
      if (key in value && value[key] !== undefined) {
        validateValue(value[key], propSchema, `${path}.${key}`, errors);
      }
    }
  }
}

function validateSchema(value, schema, label = 'input') {
  const errors = [];
  if (schema && schema.type === 'object' && !isPlainObject(value)) {
    return { valid: false, errors: [`${label}: expected object`] };
  }
  validateValue(value, schema, label, errors);
  return { valid: errors.length === 0, errors };
}

module.exports = { validateSchema, isPlainObject };
