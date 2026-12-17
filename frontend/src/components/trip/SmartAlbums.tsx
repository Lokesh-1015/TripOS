// Smart albums in Memories: photos sorted by the people in them, and photos without people by scene.
// The browser does the looking (see lib/smartAlbums/analyze.ts); the server keeps the albums for everyone on the trip.
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Download, Loader2, Pencil, ScanFace, Sparkles, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmDialog, EmptyState, Progress } from "@/components/common";
import { apiErrorMessage } from "@/lib/api";
import { useTripAccess } from "@/lib/access";
import { useSmartAlbumActions, useSmartAlbums, type SmartAlbum } from "@/lib/smartAlbums/api";
import type { Photo, Trip } from "@/lib/types";
import { cn } from "@/lib/utils";

const HIDE_KEY = (tripId: string) => `tripos.smart-albums.offer-hidden.${tripId}`;

/** For trip admins: what smart albums are, and the switch to turn them on. */
export function SmartAlbumsOffer({ trip }: { trip: Trip }) {
  const access = useTripAccess(trip);
  const { data } = useSmartAlbums(trip.id);
  const { setEnabled } = useSmartAlbumActions(trip.id);
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(HIDE_KEY(trip.id)) === "1"; } catch { return false; } });
  const [busy, setBusy] = useState(false);
  if (!access.canAdmin || !data || data.enabled || hidden || !trip.photos.some((p) => p.kind === "photo")) return null;
  const hide = () => { setHidden(true); try { localStorage.setItem(HIDE_KEY(trip.id), "1"); } catch { /* private browsing */ } };
  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-line bg-card p-4 sm:flex-row sm:items-center" data-testid="smart-albums-offer">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-sage text-forest"><Sparkles className="size-5" /></span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold">Sort photos by people and places</p>
        <p className="text-sm text-ink-muted">Everyone gets an album, group photos show up for each person in them, and the rest is sorted into nature, food and more. Photos are looked at on each person's own device; only face measurements are saved, and turning this off deletes them.</p>
      </div>
      <div className="flex shrink-0 gap-2">
        <Button variant="ghost" onClick={hide} data-testid="smart-albums-offer-hide">Not now</Button>
        <Button disabled={busy} onClick={() => { setBusy(true); void setEnabled(true).then(() => toast.success("Smart albums are on", { description: "Photos are being sorted in the background." }), (e) => toast.error(apiErrorMessage(e))).finally(() => setBusy(false)); }} data-testid="smart-albums-enable">Turn on</Button>
      </div>
    </section>
  );
}

/**
 * Looks at every photo not yet sorted, one at a time, while Memories is open. Anyone who can add to the trip
 * helps; a photo uploaded later is sorted the next time someone opens Memories.
 */
export function useSmartAlbumScanner(trip: Trip) {
  const access = useTripAccess(trip);
  const { data } = useSmartAlbums(trip.id);
  const { scan, refresh } = useSmartAlbumActions(trip.id);
  const [progress, setProgress] = useState<{ done: number; total: number; failed: number } | null>(null);
  const running = useRef(false);
  const failed = useRef(new Set<string>());
  const pending = data?.enabled && access.canContribute ? trip.photos.filter((p) => p.kind === "photo" && !data.scanned.includes(p.id) && !failed.current.has(p.id)) : [];
  const key = pending.map((p) => p.id).join(",");
  useEffect(() => {
    if (!pending.length || running.current) return;
    running.current = true;
    let cancelled = false;
    void (async () => {
      const queue = [...pending];
      let done = 0, missed = 0;
      setProgress({ done, total: queue.length, failed: 0 });
      const { analyzePhoto } = await import("@/lib/smartAlbums/analyze");
      for (const p of queue) {
        if (cancelled) break;
        try {
          await scan(p.id, await analyzePhoto(p.url));
        } catch (e) {
          failed.current.add(p.id);
          missed++;
          console.warn("Smart albums couldn't sort a photo", e);
        }
        done++;
        setProgress({ done, total: queue.length, failed: missed });
        if (done % 3 === 0 || done === queue.length) await refresh();
      }
      running.current = false;
      if (!cancelled) setTimeout(() => setProgress(null), 1500);
    })();
    return () => { cancelled = true; running.current = false; };
    // Starts again only when the set of unsorted photos changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return progress;
}

/** A person's face, cut out of their clearest photo, for the album cover. */
function Cover({ album, photo }: { album: SmartAlbum; photo?: Photo }) {
  if (!photo) return <span className="grid size-full place-items-center bg-muted text-ink-muted"><Users className="size-6" /></span>;
  const box = album.cover?.box;
  if (!box) return <img src={photo.url} alt="" className="size-full object-cover" loading="lazy" />;
  // A little room around the face, kept inside the photo.
  const pad = 0.45;
  const w = Math.min(1, box[2] * (1 + 2 * pad)), h = Math.min(1, box[3] * (1 + 2 * pad));
  const x = Math.min(Math.max(0, box[0] - box[2] * pad), 1 - w), y = Math.min(Math.max(0, box[1] - box[3] * pad), 1 - h);
  return (
    <span
      className="block size-full bg-muted bg-no-repeat"
      style={{ backgroundImage: `url("${photo.url}")`, backgroundSize: `${100 / w}% ${100 / h}%`, backgroundPosition: `${w >= 1 ? 0 : (x / (1 - w)) * 100}% ${h >= 1 ? 0 : (y / (1 - h)) * 100}%` }}
      role="img"
      aria-label={album.name}
    />
  );
}

function extension(type: string) {
  return type.includes("png") ? "png" : type.includes("webp") ? "webp" : type.includes("heic") ? "heic" : "jpg";
}

/** Downloads an album's photos as one ZIP, made in the browser. */
async function downloadAlbum(album: SmartAlbum, photos: Photo[]) {
  const { zip } = await import("fflate");
  const files: Record<string, Uint8Array> = {};
  const used = new Set<string>();
  for (const [i, p] of photos.entries()) {
    const res = await fetch(p.url, { credentials: "include" });
    if (!res.ok) continue;
    const base = (p.caption || `photo-${i + 1}`).replace(/[\\/:*?"<>|]+/g, "").trim().slice(0, 60) || `photo-${i + 1}`;
    let name = `${base}.${extension(res.headers.get("content-type") ?? "")}`;
    for (let n = 2; used.has(name); n++) name = `${base} (${n}).${extension(res.headers.get("content-type") ?? "")}`;
    used.add(name);
    files[name] = new Uint8Array(await res.arrayBuffer());
  }
  if (!Object.keys(files).length) throw new Error("None of the photos could be downloaded");
  // Photos are already compressed, so they're stored as they are.
  const data = await new Promise<Uint8Array>((resolve, reject) => zip(files, { level: 0 }, (err, out) => (err ? reject(err) : resolve(out))));
  const url = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type: "application/zip" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `${album.name.replace(/[\\/:*?"<>|]+/g, "").trim() || "album"}.zip` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function RenameDialog({ album, onClose, onSave }: { album: SmartAlbum; onClose: () => void; onSave: (name: string | null) => Promise<unknown> }) {
  const [name, setName] = useState(album.named ? album.name : "");
  const [busy, setBusy] = useState(false);
  const save = () => {
    setBusy(true);
    void onSave(name.trim() || null).then(onClose, (e) => { toast.error(apiErrorMessage(e)); setBusy(false); });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm" data-testid="smart-album-rename-dialog">
        <DialogHeader>
          <DialogTitle>{album.kind === "person" ? "Who's this?" : "Rename album"}</DialogTitle>
          <DialogDescription>Everyone on the trip sees the new name. Leave it empty to go back to “{album.named ? "the default" : album.name}”.</DialogDescription>
        </DialogHeader>
        <Input autoFocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} placeholder={album.kind === "person" ? "Their name" : album.name} aria-label="Album name" data-testid="smart-album-rename-input" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={busy} onClick={save} data-testid="smart-album-rename-save">Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The People or Places & things view: album covers, or one album's photos. */
export function SmartAlbumsView({ trip, kind, onOpenPhoto, progress }: { trip: Trip; kind: "person" | "scene"; onOpenPhoto: (p: Photo) => void; progress: { done: number; total: number; failed: number } | null }) {
  const access = useTripAccess(trip);
  const { data, isPending } = useSmartAlbums(trip.id);
  const { rename, setEnabled } = useSmartAlbumActions(trip.id);
  const [openId, setOpenId] = useState<string>();
  const [renaming, setRenaming] = useState<SmartAlbum>();
  const [turningOff, setTurningOff] = useState(false);
  const [downloading, setDownloading] = useState<string>();
  const byId = Object.fromEntries(trip.photos.map((p) => [p.id, p]));
  const albums = (kind === "person" ? data?.people : data?.scenes) ?? [];
  const open = albums.find((a) => a.id === openId);
  const photosOf = (a: SmartAlbum) => a.photoIds.map((id) => byId[id]).filter((p): p is Photo => !!p);
  const download = (a: SmartAlbum) => {
    setDownloading(a.id);
    void downloadAlbum(a, photosOf(a)).then(() => toast.success(`Downloaded ${a.name}`), (e) => toast.error(e instanceof Error ? e.message : "Download failed")).finally(() => setDownloading(undefined));
  };

  const status = progress && (
    <div className="flex items-center gap-3 rounded-2xl border border-line bg-card px-4 py-3 text-sm" role="status" data-testid="smart-albums-progress">
      <Loader2 className="size-4 shrink-0 animate-spin text-forest" />
      <div className="min-w-0 flex-1">
        <p>Sorting photos… <span className="num text-ink-muted">{progress.done} of {progress.total}</span>{progress.failed ? <span className="text-ink-muted"> · {progress.failed} couldn't be read</span> : null}</p>
        <Progress value={(progress.done / Math.max(1, progress.total)) * 100} className="mt-1.5 h-1" />
      </div>
    </div>
  );

  if (open) {
    const photos = photosOf(open);
    return (
      <div className="grid grid-cols-1 gap-4" data-testid={`smart-album-${open.id}`}>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" className="min-h-11 rounded-xl" onClick={() => setOpenId(undefined)} data-testid="smart-album-back"><ArrowLeft className="size-4" /> {kind === "person" ? "People" : "Places & things"}</Button>
          <h3 className="min-w-0 flex-1 truncate text-lg font-semibold" data-testid="smart-album-title">{open.name} <span className="num text-sm font-normal text-ink-muted">{photos.length}</span></h3>
          {access.canContribute && <Button variant="outline" size="sm" className="rounded-xl" onClick={() => setRenaming(open)} data-testid="smart-album-rename"><Pencil className="size-3.5" /> Rename</Button>}
          <Button variant="outline" size="sm" className="rounded-xl" disabled={downloading === open.id} onClick={() => download(open)} data-testid="smart-album-download">{downloading === open.id ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />} Download</Button>
        </div>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
          {photos.map((p) => (
            <button key={p.id} onClick={() => onOpenPhoto(p)} className="aspect-square overflow-hidden rounded-xl bg-muted" data-testid={`smart-album-photo-${p.id}`}>
              <img src={p.url} alt={p.caption} className="size-full object-cover" loading="lazy" />
            </button>
          ))}
        </div>
        {renaming && <RenameDialog album={renaming} onClose={() => setRenaming(undefined)} onSave={(name) => rename(renaming.id, name)} />}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-4" data-testid={`smart-albums-${kind === "person" ? "people" : "places"}`}>
      {status}
      {isPending ? null : albums.length === 0 ? (
        <EmptyState
          icon={kind === "person" ? ScanFace : Sparkles}
          title={progress ? "Sorting your photos…" : kind === "person" ? "No people found yet" : "Nothing here yet"}
          body={kind === "person" ? "Photos with people in them are grouped by person, so everyone gets their own album." : "Photos without people are sorted into nature, food, stays and more."}
          testId="smart-albums-empty"
        />
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {albums.map((a) => {
            const cover = a.cover ? byId[a.cover.photoId] : undefined;
            return (
              <div key={a.id} className="group relative overflow-hidden rounded-2xl border border-line bg-card" data-testid={`smart-album-card-${a.id}`}>
                <button onClick={() => setOpenId(a.id)} className="block w-full text-left" data-testid={`smart-album-open-${a.id}`}>
                  <span className={cn("block aspect-square overflow-hidden", kind === "person" && "bg-sage")}><Cover album={a} photo={cover} /></span>
                  <span className="block px-3 pb-3 pt-2.5">
                    <span className="block truncate text-sm font-semibold" data-testid={`smart-album-name-${a.id}`}>{a.name}</span>
                    <span className="num block text-xs text-ink-muted">{a.photoIds.length} photo{a.photoIds.length === 1 ? "" : "s"}</span>
                  </span>
                </button>
                <div className="absolute right-1.5 top-1.5 flex gap-1">
                  {access.canContribute && <button onClick={() => setRenaming(a)} className="grid size-9 place-items-center rounded-full bg-black/45 text-white backdrop-blur hover:bg-black/60" aria-label={`Rename ${a.name}`} data-testid={`smart-album-rename-${a.id}`}><Pencil className="size-4" /></button>}
                  <button onClick={() => download(a)} disabled={downloading === a.id} className="grid size-9 place-items-center rounded-full bg-black/45 text-white backdrop-blur hover:bg-black/60" aria-label={`Download ${a.name}`} data-testid={`smart-album-download-${a.id}`}>{downloading === a.id ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}</button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {access.canAdmin && (
        <p className="text-xs text-ink-muted">
          Sorted on each person's own device; only face measurements are saved. <button className="font-medium text-forest underline" onClick={() => setTurningOff(true)} data-testid="smart-albums-disable">Turn off smart albums</button>
        </p>
      )}
      {renaming && <RenameDialog album={renaming} onClose={() => setRenaming(undefined)} onSave={(name) => rename(renaming.id, name)} />}
      <ConfirmDialog
        open={turningOff}
        onOpenChange={setTurningOff}
        title="Turn off smart albums?"
        body="The people and places albums go away for everyone, and all the face data saved for this trip is deleted. Your photos stay."
        confirmLabel="Turn off"
        onConfirm={() => void setEnabled(false).then(() => toast.success("Smart albums turned off"), (e) => toast.error(apiErrorMessage(e)))}
      />
    </div>
  );
}
