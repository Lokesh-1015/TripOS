import { useEffect, useRef, useState } from "react";

/** True while a sideways-scrolling row has more to the right, so its edge can fade out as a hint. */
export function useMoreToRight<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
    check();
    el.addEventListener("scroll", check, { passive: true });
    const observer = new ResizeObserver(check);
    observer.observe(el);
    for (const child of Array.from(el.children)) observer.observe(child);
    return () => { el.removeEventListener("scroll", check); observer.disconnect(); };
  }, []);
  return [ref, more] as const;
}

/** The fade itself, for a row that has more to the right. */
export const FADE_RIGHT = "[mask-image:linear-gradient(to_right,black_calc(100%-40px),transparent)]";
