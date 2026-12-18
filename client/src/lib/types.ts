// Domain types, derived from the server action contract — one source of truth.
import type { ApiResponse } from "../api";
import type { api } from "../api";

export type State = ApiResponse<typeof api, "getState">;
export type User = State["users"][number];
export type Category = State["categories"][number];
export type PaymentMethod = State["paymentMethods"][number];
export type Transaction = State["transactions"][number];
export type LogEntry = State["logs"][number];
export type ApiKey = State["apiKeys"][number];
export type TxnType = Transaction["type"];
export type StatementLine = ApiResponse<typeof api, "extractStatement">["lines"][number];
/** Home row icon: attachment image or category icon. */
export type RowIconMode = State["rowIconMode"];
