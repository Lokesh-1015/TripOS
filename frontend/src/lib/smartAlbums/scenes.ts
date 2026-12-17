/** The scenes a photo without people can go to. Keep in step with SCENE_KEYS in server/src/trips/smart-albums.controller.ts. */
export const SCENE_KEYS = ["nature", "mountains", "beach", "food", "city", "monuments", "animals", "transport", "stay", "night", "documents", "other"] as const;
export type SceneKey = (typeof SCENE_KEYS)[number];
