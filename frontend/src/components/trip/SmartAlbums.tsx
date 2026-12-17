// Smart albums in Memories: photos sorted by the people in them, and photos without people by scene.
// The browser does the looking (see lib/smartAlbums/analyze.ts); the server keeps the albums for everyone on the trip.
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Combine, Download, HelpCircle, Loader2, Pencil, ScanFace, Sparkles, UserPlus, UserRoundX, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmDialog, EmptyState, Progress } from "@/components/common";
import { apiErrorMessage } from "@/lib/api";
import { useTripAccess } from "@/lib/access";
import { useSmartAlbumActions, useSmartAlbums, type SmartAlbum, type SmartFace } from "@/lib/smartAlbums/api";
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
  // Photos waiting in the current pass, so a refresh mid-pass doesn't queue them twice.
  const queued = useRef(new Set<string>());
  const pending = data?.enabled && access.canContribute ? trip.photos.filter((p) => p.kind === "photo" && !data.scanned.includes(p.id) && !failed.current.has(p.id) && !queued.current.has(p.id)) : [];
  const key = pending.map((p) => p.id).join(",");
  // A pass runs until it's through its photos or Memories closes; a change to the list mid-pass waits for the next.
  const alive = useRef(true);
  const [round, setRound] = useState(0);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    if (!pending.length || running.current) return;
    running.current = true;
    void (async () => {
      const queue = [...pending];
      for (const p of queue) queued.current.add(p.id);
      let done = 0, missed = 0;
      setProgress({ done, total: queue.length, failed: 0 });
      const { analyzePhoto } = await import("@/lib/smartAlbums/analyze");
      for (const [i, p] of queue.entries()) {
        if (!alive.current) {
          // Leave the rest for the next pass.
          for (const rest of queue.slice(i)) queued.current.delete(rest.id);
          break;
        }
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
        // Handled: if an admin asks to sort again, it can be queued afresh.
        queued.current.delete(p.id);
      }
      running.current = false;
      if (alive.current) {
        setTimeout(() => setProgress(null), 1500);
        // Photos added during the pass get the next one.
        setRound((r) => r + 1);
      }
    })();
    // Starts again only when the set of unsorted photos changes, or a pass ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, round]);
  return progress;
}

/** A person's face, cut out of their clearest photo, for the album cover. */
function Cover({ album, photo }: { album: SmartAlbum; photo?: Photo }) {
  return <FaceCrop photo={photo} box={album.cover?.box ?? null} label={album.name} />;
}

/** A face cut out of a photo, with a little room around it; the whole photo when there's no face box. */
function FaceCrop({ photo, box, label }: { photo?: Photo; box: number[] | null; label: string }) {
  if (!photo) return <span className="grid size-full place-items-center bg-muted text-ink-muted"><Users className="size-6" /></span>;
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
      aria-label={label}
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

/** "Who's this?": pick the person a face belongs to, or for a whole album, who it's the same person as. */
function PersonPicker({ title, description, people, byId, onPick, onClose, allowNew, allowUnsure }: {
  title: string;
  description: string;
  people: SmartAlbum[];
  byId: Record<string, Photo>;
  onPick: (to: string | null) => Promise<unknown>;
  onClose: () => void;
  allowNew?: boolean;
  allowUnsure?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const pick = (to: string | null) => {
    setBusy(true);
    void onPick(to).then(onClose, (e) => { toast.error(apiErrorMessage(e)); setBusy(false); });
  };
  const row = "flex min-h-14 w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left hover:bg-muted disabled:opacity-50";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm" data-testid="smart-person-picker">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="-mx-2 grid max-h-[55dvh] gap-0.5 overflow-y-auto">
          {people.map((a) => (
            <button key={a.id} disabled={busy} onClick={() => pick(a.id)} className={row} data-testid={`smart-person-pick-${a.id}`}>
              <span className="size-11 shrink-0 overflow-hidden rounded-full bg-sage"><Cover album={a} photo={a.cover ? byId[a.cover.photoId] : undefined} /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{a.name}</span>
                <span className="num block text-xs text-ink-muted">{a.photoIds.length} photo{a.photoIds.length === 1 ? "" : "s"}</span>
              </span>
            </button>
          ))}
          {allowNew && (
            <button disabled={busy} onClick={() => pick("new")} className={row} data-testid="smart-person-pick-new">
              <span className="grid size-11 shrink-0 place-items-center rounded-full bg-muted text-ink-muted"><UserPlus className="size-5" /></span>
              <span className="text-sm font-semibold">Someone else</span>
            </button>
          )}
          {allowUnsure && (
            <button disabled={busy} onClick={() => pick(null)} className={row} data-testid="smart-person-pick-unsure">
              <span className="grid size-11 shrink-0 place-items-center rounded-full bg-muted text-ink-muted"><HelpCircle className="size-5" /></span>
              <span className="text-sm font-semibold">Not sure</span>
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

const UNSURE = "unsure";

/** The People or Places & things view: album covers, or one album's photos. */
export function SmartAlbumsView({ trip, kind, onOpenPhoto, progress }: { trip: Trip; kind: "person" | "scene"; onOpenPhoto: (p: Photo) => void; progress: { done: number; total: number; failed: number } | null }) {
  const access = useTripAccess(trip);
  const { data, isPending } = useSmartAlbums(trip.id);
  const { rename, setEnabled, moveFace, merge, resort } = useSmartAlbumActions(trip.id);
  const [resorting, setResorting] = useState(false);
  // Which face is being put with someone (from "Not sure who" or an album), or which album is being merged.
  const [moving, setMoving] = useState<{ face: SmartFace; from?: SmartAlbum }>();
  const [merging, setMerging] = useState<SmartAlbum>();
  const [openId, setOpenId] = useState<string>();
  const [renaming, setRenaming] = useState<SmartAlbum>();
  const [turningOff, setTurningOff] = useState(false);
  const [downloading, setDownloading] = useState<string>();
  const byId = Object.fromEntries(trip.photos.map((p) => [p.id, p]));
  const albums = (kind === "person" ? data?.people : data?.scenes) ?? [];
  const open = albums.find((a) => a.id === openId);
  const unsure = kind === "person" ? data?.unsure ?? [] : [];
  const pickers = (
    <>
      {moving && (
        <PersonPicker
          title="Who's this?"
          description="The photo moves to their album, and photos like it are matched to them from now on."
          people={albums.filter((a) => a.id !== moving.from?.id)}
          byId={byId}
          allowNew
          allowUnsure={!!moving.from}
          onPick={(to) => moveFace(moving.face.id, to).then(() => toast.success(to === null ? "Moved to Not sure who" : "Moved"))}
          onClose={() => setMoving(undefined)}
        />
      )}
      {merging && (
        <PersonPicker
          title={`${merging.name} is the same person as…`}
          description={`All of ${merging.name}'s photos join the person you pick, for everyone on the trip.`}
          people={albums.filter((a) => a.id !== merging.id)}
          byId={byId}
          onPick={(into) => merge(merging.id, into!).then(() => { setOpenId(into!); toast.success("Albums merged"); })}
          onClose={() => setMerging(undefined)}
        />
      )}
    </>
  );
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

  if (openId === UNSURE && unsure.length) {
    return (
      <div className="grid grid-cols-1 gap-4" data-testid="smart-album-unsure">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" className="min-h-11 rounded-xl" onClick={() => setOpenId(undefined)} data-testid="smart-album-back"><ArrowLeft className="size-4" /> People</Button>
          <h3 className="min-w-0 flex-1 truncate text-lg font-semibold">Not sure who <span className="num text-sm font-normal text-ink-muted">{unsure.length}</span></h3>
        </div>
        <p className="text-sm text-ink-muted">These faces are turned to the side, which makes them hard to tell apart. {access.canContribute ? "Tap one to say who it is." : ""}</p>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
          {unsure.map((f) => (
            <button key={f.id} onClick={() => (access.canContribute ? setMoving({ face: f }) : byId[f.photoId] && onOpenPhoto(byId[f.photoId]))} className="aspect-square overflow-hidden rounded-xl bg-muted" aria-label="Who's this?" data-testid={`smart-unsure-face-${f.id}`}>
              <FaceCrop photo={byId[f.photoId]} box={f.box} label="Unknown face" />
            </button>
          ))}
        </div>
        {pickers}
      </div>
    );
  }

  if (open) {
    const photos = photosOf(open);
    const faceIn = (photoId: string) => open.faces.find((f) => f.photoId === photoId);
    return (
      <div className="grid grid-cols-1 gap-4" data-testid={`smart-album-${open.id}`}>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" className="min-h-11 rounded-xl" onClick={() => setOpenId(undefined)} data-testid="smart-album-back"><ArrowLeft className="size-4" /> {kind === "person" ? "People" : "Places & things"}</Button>
          <h3 className="min-w-0 flex-1 truncate text-lg font-semibold" data-testid="smart-album-title">{open.name} <span className="num text-sm font-normal text-ink-muted">{photos.length}</span></h3>
          {access.canContribute && <Button variant="outline" size="sm" className="rounded-xl" onClick={() => setRenaming(open)} data-testid="smart-album-rename"><Pencil className="size-3.5" /> Rename</Button>}
          {access.canContribute && kind === "person" && albums.length > 1 && <Button variant="outline" size="sm" className="rounded-xl" onClick={() => setMerging(open)} data-testid="smart-album-merge"><Combine className="size-3.5" /> Same as…</Button>}
          <Button variant="outline" size="sm" className="rounded-xl" disabled={downloading === open.id} onClick={() => download(open)} data-testid="smart-album-download">{downloading === open.id ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />} Download</Button>
        </div>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
          {photos.map((p) => {
            const face = kind === "person" ? faceIn(p.id) : undefined;
            return (
              <div key={p.id} className="relative">
                <button onClick={() => onOpenPhoto(p)} className="block aspect-square w-full overflow-hidden rounded-xl bg-muted" data-testid={`smart-album-photo-${p.id}`}>
                  <img src={p.url} alt={p.caption} className="size-full object-cover" loading="lazy" />
                </button>
                {face && access.canContribute && (
                  <button onClick={() => setMoving({ face, from: open })} className="absolute right-1 top-1 grid size-9 place-items-center rounded-full bg-black/45 text-white backdrop-blur hover:bg-black/60" aria-label={`Not ${open.name}?`} title={`Not ${open.name}?`} data-testid={`smart-album-not-${p.id}`}>
                    <UserRoundX className="size-4" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {renaming && <RenameDialog album={renaming} onClose={() => setRenaming(undefined)} onSave={(name) => rename(renaming.id, name)} />}
        {pickers}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-4" data-testid={`smart-albums-${kind === "person" ? "people" : "places"}`}>
      {status}
      {isPending ? null : albums.length === 0 && unsure.length === 0 ? (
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
          {unsure.length > 0 && (
            <button onClick={() => setOpenId(UNSURE)} className="overflow-hidden rounded-2xl border border-dashed border-line bg-card text-left" data-testid="smart-album-unsure-card">
              <span className="grid aspect-square place-items-center bg-muted text-ink-muted"><HelpCircle className="size-8" /></span>
              <span className="block px-3 pb-3 pt-2.5">
                <span className="block truncate text-sm font-semibold">Not sure who</span>
                <span className="num block text-xs text-ink-muted">{unsure.length} face{unsure.length === 1 ? "" : "s"}</span>
              </span>
            </button>
          )}
        </div>
      )}
      {access.canAdmin && (
        <p className="text-xs text-ink-muted">
          Sorted on each person's own device; only face measurements are saved.{" "}
          <button className="font-medium text-forest underline" onClick={() => setResorting(true)} disabled={!!progress} data-testid="smart-albums-resort">Sort all photos again</button>
          {" · "}
          <button className="font-medium text-forest underline" onClick={() => setTurningOff(true)} data-testid="smart-albums-disable">Turn off smart albums</button>
        </p>
      )}
      {renaming && <RenameDialog album={renaming} onClose={() => setRenaming(undefined)} onSave={(name) => rename(renaming.id, name)} />}
      {pickers}
      <ConfirmDialog
        open={resorting}
        onOpenChange={setResorting}
        title="Sort all photos again?"
        body="Every photo is looked at again with the latest sorting, starting on this device while Memories stays open. Names you gave come back when mostly the same photos end up together. Faces you moved or albums you merged by hand may need doing again."
        confirmLabel="Sort again"
        onConfirm={() => void resort().then(() => toast.success("Sorting all photos again"), (e) => toast.error(apiErrorMessage(e)))}
      />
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
