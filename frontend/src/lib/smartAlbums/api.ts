import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPatch, apiPost, apiPut } from "@/lib/api";
import type { PhotoAnalysis } from "./analyze";

/** One face in one photo. x, y, w, h of the box are fractions of the photo. */
export interface SmartFace {
  id: string;
  photoId: string;
  box: number[];
}
export interface SmartAlbum {
  id: string;
  kind: "person" | "scene";
  name: string;
  named: boolean;
  photoIds: string[];
  /** People only: the face in each photo that made it this person's. */
  faces: SmartFace[];
  /** The photo to show on the album, and for a person, where their face is in it (x, y, w, h as fractions). */
  cover: { photoId: string; box: number[] | null } | null;
}
export interface SmartAlbums {
  enabled: boolean;
  people: SmartAlbum[];
  scenes: SmartAlbum[];
  /** Side views that weren't clearly anyone's, waiting for someone to say who they are. */
  unsure: SmartFace[];
  scanned: string[];
}

export const smartAlbumsKey = (tripId: string) => ["smart-albums", tripId] as const;

export function useSmartAlbums(tripId: string) {
  return useQuery({ queryKey: smartAlbumsKey(tripId), queryFn: () => apiGet<SmartAlbums>(`/trips/${tripId}/smart-albums`), staleTime: 30_000 });
}

export function useSmartAlbumActions(tripId: string) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: smartAlbumsKey(tripId) });
  return {
    refresh,
    setEnabled: (enabled: boolean) => apiPut(`/trips/${tripId}/smart-albums/settings`, { enabled }).then(refresh),
    rename: (albumId: string, name: string | null) => apiPatch(`/trips/${tripId}/smart-albums/${albumId}`, { name }).then(refresh),
    /** to: a person's album id, "new" for someone not in the albums yet, or null for "Not sure who". */
    moveFace: (faceId: string, to: string | null) => apiPost<{ albumId: string | null }>(`/trips/${tripId}/smart-albums/faces/${faceId}/move`, { to }).then(async (r) => { await refresh(); return r; }),
    /** Admins: forget the sorting and do it all again; names carry over where the same photos end up together. */
    resort: () => apiPost(`/trips/${tripId}/smart-albums/resort`).then(refresh),
    merge: (albumId: string, into: string) => apiPost(`/trips/${tripId}/smart-albums/${albumId}/merge`, { into }).then(refresh),
    scan: (photoId: string, result: PhotoAnalysis) => apiPost(`/trips/${tripId}/smart-albums/scan`, { photoId, faces: result.faces, scene: result.scene }),
  };
}
