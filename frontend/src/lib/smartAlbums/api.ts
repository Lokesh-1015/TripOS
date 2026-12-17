import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPatch, apiPost, apiPut } from "@/lib/api";
import type { PhotoAnalysis } from "./analyze";

export interface SmartAlbum {
  id: string;
  kind: "person" | "scene";
  name: string;
  named: boolean;
  photoIds: string[];
  /** The photo to show on the album, and for a person, where their face is in it (x, y, w, h as fractions). */
  cover: { photoId: string; box: number[] | null } | null;
}
export interface SmartAlbums {
  enabled: boolean;
  people: SmartAlbum[];
  scenes: SmartAlbum[];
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
    scan: (photoId: string, result: PhotoAnalysis) => apiPost(`/trips/${tripId}/smart-albums/scan`, { photoId, faces: result.faces, scene: result.scene }),
  };
}
