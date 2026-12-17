-- CreateEnum
CREATE TYPE "SmartAlbumKind" AS ENUM ('person', 'scene');

-- AlterTable
ALTER TABLE "trips" ADD COLUMN     "smartAlbums" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "smart_albums" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "kind" "SmartAlbumKind" NOT NULL,
    "name" TEXT,
    "sceneKey" TEXT,
    "number" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "smart_albums_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "photo_faces" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "photoId" TEXT NOT NULL,
    "albumId" TEXT NOT NULL,
    "box" DOUBLE PRECISION[],
    "embedding" DOUBLE PRECISION[],

    CONSTRAINT "photo_faces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "photo_scans" (
    "photoId" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "sceneAlbumId" TEXT,
    "scannedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "photo_scans_pkey" PRIMARY KEY ("photoId")
);

-- CreateIndex
CREATE INDEX "smart_albums_tripId_idx" ON "smart_albums"("tripId");

-- CreateIndex
CREATE UNIQUE INDEX "smart_albums_tripId_sceneKey_key" ON "smart_albums"("tripId", "sceneKey");

-- CreateIndex
CREATE INDEX "photo_faces_tripId_idx" ON "photo_faces"("tripId");

-- CreateIndex
CREATE INDEX "photo_faces_photoId_idx" ON "photo_faces"("photoId");

-- CreateIndex
CREATE INDEX "photo_faces_albumId_idx" ON "photo_faces"("albumId");

-- CreateIndex
CREATE INDEX "photo_scans_tripId_idx" ON "photo_scans"("tripId");

-- AddForeignKey
ALTER TABLE "smart_albums" ADD CONSTRAINT "smart_albums_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_faces" ADD CONSTRAINT "photo_faces_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_faces" ADD CONSTRAINT "photo_faces_photoId_fkey" FOREIGN KEY ("photoId") REFERENCES "photos"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_faces" ADD CONSTRAINT "photo_faces_albumId_fkey" FOREIGN KEY ("albumId") REFERENCES "smart_albums"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_scans" ADD CONSTRAINT "photo_scans_photoId_fkey" FOREIGN KEY ("photoId") REFERENCES "photos"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_scans" ADD CONSTRAINT "photo_scans_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_scans" ADD CONSTRAINT "photo_scans_sceneAlbumId_fkey" FOREIGN KEY ("sceneAlbumId") REFERENCES "smart_albums"("id") ON DELETE SET NULL ON UPDATE CASCADE;
