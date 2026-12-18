import { z } from "zod";
export { z };
export const defineAction = (def) => def;
export const definePrivilegedContracts = (contracts) =>
  Object.fromEntries(Object.entries(contracts).map(([name, c]) => [name, { ...c, name }]));
export const definePrivilegedHandlers = (_contracts, handlers) => handlers;
