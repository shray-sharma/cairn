CREATE TABLE `imported_done` (
	`source` text NOT NULL,
	`logical_date` text NOT NULL,
	`label` text NOT NULL,
	`imported_at` text NOT NULL,
	PRIMARY KEY(`source`, `logical_date`, `label`),
	CONSTRAINT "imported_done_source_check" CHECK("imported_done"."source" IN ('daylio', 'finch'))
);
--> statement-breakpoint
CREATE TABLE `imported_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`logical_date` text NOT NULL,
	`at` text NOT NULL,
	`mood` integer,
	`tags` text NOT NULL,
	`note` text,
	`imported_at` text NOT NULL,
	CONSTRAINT "imported_entries_source_check" CHECK("imported_entries"."source" IN ('daylio', 'finch')),
	CONSTRAINT "imported_entries_mood_check" CHECK("imported_entries"."mood" BETWEEN 1 AND 5)
);
--> statement-breakpoint
CREATE INDEX `imported_entries_date_idx` ON `imported_entries` (`logical_date`);