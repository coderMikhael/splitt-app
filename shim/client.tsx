import { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";

export const spaceQueryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 5_000, retry: 1 } },
});

export type ApiResponse<T, K extends keyof T = never> = [K] extends [never]
  ? (T extends (...a: any[]) => Promise<infer R> ? R : never)
  : (T[K] extends (...a: any[]) => any ? Awaited<ReturnType<T[K]>> : never);

export function createActionClient<T extends Record<string, any>>(): {
  [K in keyof T]: (args: Omit<import("zod").input<T[K]["request"]>, "sessionId"> & { sessionId?: string | null }) => Promise<import("zod").infer<T[K]["response"]>>;
} {
  return new Proxy({}, {
    get: (_t, prop: string) => async (args: Record<string, unknown> = {}) => {
      const res = await fetch(`/api/actions/${prop}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(args),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const raw = typeof data?.error === "string" ? data.error : "";
        const safe = raw && raw.length <= 240 && !/insert into|delete from|failed query|params:|eyJ[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9]|AIza/i.test(raw);
        throw new Error(safe ? raw : "Something went wrong — try again.");
      }
      return data;
    },
  }) as any;
}

export async function fileToBase64(file: File): Promise<{ dataBase64: string; mimeType: string }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return { dataBase64: btoa(binary), mimeType: file.type || "application/octet-stream" };
}

export function SafeAreaTopScrim({ backgroundColor }: { backgroundColor?: string }): ReactNode {
  return <div aria-hidden style={{ height: "env(safe-area-inset-top)", backgroundColor }} />;
}
