ALTER TABLE "drivers" ADD COLUMN "callsign" text;--> statement-breakpoint
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_callsign_unique" UNIQUE("callsign");--> statement-breakpoint
-- позывные уже одобренным водителям: ST-101, ST-102… в порядке регистрации
UPDATE "drivers" d SET "callsign" = 'ST-' || (100 + n.rn)
FROM (SELECT "id", row_number() OVER (ORDER BY "created_at") AS rn FROM "drivers" WHERE "status" = 'APPROVED') n
WHERE d."id" = n."id" AND d."callsign" IS NULL;
