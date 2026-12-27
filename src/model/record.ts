/** Whether a value read from a file is an object with fields, which a list is not. */
export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
