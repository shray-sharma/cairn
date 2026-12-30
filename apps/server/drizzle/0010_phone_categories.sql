PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_phone_screen_time` (
	`logical_date` text NOT NULL,
	`category` text NOT NULL,
	`seconds` integer NOT NULL,
	PRIMARY KEY(`logical_date`, `category`)
);
--> statement-breakpoint
-- Phone video so far was all YouTube (owner's call, 2026-12-14): it moves to the new youtube category.
INSERT INTO `__new_phone_screen_time`("logical_date", "category", "seconds") SELECT "logical_date", CASE "category" WHEN 'video' THEN 'youtube' ELSE "category" END, "seconds" FROM `phone_screen_time`;--> statement-breakpoint
DROP TABLE `phone_screen_time`;--> statement-breakpoint
ALTER TABLE `__new_phone_screen_time` RENAME TO `phone_screen_time`;--> statement-breakpoint
PRAGMA foreign_keys=ON;