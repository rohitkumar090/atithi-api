CREATE TABLE "_LocationIncharge" (
    "A" UUID NOT NULL,
    "B" UUID NOT NULL,
    CONSTRAINT "_LocationIncharge_AB_pkey" PRIMARY KEY ("A", "B")
);

INSERT INTO "_LocationIncharge" ("A", "B")
SELECT "id", "incharge_user_id"
FROM "locations"
WHERE "incharge_user_id" IS NOT NULL;

CREATE INDEX "_LocationIncharge_B_index" ON "_LocationIncharge"("B");

ALTER TABLE "_LocationIncharge"
ADD CONSTRAINT "_LocationIncharge_A_fkey"
FOREIGN KEY ("A") REFERENCES "locations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "_LocationIncharge"
ADD CONSTRAINT "_LocationIncharge_B_fkey"
FOREIGN KEY ("B") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "locations" DROP CONSTRAINT "locations_incharge_user_id_fkey";
ALTER TABLE "locations" DROP COLUMN "incharge_user_id";
