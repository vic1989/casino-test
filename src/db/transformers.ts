import { ValueTransformer } from 'typeorm';

/** pg returns bigint as string; points comfortably fit into a JS safe integer. */
export const bigintToNumber: ValueTransformer = {
  to: (value?: number | null) => value,
  from: (value?: string | null) => (value === null || value === undefined ? value : Number(value)),
};
