-- AlterTable
ALTER TABLE "menu_items" ADD COLUMN "admitsTaper" BOOLEAN NOT NULL DEFAULT true;

-- Backfill: los ítems ya existentes en la categoría "Bebidas" no admiten taper por defecto
UPDATE "menu_items"
SET "admitsTaper" = false
WHERE "categoryId" IN (SELECT "id" FROM "categories" WHERE "name" = 'Bebidas');
