import { registerDecorator } from 'class-validator';

/** Bounds extensible clinical JSON without accepting prototypes or unbounded nested payloads. */
export function boundedJson(value: unknown, depth = 0, budget = { nodes: 5000 }): boolean {
  if (--budget.nodes < 0 || depth > 8) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'string') return value.length <= 50000;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.length <= 200 && value.every(item => boundedJson(item, depth + 1, budget));
  if (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const entries = Object.entries(value);
  return entries.length <= 100 && entries.every(([key, item]) =>
    key.length <= 100 && !['__proto__', 'constructor', 'prototype'].includes(key) && boundedJson(item, depth + 1, budget));
}
export function BoundedJson(): PropertyDecorator {
  return (target, propertyName) => registerDecorator({ name: 'boundedJson', target: target.constructor,
    propertyName: String(propertyName), validator: { validate: (value: unknown) => boundedJson(value),
      defaultMessage: () => 'Provide bounded JSON data with valid fields and values.' } });
}
