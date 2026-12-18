// Render only the breakpoint variant in use. Phone and desktop
// layouts used to both mount (one hidden by CSS), doubling DOM,
// images and entrance animations on every list screen.
import { useEffect, useState } from "react";

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(
    () => typeof window !== "undefined" && window.matchMedia(query).matches,
  );
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

/** Tailwind lg breakpoint (desktop table/sidebar layouts). */
export const useIsDesktop = (): boolean => useMediaQuery("(min-width: 1024px)");

/** Tailwind md breakpoint (Admin logs table). */
export const useIsTabletUp = (): boolean => useMediaQuery("(min-width: 768px)");
