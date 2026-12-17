import type { NextFunction, Request, Response } from "express";

/** How many uploads are read and processed at once. The rest wait before their bodies are read. */
const AT_ONCE = 2;
let running = 0;
const waiting: (() => void)[] = [];

/**
 * Uploads take turns. Each is held in memory while it's checked and cleaned, and the free server has 512 MB:
 * a dozen phone photos arriving together used to get it restarted. A waiting upload's body stays unread in the
 * connection, so it costs nothing until its turn.
 */
export function uploadGate(req: Request, res: Response, next: NextFunction) {
  if (req.method !== "POST" || req.path !== "/api/files") return next();
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    running--;
    waiting.shift()?.();
  };
  const start = () => {
    running++;
    res.once("finish", release);
    res.once("close", release);
    next();
  };
  if (running < AT_ONCE) start();
  else waiting.push(start);
}
